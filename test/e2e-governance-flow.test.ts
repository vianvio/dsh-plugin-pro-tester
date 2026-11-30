/**
 * **端到端：测试方案治理与新建测试统一闭环**（真端点 + 真落盘 + 实时磁盘盘点 + 并行治理探针）。
 *
 * 1. `tester_coverage` 记录场景基线与实测覆盖率；
 * 2. `pro-tester/governance` 实时扫描 `.pro-tester/cases/` 返回真实文件、缺口与重复；
 * 3. `pro-tester/scenario` 逐条拍板（confirmed / rejected）；
 * 4. 发起治理不再往对话塞纯文本任务书，而是走统一的 `pro-tester/new`（`mode: 'governance'`），
 *    自动采集 `facts:suite` 并行分派 3 个治理探针；
 * 5. 在 `.pro-tester/cases/e2e/` 落盘带 `@scenario` 头的正式用例并回填覆盖率后，三条判词全部达标。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { governancePath } from '../src/pro-tester/persistence/governance-store.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import type { GovernanceSnapshot } from '../src/pro-tester/domain/governance.js';

async function call(deps: Record<string, unknown>, endpoint: string, body: Record<string, unknown> = {}): Promise<any> {
  const reply = await handlePanelEndpoint(endpoint as never, { sessionId: 'session-e2e', ...body }, deps as never);
  if (!reply.ok) throw new Error(`${endpoint} 失败：${reply.error?.message ?? ''}`);
  return reply.value;
}

test('端到端：记场景 → 逐条确认 → 统一发起治理 run（带 facts:suite）→ 落盘规范用例 → 达标', async () => {
  const home = mkdtempSync(join(tmpdir(), 'gov-home-'));
  const repo = mkdtempSync(join(tmpdir(), 'gov-repo-'));
  const previousHome = process.env.MESH_PRO_TESTER_HOME;
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    const store = new RunStore(scratchPath(`gov-${Math.random().toString(36).slice(2)}.json`));
    const fake = fakeSubagents(({ label }) => ({ structured: findingsPayload(label) }));
    const tools = new Map(
      goodTesterTools({
        storeFor: () => store,
        subagents: () => fake.seam,
        webRecipe: testWebRecipe,
        reportFile: reportFileIo,
        log: () => undefined,
      }).map((tool) => [tool.name, tool]),
    );
    const exec = { agent: { ...fakeParent(), session: { id: 'session-e2e', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
    const callTool = async (name: string, args: unknown = {}): Promise<any> => JSON.parse(String(await tools.get(name)!.execute(args, exec)));

    const deps = {
      storeFor: () => store,
      subagents: fake.seam,
      resolveParent: () => fakeParent(),
      webRecipe: testWebRecipe,
      log: () => undefined,
      logWarn: () => undefined,
    };

    // 1) 一开始：空的一份，且实时返回空的 .pro-tester/cases/ 盘点。
    const empty = (await call(deps, 'pro-tester/governance', { cwd: repo })) as GovernanceSnapshot;
    assert.equal(empty.scenarios.length, 0);
    assert.equal(empty.cwdSource, 'body');
    assert.equal(empty.suite?.cases.length, 0);

    // 2) 记录三条候选场景 + 覆盖率（缺命令必须被拒）。
    const recorded = await callTool('tester_coverage', {
      scenarios: [
        { name: '下单到支付', steps: ['加购', '下单', '支付'], expected: '订单 paid', status: 'proposed' },
        { name: '退款到账', steps: ['申请', '审核', '到账'], status: 'proposed' },
        { name: '优惠券叠加', steps: ['领券', '下单'], status: 'proposed' },
      ],
    });
    assert.equal(recorded.scenario.total, 3);
    const listed = (await call(deps, 'pro-tester/governance', { cwd: repo })) as GovernanceSnapshot;
    assert.equal(new Set(listed.scenarios.map((item) => item.id)).size, 3);
    assert.equal(recorded.scenario.rate, '未开始');
    await assert.rejects(() => callTool('tester_coverage', { e2e: 0.62, total: 0.8 }), /必须带 command/);
    const measured = await callTool('tester_coverage', { e2e: 0.62, total: 0.8, command: 'npx c8 npm run e2e', output: '62% / 80%' });
    assert.equal(measured.verdicts.e2e, '62% < 70%（还差 8%）');

    // 3) 真落盘在项目目录 `.pro-tester/governance.json`。
    const file = governancePath(repo);
    assert.ok(existsSync(file) && file.startsWith(repo));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).scenarios.length, 3);

    // 4) 用户拍板：确认第一条，拒绝后两条。
    const targetId = listed.scenarios[0]!.id;
    const afterConfirm = (await call(deps, 'pro-tester/scenario', { cwd: repo, id: targetId, status: 'confirmed' })) as GovernanceSnapshot;
    assert.equal(afterConfirm.scenarios[0]!.status, 'confirmed');
    await call(deps, 'pro-tester/scenario', { cwd: repo, id: listed.scenarios[1]!.id, status: 'rejected' });
    await call(deps, 'pro-tester/scenario', { cwd: repo, id: listed.scenarios[2]!.id, status: 'rejected' });
    await assert.rejects(() => call(deps, 'pro-tester/scenario', { cwd: repo, id: 'nope', status: 'confirmed' }), /没有场景/);

    // 5) 统一发起治理 run（走 pro-tester/new mode=governance，不再往主对话塞长文）。
    const created = (await call(deps, 'pro-tester/new', { cwd: repo, mode: 'governance' })) as {
      run: { scope: { mode: string }; tasks: { strategy?: string }[] };
      autoDispatch: { started: boolean; tasks?: number };
    };
    assert.equal(created.run.scope.mode, 'governance');
    assert.equal(created.autoDispatch.started, true);
    assert.deepEqual(created.run.tasks.map((t) => t.strategy).sort(), ['suite-consolidate', 'suite-coverage', 'suite-hygiene']);
    // 后台并发池异步启动探针：等 3 个探针收到提示词后再断言事实内容。
    for (let tick = 0; tick < 100 && fake.prompts.length < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(fake.prompts.some((p) => p.includes('下单到支付') && p.includes('已确认·缺口')), '治理探针事实要带上实时场景缺口');

    // 6) 在 `.pro-tester/cases/e2e/` 写入带 `@scenario` 规范头的真实端到端用例（无需改 governance.json 的 coveredBy）。
    const e2eDir = join(repo, '.pro-tester', 'cases', 'e2e');
    mkdirSync(e2eDir, { recursive: true });
    writeFileSync(
      join(e2eDir, 'checkout.test.mjs'),
      `// @purpose 下单到支付完整链路\n// @scenario ${targetId}\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('下单到支付', () => { assert.equal(1, 1); });\n`,
    );

    const done = await callTool('tester_coverage', { e2e: 0.75, total: 0.86, command: 'npx c8 npm run e2e', output: '75% / 86%' });
    assert.deepEqual(done.gaps, [], '磁盘上带 @scenario 头的 e2e 用例自动消除缺口');
    assert.equal(done.verdicts.scenario, '已确认 1 个场景全部有覆盖');
    assert.equal(done.verdicts.e2e, '75% ≥ 70%');
    assert.equal(done.verdicts.total, '86% ≥ 85%');
    assert.equal(done.scenario.rate, '100%');
    assert.equal(done.suite.e2e, 1);
  } finally {
    if (previousHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = previousHome;
  }
});
