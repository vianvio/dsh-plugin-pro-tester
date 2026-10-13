/**
 * **端到端：测试方案治理闭环**（真端点 + 真落盘 + 真注入；只替身"主对话"那一侧）。
 *
 * 为什么单独一条 e2e：这条链路上有四处只有拼起来才成立的东西——
 *
 * 1. **工具**（`tester_coverage`）把场景与覆盖率写进**按仓库**的那份状态；
 * 2. **读端点**（`pro-tester/governance`）按会话工作区把它读回来（`cwdForPanel` 的判据）；
 * 3. **动作端点**（`pro-tester/scenario`）把"要不要做"落盘并回新状态；
 * 4. **「开始治理」**（`pro-tester/govern`）把任务书注入主对话，且正文里必须带着**当时**的缺口与数字。
 *
 * 单测各自绿而这条链断掉的典型症状：面板上确认了场景、主对话收到的正文里却还是"0 个场景"。
 * 所以这里一路走真端点、真磁盘（临时 `MESH_PRO_TESTER_HOME`），只在最后一跳用一个记录用的替身接住正文。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeParent } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { governancePath } from '../src/pro-tester/persistence/governance-store.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import type { GovernanceState } from '../src/pro-tester/domain/governance.js';

/** 走真端点：返回 `value`（失败直接抛，免得测试把"端点报错"当成"数据就是这样"）。 */
async function call(deps: Record<string, unknown>, endpoint: string, body: Record<string, unknown> = {}): Promise<any> {
  const reply = await handlePanelEndpoint(endpoint as never, { sessionId: 'session-e2e', ...body }, deps as never);
  if (!reply.ok) throw new Error(`${endpoint} 失败：${reply.error?.message ?? ''}`);
  return reply.value;
}

test('端到端：记场景 → 读回判词 → 逐条确认 → 开始治理（正文带当时的缺口）→ 补覆盖 → 达标', async () => {
  const home = mkdtempSync(join(tmpdir(), 'gov-home-'));
  const repo = mkdtempSync(join(tmpdir(), 'gov-repo-'));
  const previousHome = process.env.MESH_PRO_TESTER_HOME;
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    const store = new RunStore(scratchPath(`gov-${Math.random().toString(36).slice(2)}.json`));
    const injected: string[] = [];
    const tools = new Map(
      goodTesterTools({
        storeFor: () => store,
        subagents: () => undefined,
        webRecipe: testWebRecipe,
        reportFile: reportFileIo,
        log: () => undefined,
      }).map((tool) => [tool.name, tool]),
    );
    // 工具那条路：会话工作区 = 这个临时仓库（`cwdOf` 读 `exec.agent.session.header.cwd`）。
    const exec = { agent: { ...fakeParent(), session: { id: 'session-e2e', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
    const callTool = async (name: string, args: unknown = {}): Promise<any> => JSON.parse(String(await tools.get(name)!.execute(args, exec)));

    const deps = {
      storeFor: () => store,
      subagents: undefined,
      resolveParent: () => fakeParent(),
      webRecipe: testWebRecipe,
      log: () => undefined,
      logWarn: () => undefined,
      // 「主对话」那一侧：真实宿主是 agents 服务；这里只把正文接住。
      notifyMainSession: (_sessionId: string | undefined, text: string) => {
        injected.push(text);
        return { ok: true as const, woke: true };
      },
    };

    // 1) 一开始：空的一份，且**不撒谎**（未开始，不是 100%）。
    const empty = (await call(deps, 'pro-tester/governance', { cwd: repo })) as GovernanceState & { cwdSource: string };
    assert.equal(empty.scenarios.length, 0);
    assert.equal(empty.cwdSource, 'body', '面板带了 cwd 就按它找（判据与探测那一侧同源）');

    // 2) 模型记三条候选 + 一次覆盖率（覆盖率必须带命令）。
    const recorded = await callTool('tester_coverage', {
      scenarios: [
        { name: '下单到支付', steps: ['加购', '下单', '支付'], expected: '订单 paid', status: 'proposed' },
        { name: '退款到账', steps: ['申请', '审核', '到账'], status: 'proposed' },
        { name: '优惠券叠加', steps: ['领券', '下单'], status: 'proposed' },
      ],
    });
    assert.equal(recorded.scenario.total, 3);
    const ids = ((await call(deps, 'pro-tester/governance', { cwd: repo })) as GovernanceState).scenarios.map((item) => item.id);
    assert.equal(new Set(ids).size, 3, '同一毫秒里记多条场景不许撞 id（真 bug：撞了会点错行、互相覆盖）');
    assert.equal(recorded.scenario.rate, '未开始', '候选不算数：没有已确认场景就是"未开始"');
    await assert.rejects(
      () => callTool('tester_coverage', { e2e: 0.62, total: 0.8 }),
      /必须带 command/,
      '没有命令的覆盖率不是证据（工具这一层就拦住）',
    );
    const measured = await callTool('tester_coverage', { e2e: 0.62, total: 0.8, command: 'npx c8 npm run e2e', output: '62% / 80%' });
    assert.equal(measured.verdicts.e2e, '62% < 70%（还差 8%）');

    // 3) 真落盘：磁盘上就是 `<DSH_HOME>/governance/<仓库 key>.json`（换会话读的是同一份）。
    const file = governancePath(repo);
    assert.ok(existsSync(file), `治理状态要落在 ${file}`);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).scenarios.length, 3);
    assert.ok(file.startsWith(repo), '治理资产落在**项目目录**里（要能跟着仓库走、能 review）');

    // 4) 读端点把它读回来（面板看到的与工具写的必须是同一份）。
    const listed = (await call(deps, 'pro-tester/governance', { cwd: repo })) as GovernanceState;
    assert.deepEqual(listed.scenarios.map((item) => item.status), ['proposed', 'proposed', 'proposed']);

    // 5) 用户在面板上逐条拍板：一条要做、一条不要。
    const afterConfirm = (await call(deps, 'pro-tester/scenario', { cwd: repo, id: listed.scenarios[0]!.id, status: 'confirmed' })) as GovernanceState;
    assert.equal(afterConfirm.scenarios[0]!.status, 'confirmed');
    await call(deps, 'pro-tester/scenario', { cwd: repo, id: listed.scenarios[1]!.id, status: 'rejected' });
    // 第三条也拍板（"不需要"）：**待确认不为 0 时场景这一条不算达标**——治理要的是"每条都定了"。
    await call(deps, 'pro-tester/scenario', { cwd: repo, id: listed.scenarios[2]!.id, status: 'rejected' });
    await assert.rejects(() => call(deps, 'pro-tester/scenario', { cwd: repo, id: 'nope', status: 'confirmed' }), /没有场景/, '不认识的 id 如实拒');

    // 6)「开始治理」：正文必须带**当时**的状况（一条确认、一条缺口、覆盖率 62%）。
    const reply = (await call(deps, 'pro-tester/govern', { cwd: repo })) as { pending: number; gaps: number };
    assert.equal(reply.gaps, 1, '已确认且没覆盖 = 缺口 1 条');
    assert.equal(injected.length, 1);
    const text = injected[0]!;
    assert.match(text, /# 测试方案治理/);
    assert.match(text, /下单到支付/, '缺口要点名');
    assert.match(text, /62% < 70%（还差 8%）/, '正文里的数字是当时的实测值');
    assert.match(text, /先只交候选/, '纪律：先与用户确认再动手');
    assert.match(text, /≥ 85%/, '目标写清（加单测 85%）');

    // 7) 补覆盖：写进 coveredBy 之后缺口归零、三条判词一起达标。
    await callTool('tester_coverage', { scenarios: [{ name: '下单到支付', status: 'confirmed', coveredBy: ['node --import tsx --test test/e2e-full-flow.test.ts'] }] });
    const done = await callTool('tester_coverage', { e2e: 0.75, total: 0.86, command: 'npx c8 npm run e2e', output: '75% / 86%' });
    assert.deepEqual(done.gaps, []);
    assert.equal(done.verdicts.scenario, '已确认 1 个场景全部有覆盖');
    assert.equal(done.verdicts.e2e, '75% ≥ 70%');
    assert.equal(done.verdicts.total, '86% ≥ 85%');
    assert.equal(done.scenario.rate, '100%');
  } finally {
    if (previousHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = previousHome;
  }
});
