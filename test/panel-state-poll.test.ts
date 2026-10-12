/**
 * 被轮询的那个端点（`pro-tester/state`）：**送什么、什么时候不用重送**。
 *
 * 真发现（性能方向）：它从前每次 `snapshot(store.current())`——整份 run 的深拷贝——原样回浏览器，
 * 而且没有任何变更判据：客户端每 1.5 秒拿到一份全新对象图，`useMemo([run])` 永远不命中，整棵面板树
 * 白白重算。最坏的真实 run 一轮 1243KB、其中 785KB（63%）是面板从不渲染的探针提示词。
 *
 * 这里钉的是**线上的契约**（客户端那一半在 `test/panel-state-merge.test.ts`）：带对版本 → 只回轻量
 * 字段；没带 / 版本不对 → 回整份（裁剪过的）；改一次 → 版本必须变。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { createRun, recordEvidence, startTask } from '../src/pro-tester/persistence/mutations.js';

const MARKER = 'PROBE-PROMPT-MARKER';
const PROMPT_CHARS = 30_000;

interface StateReply {
  ok: boolean;
  value?: { rev?: string; unchanged?: boolean; run?: { tasks: Record<string, unknown>[] } | null };
}

/** 一个真形状的 run：派过 20 条探针（每条 3 万字提示词）、收了 20 条证据。 */
function seeded(name: string) {
  const d = deps(name);
  const run = createRun('轮询', { paths: [] });
  for (let i = 0; i < 20; i += 1) startTask(run, { label: `探针 ${i}`, area: 'src', prompt: `${MARKER}${'x'.repeat(PROMPT_CHARS)}`, provider: 'spawn' });
  for (let i = 0; i < 20; i += 1) recordEvidence(run, { command: `cmd ${i}`, output: 'y'.repeat(1000), exitCode: 0, source: 'host' });
  d.store.set(run);
  return d;
}

const poll = async (d: ReturnType<typeof seeded>, rev?: string): Promise<StateReply> =>
  (await handlePanelEndpoint('pro-tester/state', rev ? { rev } : {}, d)) as unknown as StateReply;

test('第一轮：给整份（裁过的、没有提示词），并把这一份的版本告诉客户端', async () => {
  const d = seeded('state-poll-first');
  const first = await poll(d);
  assert.equal(first.ok, true);
  assert.equal(typeof first.value?.rev, 'string', '版本号是客户端下次"别重发"的判据，必须有');
  assert.notEqual(first.value?.unchanged, true);
  assert.equal(first.value?.run?.tasks.length, 20);
  const text = JSON.stringify(first.value);
  assert.equal(text.includes(MARKER), false, '探针提示词不该跟着轮询回浏览器');
  assert.ok(text.length < JSON.stringify(d.store.current()).length / 5, `一轮回话应当远小于内存里那份 run：实测 ${(text.length / 1024).toFixed(0)}KB / ${(JSON.stringify(d.store.current()).length / 1024).toFixed(0)}KB`);
});

test('没变的下一轮：只回轻量字段，run 一个字都不重发', async () => {
  const d = seeded('state-poll-same');
  const first = await poll(d);
  const second = await poll(d, first.value!.rev);
  assert.equal(second.ok, true);
  assert.equal(second.value?.unchanged, true, '内容没变就该明说，而不是又发一份');
  assert.equal(second.value?.run, undefined, '这句话里不该带 run（带了就等于重发）');
  assert.equal(second.value?.rev, first.value?.rev);
  const size = JSON.stringify(second.value).length;
  assert.ok(size * 10 < JSON.stringify(first.value).length, `没变的那一轮必须小得多：实测 ${size}B vs ${JSON.stringify(first.value).length}B`);
});

test('改一次之后：旧版本不再被认，回新的一份 + 新版本', async () => {
  const d = seeded('state-poll-changed');
  const first = await poll(d);
  await d.store.mutate((run) => startTask(run, { label: '补跑', area: 'src', prompt: MARKER, provider: 'spawn' }));

  const again = await poll(d, first.value!.rev);
  assert.notEqual(again.value?.unchanged, true, 'run 改过了：旧版本号必须失效');
  assert.equal(again.value?.run?.tasks.length, 21, '客户端要拿到改后的那一份');
  assert.notEqual(again.value?.rev, first.value?.rev, '版本号要跟着变，否则下一次轮询又会误判成"没变"');
});

test('没带版本（刚打开面板 / 换了宿主进程）：照旧回整份，判据不许猜', async () => {
  const d = seeded('state-poll-norev');
  const reply = await poll(d);
  assert.equal(reply.value?.unchanged, undefined);
  assert.equal(reply.value?.run?.tasks.length, 20);
});

test('「新建」的回话也走同一条契约：刚派完探针的那一刻不带提示词', async () => {
  const d = deps('state-poll-new');
  const created = (await handlePanelEndpoint('pro-tester/new', { title: '新建就开跑', paths: ['x'] }, d)) as unknown as { ok: boolean; value?: { run?: { tasks: Record<string, unknown>[] } } };
  const tasks = created.value?.run?.tasks ?? [];
  assert.ok(tasks.length >= 1, '新建会自动开跑，回话里要有那些任务');
  assert.equal(tasks.some((task) => 'prompt' in task), false, '每条任务上挂着一份约 3 万字的提示词，面板不渲染它');
  assert.ok(JSON.stringify(created.value).length < JSON.stringify(d.store.current()).length, '回话要比内存里那份（含提示词）小');
});
