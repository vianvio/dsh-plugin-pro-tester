/**
 * 面板渲染测试的公用材料：**一份"有探针、有发现、有计划"的 run + 渲染发现页**。
 *
 * 抽出来是因为面板这一层拆成两个文件测（`panel-tabs.test.ts`：页签与卡片；`panel-finding-case.test.ts`：
 * 用例那一块）。两份各造一份 run，就会出现"这边改了发现、那边还在按旧形状断言"的假绿。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FindingsTab } from '../../src/pro-tester/panel/tabs/findings.js';
import { EMPTY_RUN } from '../../src/pro-tester/domain/run.js';
import { recordEvidence, recordFinding, settleTask, startTask } from '../../src/pro-tester/persistence/mutations.js';
import type { Run } from '../../src/pro-tester/domain/types.js';

/** 一份"有探针、有发现、有方案"的 run：两个文件的测试都用它。 */
export function runWithFindings(): Run {
  const run = EMPTY_RUN('run_tabs', '三种页签', { paths: ['src'], repo: '/work/repo', mode: 'describe', targets: [] });
  const task = startTask(run, { label: '架构探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  const evidence = recordEvidence(run, { command: 'node probe.mjs', output: 'handoffAttached=false', exitCode: 0, source: task.id });
  recordFinding(run, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'blocker',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '判断写反',
    repro: ['node probe.mjs'],
    expected: '附上交接块',
    observed: '没附',
    fix: '改成 !switched',
    test: '单测断言首轮带交接块',
    source: task.id,
    evidenceIds: [evidence.id],
  });
  // 这一条故意什么都不写：卡片上要说清"还缺改法 / 还缺能抓住它的测试 / 还缺用例"。
  recordFinding(run, { title: '怀疑这里没加锁', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到', source: 'host' });
  settleTask(run, task, { state: 'ok' });
  run.plan.unit.push({ id: 'plan_u1', title: '断言首轮带交接块', code: "test('首轮带交接块', () => { assert.ok(true); });", target: 'test/handoff.test.ts' });
  run.plan.e2e.push({ id: 'plan_e1', title: '真机切一次模型', code: "test('切换后仍能继续', async () => { ok = await realSwitch(); assert.equal(ok, true); });" });
  return run;
}

export const renderFindings = (run: Run, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(FindingsTab, { run, sessionId: 's_1', busy: false, error: '', act: async () => undefined, openFinding: '', onToggle: () => undefined, ...extra } as never),
  );

/** 空状态的面板：`call` 与已知状态一起给（静态渲染不跑 effect，不喂它就只会显示"读取中…"）。 */
export const emptyPanelState = { run: null, parallelism: { available: false, providers: [], reason: '宿主没有 subagents 服务' } };
export const emptyCall = async () => emptyPanelState;
