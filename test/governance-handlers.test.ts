/**
 * 治理的两条动作端点与工具的**边界**：投不出去、拒收、以及"只改状态不清空其它字段"。
 *
 * 这条补的是覆盖率报表里最大的两块空白（`panel-rpc/governance-handlers.ts` 与 `tools/coverage.ts`
 * 的未覆盖分支）——它们恰好也是**最会悄悄出错**的地方：投递失败却回"已投"，或"只把状态改成
 * confirmed"顺手把 steps 清空。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panelHandlers } from '../src/pro-tester/panel-rpc/handlers.js';
import { loadGovernance, saveGovernance } from '../src/pro-tester/persistence/governance-store.js';
import { normalizeGovernance } from '../src/pro-tester/domain/governance.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { fakeParent } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import type { GovernanceState } from '../src/pro-tester/domain/governance.js';

/** 造一份种子治理状态（走真落盘，端点读的就是它）。 */
async function seeded(): Promise<{ repo: string; state: GovernanceState; deps: Record<string, unknown> }> {
  const repo = mkdtempSync(join(tmpdir(), 'gov-handlers-'));
  const state = normalizeGovernance(
    {
      scenarios: [{ id: 'sc_1', name: '下单到支付', steps: ['下单', '支付'], expected: '订单 paid', status: 'proposed', at: 1 }],
      cases: [{ id: 'case_1', kind: 'e2e', purpose: '走通下单', code: '', target: 'test/e2e-full-flow.test.ts', scenarioId: 'sc_1', status: 'new', at: 1 }],
    },
    repo,
  );
  await saveGovernance(state);
  return { repo, state, deps: {} };
}

const call = async (endpoint: 'pro-tester/scenario' | 'pro-tester/govern', body: Record<string, unknown>, repo: string, extra: Record<string, unknown> = {}) =>
  panelHandlers[endpoint]!({ sessionId: 's', cwd: repo, ...body } as never, {
    storeFor: () => new RunStore(scratchPath(`gov-handlers-${Math.random().toString(36).slice(2)}.json`)),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
    ...extra,
  } as never);

test('场景端点：非法状态与不认识的 id 都如实拒（不静默改数据）', async () => {
  const { repo } = await seeded();
  await assert.rejects(() => call('pro-tester/scenario', { id: 'sc_1', status: 'maybe' }, repo), /只支持 confirmed \/ rejected/);
  await assert.rejects(() => call('pro-tester/scenario', { status: 'confirmed' }, repo), /没给场景 id/);
  await assert.rejects(() => call('pro-tester/scenario', { id: 'nope', status: 'confirmed' }, repo), /没有场景 nope/);
});

test('场景标「不需要」= 删掉它，并淘汰它名下的用例（用户口径：没必要记录）', async () => {
  const { repo } = await seeded();
  const reply = (await call('pro-tester/scenario', { id: 'sc_1', status: 'rejected' }, repo)) as { removed?: string; scenarios: unknown[] };
  assert.equal(reply.removed, '下单到支付', '回执要说清删了哪条');
  assert.deepEqual(reply.scenarios, [], '场景没了');
  const { state } = await loadGovernance(repo);
  assert.deepEqual(state.scenarios, []);
  assert.equal(state.cases[0]!.status, 'dropped', '它名下的用例一起淘汰');
});

test('治理任务书投不出去时：没有通道 / 通道拒绝，都要如实报错', async () => {
  const { repo } = await seeded();
  await assert.rejects(
    () => call('pro-tester/govern', {}, repo),
    /没接上主对话通道/,
    '没有 notifyMainSession 就不许假装投了',
  );
  await assert.rejects(
    () => call('pro-tester/govern', {}, repo, { notifyMainSession: () => ({ ok: false, reason: '会话不在内存里' }) }),
    /会话不在内存里/,
    '宿主给的理由要原样透出来',
  );
  const ok = (await call('pro-tester/govern', {}, repo, { notifyMainSession: () => ({ ok: true, woke: false }) })) as { woke: boolean; pending: number };
  assert.equal(ok.woke, false, '没能唤醒也要如实回（面板会说清"它不会自己开始"）');
  assert.equal(ok.pending, 1, '回执带上当时待确认的场景数');
});

test('tester_coverage：只把状态改成 confirmed，不许把 steps / expected 清空', async () => {
  const store = new RunStore(scratchPath(`gov-merge-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, log: () => undefined }).map((tool) => [tool.name, tool]),
  );
  const repo = mkdtempSync(join(tmpdir(), 'gov-merge-repo-'));
  const exec = { agent: { ...fakeParent(), session: { id: 's', header: { cwd: repo } } }, signal: new AbortController().signal } as never;
  await tools.get('tester_coverage')!.execute({ scenarios: [{ name: '退款到账', steps: ['申请', '到账'], expected: '钱到账', status: 'proposed' }] }, exec);
  const { state } = await loadGovernance(repo);
  const id = state.scenarios[0]!.id;
  await tools.get('tester_coverage')!.execute({ scenarios: [{ id, status: 'confirmed' }] }, exec);
  const after = (await loadGovernance(repo)).state.scenarios[0]!;
  assert.equal(after.status, 'confirmed');
  assert.deepEqual(after.steps, ['申请', '到账'], '只改状态：步骤不许被清空');
  assert.equal(after.expected, '钱到账', '验收点也不许被清空');
});
