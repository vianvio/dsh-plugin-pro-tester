/**
 * 面板通道单测：端点契约与两种入口。
 *
 * 端点一律返回**纯数据**（`{ok, value}`），面板不做推导；清单只有一份（`PANEL_ENDPOINTS`），
 * 这里顺带钉住"清单里的每一个都真的能路由到"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { makeRepo } from './helpers/git-repo.js';
import { fakeSubagents } from './helpers/subagents.js';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { handlePanelEndpoint, PANEL_ENDPOINTS } from '../src/pro-tester/panel-rpc/router.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';

const deps = (name: string) => {
  const store = new RunStore(scratchPath(`panel-${name}.json`));
  return {
    store,
    subagents: { list: () => ['spawn'], start: async () => { throw new Error('x'); } },
    log: () => undefined,
    // 「开始修复」的投递口：默认假装投递成功；要验失败路径的测试自己换掉它。
    notifyMainSession: () => ({ ok: true as const }),
  };
};

test('面板端点：读状态、新建、出报告、清空，且都只回数据', async () => {
  const d = deps('basic');
  const empty = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal(empty.ok, true);
  assert.equal((empty.value as { run: unknown }).run, null);
  assert.equal((empty.value as { parallelism: { available: boolean } }).parallelism.available, true);

  const created = await handlePanelEndpoint('pro-tester/new', { title: '面板开的', paths: ['x'] }, d);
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
  // 先跑不依赖内容的那些端点。
  for (const [endpoint, body] of [
    ['pro-tester/state', {}],
    ['pro-tester/detail', {}],
    ['pro-tester/report', {}],
    ['pro-tester/repos', { cwd: process.cwd() }],
    ['pro-tester/new', { title: '契约' }],
    ['pro-tester/dispatch', { strategies: ['architecture'] }],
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
    'pro-tester/new',
    'pro-tester/report',
    'pro-tester/repos',
    'pro-tester/state',
    'pro-tester/verify',
  ]);
});

test('待检查项：手动删除只动清单（发现与报告不受影响），可恢复', async () => {
  const d = deps('dismiss');
  await handlePanelEndpoint('pro-tester/new', { title: '删除' }, d);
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
  const depsWithSeam = { store, subagents: fake.seam, log: () => undefined, notifyMainSession: () => ({ ok: true as const }) };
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
  for (let tick = 0; tick < 100 && store.current()!.tasks[0]!.state !== 'ok'; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fake.prompts[0]?.includes('不要提出新问题'), '复核提示词必须写明不提新问题');

  const checkTask = store.current()!.tasks[0]!;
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
  await handlePanelEndpoint('pro-tester/new', { title: '修复' }, withNotify);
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
  assert.match(sent[0]!.text, /切换后没有附交接块/);
  assert.match(sent[0]!.text, /handoff\.ts:120/);
  assert.match(sent[0]!.text, /不要自己宣布通过/);

  // 投递口失败：错误如实冒出来。
  const failing = { ...d, notifyMainSession: () => ({ ok: false as const, reason: '主对话不在内存里' }) };
  const failed = await handlePanelEndpoint('pro-tester/fix', {}, failing);
  assert.equal(failed.ok, false);
  assert.match(failed.error?.message ?? '', /主对话不在内存里/);
});

test('面板也能派探针：按选中的方向分派，与工具走同一条 dispatch', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [{ command: 'echo hi', output: 'hi' }], findings: [] } }));
  const store = new RunStore(scratchPath('panel-dispatch.json'));
  const d = { store, subagents: fake.seam, log: () => undefined };

  const created = await handlePanelEndpoint('pro-tester/new', { title: '面板派', paths: [fixture.srcDir], strategies: ['duplication'] }, d);
  assert.deepEqual((created.value as { run: { scope: { strategies: string[] } } }).run.scope.strategies, ['duplication'], '新建时选的方向要存进 run');

  const reply = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['duplication'] }, d);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.equal((reply.value as { started: unknown[] }).started.length, 1);
  assert.equal(store.current()!.tasks[0]!.strategy, 'duplication');
  assert.ok(store.current()!.evidence.some((item) => item.source === 'facts:duplication'), '事实照常归档');
});

test('面板派探针：没有 run / 不能并行时如实报错，不假装成功', async () => {
  const empty = deps('panel-dispatch-empty');
  const noRun = await handlePanelEndpoint('pro-tester/dispatch', {}, empty);
  assert.equal(noRun.ok, false);
  assert.match(noRun.error?.message ?? '', /还没有 run/);

  const created = await handlePanelEndpoint('pro-tester/new', { title: '没有并行' }, empty);
  assert.equal(created.ok, true);
  const withoutSeam = { store: empty.store, subagents: undefined, log: () => undefined };
  const reply = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['architecture'] }, withoutSeam);
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /subagents/);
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
