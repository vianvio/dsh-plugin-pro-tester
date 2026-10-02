/**
 * 端到端（二）：**从面板的一次勾选，到一份能交付的报告**，整条链路跑一遍。
 *
 * 这一条把各层串起来，中间没有 mock 逻辑（只有子代理是假的——真子代理要模型参与，测试里不可能）：
 *
 * 面板列仓库 → 面板按提交记录新建（范围展开）→ 工具并行分派（范围进提示词）→ 回收证据与发现
 * → 宿主再记两条（一条有证据、一条没有）→ 记方案 → 出报告。
 *
 * 断言的是**交付物**：报告里范围说得出出处、等级由证据推、阶段走到完成。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { makeRepo } from './helpers/git-repo.js';
import { fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';

test('端到端：面板选提交记录 → 并行探针 → 回收证据 → 方案 → 报告', async () => {
  // 真仓库：一次提交 + 一处未提交改动 + 一个未跟踪文件
  const repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commit('第一次提交');
  repo.write('a.txt', 'one-changed\n');
  repo.write('untracked.txt', 'new\n');

  const store = new RunStore(scratchPath('e2e-flow.json'));
  const fake = fakeSubagents(({ label }) => ({ structured: findingsPayload(label, 'a.txt:1') }));
  // 工具要的是"现取提供方"的函数（宿主可能没有子代理服务）；面板端点要的是当下的提供方。
  const toolsDeps = { store, subagents: () => fake.seam, log: () => undefined };
  const panelDeps = { store, subagents: fake.seam, log: () => undefined };
  const tools = new Map(goodTesterTools(toolsDeps).map((tool) => [tool.name, tool]));
  const execCtx = () => ({ agent: {}, signal: new AbortController().signal }) as never;
  const call = async (name: string, args: unknown = {}): Promise<string> => String(await tools.get(name)!.execute(args, execCtx()));

  // 1) 面板列仓库：这是"按提交记录测"的入口。
  const scan = await handlePanelEndpoint('pro-tester/repos', { cwd: repo.root }, panelDeps);
  const scanned = (scan.value as { repos: { root: string; uncommitted: { files: number } | null }[] }).repos;
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0]!.uncommitted?.files, 2);

  // 2) 面板新建：勾"未提交改动"，范围展开成具体文件。
  const created = await handlePanelEndpoint('pro-tester/new', { cwd: repo.root, targets: [{ repo: repo.root, kind: 'uncommitted' }] }, panelDeps);
  const run = (created.value as { run: { scope: { mode: string; targets: { files: string[] }[] } } }).run;
  assert.equal(run.scope.mode, 'git');
  assert.deepEqual(run.scope.targets[0]!.files.sort(), ['a.txt', 'untracked.txt']);

  // 3) 并行分派（wait=true 直接拿结局）：范围必须进到探针的提示词里。
  const dispatched = JSON.parse(await call('tester_dispatch', { tasks: [{ label: '改动文件', area: 'a.txt', prompt: '跑一遍未提交改动的真实路径' }], wait: true }));
  assert.equal(dispatched.settled[0].state, 'ok');
  assert.match(fake.prompts[0] ?? '', /未提交改动（2 个文件）/, '范围与提交记录脱钩，报告就失去了凭据');
  assert.match(fake.prompts[0] ?? '', /a\.txt/);

  // 4) 宿主自己记两条：一条有证据、一条只有怀疑。
  const hostVerified = JSON.parse(await call('tester_finding', { title: '宿主看到的实现错误', kind: 'bug', severity: 'blocker', area: 'a.txt', cause: '条件写反', command: 'echo probe', output: 'probe' }));
  assert.equal(hostVerified.evidenceLevel, 'verified');
  const hostStatic = JSON.parse(await call('tester_finding', { title: '宿主的一个怀疑', kind: 'risk', severity: 'minor', area: 'a.txt', cause: '读代码看到的' }));
  assert.equal(hostStatic.evidenceLevel, 'static');

  // 5) 方案 → 报告。
  await call('tester_plan', { unit: ['断言未提交改动被覆盖'], e2e: ['真机跑一次未提交改动的路径'] });
  const report = await call('tester_report');

  // —— 交付物断言 ——
  const current = store.current()!;
  assert.equal(current.phase, 'done', '出过报告 → 流程走完（不再停在"并行分派"）');
  assert.ok(current.reportAt);
  assert.equal(current.tasks.length, 1);
  assert.equal(current.tasks[0]!.findingIds.length, 2, '探针的两条发现都要归到它自己头上');

  const verified = current.findings.filter((finding) => finding.evidenceLevel === 'verified');
  const staticOnes = current.findings.filter((finding) => finding.evidenceLevel === 'static');
  assert.equal(verified.length, 2, '探针一条 + 宿主一条');
  assert.equal(staticOnes.length, 2, '探针一条 + 宿主一条');

  // 范围说得出出处（范围必须有来源）。
  assert.match(report, /- 范围：未提交改动（2 个文件）/);
  assert.doesNotMatch(report, /范围：（未指定）/);
  // 分区：能复现的与怀疑不能混。
  const reproducibleAt = report.indexOf('## 一、可复现的问题');
  const staticAt = report.indexOf('## 二、未验证的怀疑');
  assert.ok(reproducibleAt >= 0 && staticAt > reproducibleAt);
  const firstSection = report.slice(reproducibleAt, staticAt);
  assert.match(firstSection, /宿主看到的实现错误/);
  assert.match(firstSection, /echo probe/);
  assert.doesNotMatch(firstSection, /宿主的一个怀疑/);
  assert.match(report.slice(staticAt), /宿主的一个怀疑/);
  // 证据附录：命令可复算。
  assert.match(report, /## [^、]+、证据附录/);
  assert.match(report, /echo .*改动文件/);

  // 面板读回的是同一份事实：状态、详情都能对上。
  const state = await handlePanelEndpoint('pro-tester/state', {}, panelDeps);
  const panelRun = (state.value as { run: { phase: string; findings: unknown[] } }).run;
  assert.equal(panelRun.phase, 'done');
  assert.equal(panelRun.findings.length, 4);
  const detail = await handlePanelEndpoint('pro-tester/detail', { id: verified[0]!.id }, panelDeps);
  assert.ok((detail.value as { supporting: unknown[] }).supporting.length >= 1, '详情里要能看到支撑证据');
});
