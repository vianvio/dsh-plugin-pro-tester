/**
 * 面板通道单测：端点契约与两种入口。
 *
 * 端点一律返回**纯数据**（`{ok, value}`），面板不做推导；清单只有一份（`PANEL_ENDPOINTS`），
 * 这里顺带钉住"清单里的每一个都真的能路由到"。
 *
 * 派探针那条路（新建即开跑 / 重跑 / 派不出去）在 `panel-probes.test.ts`——依赖同一份 `panelDeps`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { scratchPath } from './helpers/scratch.js';
import { makeRepo } from './helpers/git-repo.js';
import { fakeParent, fakeSubagents } from './helpers/subagents.js';
import { handlePanelEndpoint, PANEL_ENDPOINTS } from '../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { snapshot } from '../src/pro-tester/persistence/run-store.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';

test('面板端点：读状态、新建、出报告、清空，且都只回数据', async () => {
  const d = deps('basic');
  const empty = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal(empty.ok, true);
  assert.equal((empty.value as { run: unknown }).run, null);
  assert.equal((empty.value as { parallelism: { available: boolean } }).parallelism.available, true);

  const created = await handlePanelEndpoint('pro-tester/new', { title: '面板开的', paths: ['x'], cwd: d.cwd }, d);
  assert.equal((created.value as { run: { title: string } }).run.title, '面板开的');

  recordFinding(d.store.current()!, {
    title: '面板里能看到的问题',
    kind: 'bug',
    severity: 'major',
    area: 'x',
    cause: 'c',
    source: 'host',
    evidence: { command: 'echo hi', output: 'hi' },
  });
  await d.store.persist();

  const report = await handlePanelEndpoint('pro-tester/report', {}, d);
  assert.match((report.value as { report: string }).report, /面板里能看到的问题/);
  assert.match((report.value as { report: string }).report, /echo hi/);

  const detail = await handlePanelEndpoint('pro-tester/detail', { id: d.store.current()!.findings[0]!.id }, d);
  assert.equal((detail.value as { finding: { id: string } }).finding.id, d.store.current()!.findings[0]!.id);

  assert.equal((await handlePanelEndpoint('pro-tester/clear', {}, d)).ok, true);
  assert.equal(d.store.current(), null);

  const unknown = await handlePanelEndpoint('pro-tester/nope', {}, d);
  assert.equal(unknown.ok, false);
  assert.match(unknown.error?.message ?? '', /nope/);
});

test('端点清单只有一份：列出来的每一个都能路由到（且面板不认识的会被拒）', async () => {
  const d = deps('contract');
  (d as { runCase?: unknown }).runCase = async () => ({ ok: true, exitCode: 0, reproduced: true, command: 'node --test x', evidenceId: 'ev_x', output: 'ok' }); // 执行面由宿主注入：这里只证明端点路由得通
  // 先跑不依赖内容的那些端点。
  for (const [endpoint, body] of [
    ['pro-tester/state', {}],
    ['pro-tester/detail', {}],
    ['pro-tester/report', {}],
    ['pro-tester/repos', { cwd: process.cwd() }],
    ['pro-tester/new', { title: '契约', cwd: d.cwd }],
    ['pro-tester/dispatch', { strategies: ['architecture'] }],
    // 治理三项：读（按仓库）+ 改场景状态 + 开始治理（没接主对话通道时如实报错，所以这里只验路由）。
    ['pro-tester/governance', { cwd: process.cwd() }],
  ] as const) {
    const reply = await handlePanelEndpoint(endpoint, body, d);
    assert.equal(reply.ok, true, `${endpoint} 应该能路由到：${reply.error?.message ?? ''}`);
  }
  // 待检查相关的三个端点要先有一条发现。
  const { finding } = recordFinding(d.store.current()!, {
    title: '契约条目',
    kind: 'bug',
    severity: 'major',
    area: 'a',
    cause: 'c',
    source: 'host',
    evidence: { command: 'pwd', output: '/tmp' },
  });
  await d.store.persist();
  for (const [endpoint, body] of [
    ['pro-tester/verify', { ids: [finding.id] }],
    ['pro-tester/fix', {}],
    ['pro-tester/dismiss', { ids: [finding.id] }],
    // 「跑用例」也要真路由一次：执行面是替身，端点这条路必须通。请求体走共享构造函数，
    // 这样"面板发什么、端点读什么"是同一份（真发现：面板发 id、端点读 findingId → 点了没反应）。
    ['pro-tester/run-case', runCaseRequest(undefined, finding.id)],
  ] as const) {
    const reply = await handlePanelEndpoint(endpoint, body, d);
    assert.equal(reply.ok, true, `${endpoint} 应该能路由到：${reply.error?.message ?? ''}`);
  }
  assert.equal((await handlePanelEndpoint('pro-tester/clear', {}, d)).ok, true);

  // 快照：这张清单就是面板与宿主之间约定的全部端点。
  assert.deepEqual([...PANEL_ENDPOINTS].sort(), [
    'pro-tester/clear',
    'pro-tester/detail',
    'pro-tester/dismiss',
    'pro-tester/dispatch',
    'pro-tester/fix',
    'pro-tester/govern',
    'pro-tester/governance',
    'pro-tester/new',
    'pro-tester/report',
    'pro-tester/repos',
    'pro-tester/run-case',
    'pro-tester/scenario',
    'pro-tester/settings',
    'pro-tester/settings-save',
    'pro-tester/state',
    'pro-tester/stop',
    'pro-tester/verify',
  ]);
});

test('待检查项：手动删除只动清单（发现与报告不受影响），可恢复', async () => {
  const d = deps('dismiss');
  await handlePanelEndpoint('pro-tester/new', { title: '删除', cwd: d.cwd }, d);
  const { finding } = recordFinding(d.store.current()!, { title: '条目', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host' });
  await d.store.persist();

  const removed = await handlePanelEndpoint('pro-tester/dismiss', { ids: [finding.id] }, d);
  assert.equal(removed.ok, true);
  assert.deepEqual(d.store.current()!.checklist?.dismissed, [finding.id]);
  assert.equal(d.store.current()!.findings.length, 1, '发现不能被删掉');
  const report = await handlePanelEndpoint('pro-tester/report', {}, d);
  assert.match((report.value as { report: string }).report, /条目/, '报告里的发现照旧');
  assert.match((report.value as { report: string }).report, /被手动移除清单/);

  const restored = await handlePanelEndpoint('pro-tester/dismiss', { ids: [finding.id], undo: true }, d);
  assert.equal(restored.ok, true);
  assert.deepEqual(d.store.current()!.checklist?.dismissed, []);
});

test('复核：只回答每条还在不在，写进清单、不产生新发现', async () => {
  const fake = fakeSubagents(() => ({
    structured: { findingId: 'ignored-on-purpose', status: 'still-here', note: '还是坏的', commandsRun: [{ command: 'node probe.mjs', output: 'still broken', exitCode: 1 }] },
  }));
  const store = new RunStore(scratchPath('panel-verify.json'));
  const depsWithSeam = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, notifyMainSession: () => ({ ok: true as const }), resolveParent: () => fakeParent() };
  await handlePanelEndpoint('pro-tester/new', { title: '复核' }, depsWithSeam);
  const { finding } = recordFinding(store.current()!, {
    title: '重试次数不对',
    kind: 'bug',
    severity: 'major',
    area: 'retry',
    cause: '循环条件写反',
    source: 'host',
    repro: ['node retry-probe.mjs'],
    evidence: { command: 'node retry-probe.mjs', output: 'attempts=1 expected=3', exitCode: 0 },
  });
  await store.persist();

  const reply = await handlePanelEndpoint('pro-tester/verify', { ids: [finding.id] }, depsWithSeam);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  // 复核在后台跑：等它落状态（最多 ~1 秒）。
  const checkTaskOf = () => store.current()!.tasks.find((task) => task.checkOf === finding.id);
  for (let tick = 0; tick < 100 && checkTaskOf()?.state !== 'ok'; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  // 复核那条提示词在自动开跑的那几个探针后面（并发下顺序不保证，按内容找）。
  assert.ok(fake.prompts.some((prompt) => prompt.includes('不要提出新问题')), '复核提示词必须写明不提新问题');
  assert.equal(fake.prompts.filter((prompt) => prompt.includes('不要提出新问题')).length, 1, '复核提示词只该有一条');

  const checkTask = checkTaskOf()!;
  assert.equal(checkTask.checkOf, finding.id);
  assert.equal(store.current()!.findings.length, 1, '复核不产生新发现');
  // 状态写错（still-here 不是合法值）→ 落成 unclear，而不是猜。
  assert.equal(store.current()!.checklist?.results?.[finding.id]?.status, 'unclear');
  assert.equal(store.current()!.checklist?.results?.[finding.id]?.taskId, checkTask.id);
  assert.ok(store.current()!.evidence.some((item) => item.source === checkTask.id), '复核命令要归档成证据');
});

test('开始修复：把待检查项投进会话；投不出去就如实报错', async () => {
  const sent: { sessionId?: string; text: string }[] = [];
  const d = deps('fix');
  const withNotify = { ...d, notifyMainSession: (sessionId: string | undefined, text: string) => { sent.push({ sessionId, text }); return { ok: true as const }; } };
  const fixRepo = mkdtempSync(join(tmpdir(), 'panel-fix-'));
  await handlePanelEndpoint('pro-tester/new', { title: '修复', cwd: fixRepo }, withNotify);
  const { finding } = recordFinding(d.store.current()!, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'blocker',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '判断写反',
    source: 'host',
    evidence: { command: 'node probe.mjs', output: 'handoffAttached=false' },
  });
  await d.store.persist();

  const reply = await handlePanelEndpoint('pro-tester/fix', { sessionId: 's_1' }, withNotify);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.sessionId, 's_1');
  // 正文**不列**条目（连标题与位置都不列）——它只有条数 + 报告路径 + 干什么。
  assert.match(sent[0]!.text, /有 1 条要处理的条目/);
  assert.match(sent[0]!.text, /想细报告：\S+\.pro-tester\/reports\//);
  assert.doesNotMatch(sent[0]!.text, /切换后没有附交接块|handoff\.ts:120/, '细节在报告里，不抄进对话');
  assert.match(sent[0]!.text, /不要自己宣布通过/);
  // 给模型的工单：复核怎么走是用户在面板上的操作，不该塞进模型的任务里；也不用 markdown（纯文本呈现）。
  assert.doesNotMatch(sent[0]!.text, /复核由/);
  assert.doesNotMatch(sent[0]!.text, /\*\*/);
  // 面板要说清"投进去之后会不会立刻开始"（`inject` 不唤醒）与**报告落在哪**：工单的细节全指着那个文件
  // （落盘失败就不许投，正反两条用例在 `panel-report-save.test.ts`）。
  const value = reply.value as { injected: boolean; items: number; obsolete: number; woke: boolean; report?: string };
  assert.deepEqual({ injected: value.injected, items: value.items, obsolete: value.obsolete, woke: value.woke }, { injected: true, items: 1, obsolete: 0, woke: true });
  assert.match(value.report ?? '', /\.pro-tester\/reports\//, '回执要说清报告落在哪');
  assert.ok(sent[0]!.text.includes(value.report!), '工单正文里要带着同一个路径');
  const noWake = { ...d, notifyMainSession: () => ({ ok: true as const, woke: false }) };
  const second = (await handlePanelEndpoint('pro-tester/fix', {}, noWake)).value as Record<string, unknown>;
  assert.equal(second.woke, false, '宿主只支持 inject 时如实回报不唤醒（面板据此说清"它不会自己开始"）');
  assert.match(String(second.report), /\.pro-tester\/reports\//, '第二份回执同样要带报告落点');

  // 投递口失败：错误如实冒出来。
  const failing = { ...d, notifyMainSession: () => ({ ok: false as const, reason: '主对话不在内存里' }) };
  const failed = await handlePanelEndpoint('pro-tester/fix', {}, failing);
  assert.equal(failed.ok, false);
  assert.match(failed.error?.message ?? '', /主对话不在内存里/);
});


test('两种入口：选了提交记录走 git，否则走描述（描述为空 = 模型自行判断）', async () => {
  const repo = makeRepo();
  repo.write('x.txt', 'x\n');
  repo.commit('只有一次提交');
  const d = deps('entries');

  const gitRun = await handlePanelEndpoint('pro-tester/new', { cwd: repo.root, targets: [{ repo: repo.root, kind: 'commit', ref: 'HEAD' }] }, d);
  const created = (gitRun.value as { run: { scope: { mode: string; targets: { files: string[] }[] }; title: string } }).run;
  assert.equal(created.scope.mode, 'git');
  assert.deepEqual(created.scope.targets[0]!.files, ['x.txt'], '范围要展开到具体文件');
  assert.match(created.title, /提交记录/);

  await handlePanelEndpoint('pro-tester/clear', {}, d);
  const describeRun = await handlePanelEndpoint('pro-tester/new', { description: '换座席时的上下文交接' }, d);
  const described = (describeRun.value as { run: { scope: { mode: string; targets: unknown[] }; title: string } }).run;
  assert.equal(described.scope.mode, 'describe');
  assert.equal(described.scope.targets.length, 0);
  assert.equal(described.title, '换座席时的上下文交接');

  await handlePanelEndpoint('pro-tester/clear', {}, d);
  const emptyRun = await handlePanelEndpoint('pro-tester/new', { description: '' }, d);
  const judged = (emptyRun.value as { run: { scope: { mode: string; claim?: string }; events: unknown[] } }).run;
  assert.equal(judged.scope.mode, 'describe');
  assert.equal(judged.scope.claim, undefined, '没描述就没有"要验证的声称"');
  assert.match(JSON.stringify(judged.events), /模型自行判断/);

  // 仓库扫描端点：面板那一栏的数据来源。
  const scanReply = await handlePanelEndpoint('pro-tester/repos', { cwd: repo.root }, d);
  assert.equal((scanReply.value as { repos: unknown[] }).repos.length, 1);
});
