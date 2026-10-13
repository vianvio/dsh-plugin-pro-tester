/**
 * 端到端（二）：**从面板的一次勾选，到一份能交付的报告**，整条链路跑一遍。
 *
 * 这一条把各层串起来，中间没有 mock 逻辑（只有子代理是假的——真子代理要模型参与，测试里不可能）：
 *
 * 面板列仓库 → 面板按提交记录新建（**新建即开跑**：范围展开 + 自动派探针）→ 工具再派一个自定义探针
 * → 回收证据与发现 → 宿主再记两条（一条有证据、一条没有）→ 记方案 → 出报告。
 *
 * 断言的是**交付物**：报告里范围说得出出处、等级由证据推、阶段走到完成。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { scratchPath } from './helpers/scratch.js';
import { makeRepo } from './helpers/git-repo.js';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';

test('端到端：面板选提交记录 → 并行探针 → 回收证据 → 方案 → 报告', async () => {
  // 真仓库：一次提交 + 一处未提交改动 + 一个未跟踪文件
  const repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commit('第一次提交');
  repo.write('a.txt', 'one-changed\n');
  repo.write('untracked.txt', 'new\n');

  const store = new RunStore(scratchPath('e2e-flow.json'));
  const fake = fakeSubagents(({ label }) => ({ structured: findingsPayload(label, 'a.txt:1') }));
  // 工具要的是"现取提供方"的函数（宿主可能没有子代理服务）；面板端点要的是当下的提供方 +
  // 这次测试挂靠的父代理（真宿主给的是那个会话的活 Agent）。
  const toolsDeps = { storeFor: () => store, subagents: () => fake.seam, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined };
  const panelDeps = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => fakeParent() };
  const tools = new Map(goodTesterTools(toolsDeps).map((tool) => [tool.name, tool]));
  // 工具从 `exec.agent.session.id` 认会话：这里给一个稳定的会话 id，与面板那条路对得上。
  const execCtx = () => ({ agent: { ...fakeParent(), session: { id: 'session-e2e', header: { delegationDepth: 0 } } }, signal: new AbortController().signal }) as never;
  const call = async (name: string, args: unknown = {}): Promise<string> => String(await tools.get(name)!.execute(args, execCtx()));

  // 1) 面板列仓库：这是"按提交记录测"的入口。
  const scan = await handlePanelEndpoint('pro-tester/repos', { cwd: repo.root }, panelDeps);
  const scanned = (scan.value as { repos: { root: string; uncommitted: { files: number } | null }[] }).repos;
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0]!.uncommitted?.files, 2);

  // 2) 面板新建：勾"未提交改动"，范围展开成具体文件；**新建那一刻探针就出去了**（这里收窄成一个方向）。
  const created = await handlePanelEndpoint('pro-tester/new', { cwd: repo.root, targets: [{ repo: repo.root, kind: 'uncommitted' }], strategies: ['test-gap'] }, panelDeps);
  const createdRun = created.value as { run: { scope: { mode: string; targets: { files: string[] }[] }; tasks: { strategy?: string }[] }; autoDispatch: { started: boolean; tasks?: number } };
  assert.equal(createdRun.run.scope.mode, 'git');
  assert.deepEqual(createdRun.run.scope.targets[0]!.files.sort(), ['a.txt', 'untracked.txt']);
  assert.equal(createdRun.autoDispatch.started, true, '新建即开跑：面板上不该还要人再点一次');
  assert.deepEqual(createdRun.run.tasks.map((task) => task.strategy), ['test-gap']);

  // 3) 工具再派一个自定义探针（wait=true 直接拿结局）：范围必须进到它的提示词里。
  const dispatched = JSON.parse(await call('tester_dispatch', { tasks: [{ label: '改动文件', area: 'a.txt', prompt: '跑一遍未提交改动的真实路径' }], wait: true }));
  assert.equal(dispatched.settled[0].state, 'ok');
  // 自定义探针是最后一个派出去的（前面是新建时自动开跑的那个方向探针）。
  assert.match(fake.prompts.at(-1) ?? '', /未提交改动（2 个文件）/, '范围与提交记录脱钩，报告就失去了凭据');
  assert.match(fake.prompts.at(-1) ?? '', /a\.txt/);

  // 4) 宿主自己记两条：一条有证据、一条只有怀疑。
  const hostVerified = JSON.parse(await call('tester_finding', { title: '宿主看到的实现错误', kind: 'bug', severity: 'blocker', area: 'a.txt', cause: '条件写反', command: 'echo probe', output: 'probe' }));
  assert.equal(hostVerified.evidenceLevel, 'verified');
  const hostStatic = JSON.parse(await call('tester_finding', { title: '宿主的一个怀疑', kind: 'risk', severity: 'minor', area: 'a.txt', cause: '读代码看到的' }));
  assert.equal(hostStatic.evidenceLevel, 'static');

  // 5) 方案 → 报告。
  await call('tester_plan', {
    unit: [{ title: '断言未提交改动被覆盖', code: "test('未提交改动', () => { assert.ok(true); });" }],
    e2e: [{ title: '真机跑一次未提交改动的路径', code: "test('真链路', async () => { assert.equal(await realPath(), 'ok'); });" }],
  });
  const receipt = await call('tester_report');

  // —— 交付物断言 ——
  const current = store.current()!;
  assert.equal(current.phase, 'done', '出过报告 → 流程走完（不再停在"并行分派"）');
  assert.ok(current.reportAt);
  // 报告**必须真落进那个文件**：回执里给的路径是交付物的唯一凭据（读不到就等于这次没交出去）。
  assert.ok(current.reportPath, '报告落在哪要记在 run 上');
  assert.equal(existsSync(current.reportPath!), true, `报告文件不存在：${current.reportPath}`);
  assert.match(current.reportPath!, /\.pro-tester\/reports\//, '落点是项目目录里的 .pro-tester/reports/');
  assert.match(receipt, /\.pro-tester\/reports\//, '回执要给出那个路径');
  // 两个探针：新建时自动开跑的那个方向探针 + 工具派的那个自定义探针。
  assert.deepEqual(current.tasks.map((task) => task.strategy ?? '(自定义)'), ['test-gap', '(自定义)']);
  assert.equal(current.tasks.every((task) => task.findingIds.length === 2), true, '两条发现都要归到跑出它的那个探针头上');

  const verified = current.findings.filter((finding) => finding.evidenceLevel === 'verified');
  const staticOnes = current.findings.filter((finding) => finding.evidenceLevel === 'static');
  assert.equal(verified.length, 3, '两个探针各一条 + 宿主一条');
  assert.equal(staticOnes.length, 3, '两个探针各一条 + 宿主一条');

  // 范围说得出出处（范围必须有来源）。**看的是落盘那一份报告**：进对话的只有回执 + 路径。
  const report = readFileSync(current.reportPath!, 'utf8');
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
  // **回执才是模型读到的东西**：路径 + 分区计数，且不含任何一条发现的标题（否则又等于贴了一份小报告）。
  assert.match(receipt, /报告写完了/);
  assert.match(receipt, /\.pro-tester\/reports\//);
  assert.match(receipt, /一、可复现的问题：3 条；二、未验证的怀疑：3 条/);
  assert.doesNotMatch(receipt, /宿主看到的实现错误/);

  // 面板读回的是同一份事实：状态、详情都能对上。
  const state = await handlePanelEndpoint('pro-tester/state', {}, panelDeps);
  const panelRun = (state.value as { run: { phase: string; findings: unknown[] } }).run;
  assert.equal(panelRun.phase, 'done');
  assert.equal(panelRun.findings.length, 6, '面板读回的是同一份事实（探针 4 条 + 宿主 2 条）');
  const detail = await handlePanelEndpoint('pro-tester/detail', { id: verified[0]!.id }, panelDeps);
  assert.ok((detail.value as { supporting: unknown[] }).supporting.length >= 1, '详情里要能看到支撑证据');
});
