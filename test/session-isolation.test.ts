/**
 * **按会话隔离**：同一台机器上同时开着几个会话时，各自的面板/工具只能看到自己那份 run。
 *
 * 真事故是用户报的："测试专家现在没有根据会话隔离，不同会话打开内容是同一个诊断结论"——
 * 原因是整份状态落在一个全局文件里。现在每个会话一份（`runs/<会话 id>.json`），
 * 取用口只有 `RunStores` 一处，工具（`exec.agent` 的会话）与面板（请求里的 sessionId）走同一条。
 *
 * 这里钉住四件事：两个会话互不干扰、同一个会话拿到同一个 store、没有会话 id 时落进独立桶、
 * 旧版全局文件只迁移一次并留下出处。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import './helpers/scratch.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { RunStores } from '../src/pro-tester/persistence/stores.js';
import { goodTesterHome, legacyRunPath, runPath } from '../src/pro-tester/persistence/home.js';
import { fakeParent, fakeSubagents } from './helpers/subagents.js';
import { testWebRecipe } from './helpers/web-recipe.js';

// **先自检再动手**：这个文件会真的读写 run 文件，一旦临时 home 没生效，就会写到用户真实的
// `~/.agent-mesh/pro-tester/` 上（真事故：漏了这一行，把用户的 run 迁走并覆盖了）。
assert.ok(
  goodTesterHome().includes('pro-tester-'),
  `测试的 home 必须落在临时目录里（现在指向 ${goodTesterHome()}）——先 import './helpers/scratch.js'`,
);

/** 面板端点的依赖：store 按会话取，父代理与子代理给假的（这里不测分派）。 */
function deps(stores: RunStores) {
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  return { storeFor: (sessionId?: string) => stores.for(sessionId), subagents: fake.seam, webRecipe: testWebRecipe, log: () => undefined, resolveParent: () => fakeParent() };
}

const runOf = (reply: { value?: unknown }) => (reply.value as { run: { title: string } | null }).run;

test('两个会话互不干扰：各自新建、各自读到自己的那份，清空也只清自己', async () => {
  const stores = new RunStores({ noteMigration: false });
  const d = deps(stores);

  const created = await handlePanelEndpoint('pro-tester/new', { title: 'A 会话的测试', sessionId: 'session-aaa', paths: ['x'], strategies: ['test-gap'] }, d);
  assert.equal(((created.value as { run: { title: string } }).run).title, 'A 会话的测试');

  // B 会话打开面板：**什么都看不到**（从前这里会看到 A 的结论——用户报的就是这个）。
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-bbb' }, d)), null, 'B 会话不该看到 A 会话的 run');

  // 各自新建，互不覆盖。
  await handlePanelEndpoint('pro-tester/new', { title: 'B 会话的测试', sessionId: 'session-bbb', paths: ['y'] }, d);
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-aaa' }, d))?.title, 'A 会话的测试', 'A 会话那份没被 B 覆盖');
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-bbb' }, d))?.title, 'B 会话的测试');

  // 落盘是两份文件。
  assert.ok(existsSync(runPath('session-aaa')) && existsSync(runPath('session-bbb')));
  assert.notEqual(runPath('session-aaa'), runPath('session-bbb'));

  // 清空只清自己那份。
  await handlePanelEndpoint('pro-tester/clear', { sessionId: 'session-aaa' }, d);
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-aaa' }, d)), null);
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-bbb' }, d))?.title, 'B 会话的测试', '清空 A 不许动 B');
});

test('同一个会话每次拿到同一个 store；没有会话 id 时落进"无会话"桶', () => {
  const stores = new RunStores({ noteMigration: false });
  assert.equal(stores.for('session-aaa'), stores.for('session-aaa'), '面板轮询与工具调用必须是同一份内存状态');
  assert.notEqual(stores.for('session-aaa'), stores.for('session-bbb'));

  const noSession = stores.for(undefined);
  assert.notEqual(noSession, stores.for('session-aaa'), '无会话调用不许混进某个会话');
  assert.equal(noSession, stores.for(''), '空字符串也算无会话');
  assert.notEqual(runPath(undefined), runPath('session-aaa'));
});

test('旧版全局 run.json：只迁一次，迁进第一个带会话 id 来的会话，并留下出处', async () => {
  // 造一份"旧版"的全局文件（没有 sessionId 字段）。
  writeFileSync(legacyRunPath(), JSON.stringify(createRun('上一版留下的测试', { paths: [], mode: 'describe', targets: [] }), null, 2));
  const stores = new RunStores();
  const d = deps(stores);

  await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-first' }, d);
  // 等待后台迁移 note 完成（避免并发负载下 30ms 固定睡眠抖动）。
  let moved = runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-first', reload: true }, d));
  for (let i = 0; i < 40 && !JSON.stringify(moved).includes('旧版的全局文件迁过来'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    moved = runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-first', reload: true }, d));
  }
  assert.equal(moved?.title, '上一版留下的测试', '第一个带会话 id 来的会话把它收下');
  assert.ok(existsSync(runPath('session-first')), '迁到了这个会话的文件上');
  assert.ok(!existsSync(legacyRunPath()), '旧文件不再占着"待迁移"的位置');
  assert.ok(existsSync(`${legacyRunPath()}.migrated`), '**原件要留档**：万一第一个来问的会话不是它原本的主人，还能人工挪回去');
  assert.ok(JSON.stringify(moved).includes('旧版的全局文件迁过来'), '要说清它从哪来');

  // 别的会话照常从空开始（迁移只发生一次）。
  assert.equal(runOf(await handlePanelEndpoint('pro-tester/state', { sessionId: 'session-second' }, d)), null);
});

test('会话 id → 文件名：非法字符换成下划线，缺省走无会话桶', () => {
  assert.equal(runPath('session-1').split('/').pop(), 'session-1.json');
  assert.equal(runPath('a/b:c').split('/').pop(), 'a_b_c.json');
  assert.equal(runPath('').split('/').pop(), '__no-session__.json');
});
