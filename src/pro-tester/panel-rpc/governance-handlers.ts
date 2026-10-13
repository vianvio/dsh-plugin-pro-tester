/**
 * 「测试方案治理」的两个动作端点（放在单独文件里：`handlers.ts` 贴着 260 行预算，而这两件事
 * 与"探测那条流水线"没有关系——它们读写的是**按仓库**的治理状态）。
 */
import { scanCaseOverlaps } from '../analysis/case-overlaps.js';
import { governanceRequestText } from '../domain/governance-request.js';
import {
  scenarioStats,
} from '../domain/governance.js';
import { loadGovernance, saveGovernance } from '../persistence/governance-store.js';
import { cwdForPanel, textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';

export const governanceHandlers: Record<'pro-tester/scenario' | 'pro-tester/govern', PanelHandler> = {

  /**
 * 场景的"要不要做"：**人的判断，点一下就该生效**（不必绕模型）。
   *
 * 改完立刻落盘，并把新的一份回给面板——回执就是新状态，面板不用再拉一次（也不会出现"点了没反应"）。
   */
  'pro-tester/scenario': async (body: PanelBody, deps: HandlerDeps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const id = textOf(body, 'id');
    const status = textOf(body, 'status');
    if (!id) throw new Error('没给场景 id。');
    if (status !== 'confirmed' && status !== 'rejected') throw new Error(`场景状态只支持 confirmed / rejected（收到 ${status || '空'}）。`);
    const { state } = await loadGovernance(cwd);
    const scenario = state.scenarios.find((item) => item.id === id);
    if (!scenario) throw new Error(`这份仓库的治理里没有场景 ${id}（可能刚被清掉，刷新看看）。`);
    if (status === 'rejected') {
      // **"不需要"就是删掉**（用户拍的：没必要记录）——连同它名下的 e2e 用例一起淘汰，
      // 落盘时的清理会把那些用例文件从项目目录里删掉。
      state.scenarios = state.scenarios.filter((item) => item.id !== id);
      for (const item of state.cases) if (item.scenarioId === id) item.status = 'dropped';
      const pruned = await saveGovernance(state);
      deps.log('测试方案治理：场景标成"不需要"并删除', { repo: cwd, scenario: scenario.name, pruned: pruned.removed.length });
      return { ...state, cwdSource: source, removed: scenario.name, ...(pruned.removed.length ? { prunedCases: pruned.removed } : {}) };
    }
    scenario.status = status;
    scenario.at = Date.now();
    await saveGovernance(state);
    deps.log('测试方案治理：场景状态改了', { repo: cwd, scenario: scenario.name, status });
    return { ...state, cwdSource: source };
  },

  /**
 * 「开始治理」：与「开始修复」同一条链路——把目标说明**注入主对话并唤醒**（`notifyMainSession`）。
   *
 * 目标说明由域层生成（现状 + 目标 + 顺序 + 纪律 + 缺口逐条点名），端点只负责投递，
 * 并如实回报"投没投出去、会不会自己开始"。
   */
  'pro-tester/govern': async (body: PanelBody, deps: HandlerDeps) => {
    const { cwd } = cwdForPanel(deps, body);
    if (!deps.notifyMainSession) throw new Error('这台宿主没接上主对话通道（agents 服务），无法把治理目标投进去。');
    const { state } = await loadGovernance(cwd);
    const sessionId = textOf(body, 'sessionId');
    // 重复候选现扫一遍再写进任务书：治理要解决的核心就是"同一件事被两份测试"。
    const injected = deps.notifyMainSession(sessionId, governanceRequestText(state, scanCaseOverlaps(cwd, state.cases)));
    if (!injected.ok) throw new Error(injected.reason ?? '投递失败。');
    const stats = scenarioStats(state);
    deps.log('把治理目标投进主对话', { repo: cwd, pending: stats.pending.length, gaps: stats.gaps.length, woke: injected.woke ?? true });
    return { injected: true, pending: stats.pending.length, gaps: stats.gaps.length, woke: injected.woke ?? true };
  },
};
