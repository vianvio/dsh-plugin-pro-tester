// @purpose 端到端场景 sc_probe：新建测试（按提交记录/按描述）→ 采集客观事实 → 并行派探针 → 结构化回收与落盘报告
// @scenario sc_probe
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/probe-pipeline.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { panelDeps } from '../../../test/helpers/panel-deps.js';
import { fakeSubagents, findingsPayload } from '../../../test/helpers/subagents.js';
import { makeRepo } from '../../../test/helpers/git-repo.js';
import { collectFacts } from '../../../src/pro-tester/analysis/collect.js';
import { strategyById } from '../../../src/pro-tester/analysis/registry.js';
import { PROBE_STRATEGIES } from '../../../src/pro-tester/domain/strategy.js';
import { deliverReport } from '../../../src/pro-tester/dispatch/deliver-report.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';

test('sc_probe：按提交记录新建 → 事实采集 → 探针回收 → 报告落盘全链路', async () => {
  const repo = makeRepo();
  mkdirSync(join(repo.root, 'src'), { recursive: true });
  repo.write('src/service.ts', 'export function calc(x: number) { return x + 1; }\n');
  repo.commit('feat: add calc service');
  repo.write('src/service.ts', 'export function calc(x: number) { return x + 2; }\n');

  let seq = 0;
  const fake = fakeSubagents(() => ({ structured: findingsPayload(`行为探针-${++seq}`) }));
  const deps = panelDeps('e2e-sc-probe');
  deps.subagents = fake.seam;
  deps.cwd = repo.root;

  const created = await handlePanelEndpoint(
    'pro-tester/new',
    { mode: 'git', targets: [{ repo: repo.root, kind: 'uncommitted' }], strategies: ['behavior', 'architecture'], cwd: repo.root },
    deps,
  );
  assert.equal(created.ok, true, created.error?.message ?? '');
  const runId = (created.value as { run: { id: string } }).run.id;

  // 等待两个方向探针落定
  for (let i = 0; i < 60; i++) {
    const cur = deps.store.current();
    if (cur && cur.tasks.length === 2 && cur.tasks.every((t) => t.state === 'ok')) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const run = deps.store.current()!;
  assert.equal(run.id, runId);
  assert.equal(run.tasks.length, 2);
  assert.ok(run.tasks.every((t) => t.state === 'ok'), '两个方向探针均应收敛为 ok');
  assert.ok(run.findings.length >= 2, '探针交回的结构化发现应写入 run');
  assert.ok(run.evidence.some((e) => e.source.startsWith('facts:')), '客观事实须作为证据归档');

  // 报告真实落盘到 <repo>/.pro-tester/reports/<runId>.md
  const delivered = await deliverReport({ store: deps.store, file: reportFileIo, cwd: repo.root, advancePhase: true });
  const reportFile = deps.store.current()!.reportPath!;
  assert.ok(delivered.bytes > 0);
  assert.equal(existsSync(reportFile), true);
  assert.match(readFileSync(reportFile, 'utf8'), /行为探针/);
});

test('sc_probe：全策略事实采集器真实扫描小型多语言仓库无崩溃', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-facts-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'mini', version: '1.0.0', main: 'src/app.ts' }));
  writeFileSync(join(dir, 'src/app.ts'), 'export const run = (a: number) => a * 2;\n');
  writeFileSync(join(dir, 'src/dup.ts'), 'export const run = (a: number) => a * 2;\n');
  writeFileSync(join(dir, 'test/app.test.ts'), "import assert from 'node:assert/strict';\nimport { run } from '../src/app.js';\ntest('run', () => { assert.equal(run(2), 4); });\n");

  let totalFacts = 0;
  for (const id of ['architecture', 'duplication', 'test-gap', 'logging', 'performance', 'security', 'contract', 'lifecycle', 'deletable', 'pattern'] as const) {
    const spec = strategyById(id);
    assert.ok(spec);
    const out = await collectFacts(spec, [{ root: dir, repoRoot: dir, files: [] }]);
    totalFacts += out.facts.length;
  }
  assert.ok(totalFacts >= 10, `应采集至少 10 条客观事实，实际 ${totalFacts}`);
  assert.ok(PROBE_STRATEGIES.length >= 11);
});

test('sc_probe：无可用子代理时如实报错且保留 run，支持诊断端点查看日志', async () => {
  const deps = panelDeps('e2e-sc-probe-nosub', undefined);
  deps.subagents = undefined;
  deps.diagnostics = { report: () => '# 测试专家 诊断报告\nok\n', adopt: () => undefined, consumerId: () => 'c-test' };
  const created = await handlePanelEndpoint('pro-tester/new', { mode: 'describe', description: '验证降级', cwd: deps.cwd }, deps);
  assert.equal(created.ok, true);
  const val = created.value as { autoDispatch?: { started: boolean; reason?: string } };
  assert.equal(val.autoDispatch?.started, false);
  const diag = await handlePanelEndpoint('pro-tester/diagnostics', {}, deps);
  assert.equal(diag.ok, true);
  assert.match((diag.value as { report: string }).report, /诊断报告/);
});
