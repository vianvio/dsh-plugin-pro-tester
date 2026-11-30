/**
 * 「测试基线」的场景确认端点（`pro-tester/scenario`）。
 *
 * 治理执行已统一并入「新建测试」（`pro-tester/new` 带 `mode: 'governance'`），不再另开一套
 * "往对话塞纯文本任务书"的 `pro-tester/govern` 旁路通道；这里只保留人的拍板（确认/不需要）。
 */
import { scanManagedSuite } from '../analysis/suite-scan.js';
import { mutateGovernance, saveGovernance } from '../persistence/governance-store.js';
import { cwdForPanel, textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';

export const governanceHandlers: Record<'pro-tester/scenario', PanelHandler> = {
  /**
   * 场景的"要不要做"：**人的判断，点一下就该生效**（不必绕模型）。
   * 通过 `mutateGovernance` 串行读写并原子落盘；标为不需要时同步扫描磁盘 `@scenario` 一并淘汰受管文件。
   */
  'pro-tester/scenario': async (body: PanelBody, deps: HandlerDeps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const id = textOf(body, 'id');
    const status = textOf(body, 'status');
    if (!id) throw new Error('没给场景 id。');
    if (status !== 'confirmed' && status !== 'rejected') throw new Error(`场景状态只支持 confirmed / rejected（收到 ${status || '空'}）。`);
    return await mutateGovernance(cwd, async ({ state, bad, error }) => {
      if (bad) deps.logWarn?.('治理基线 governance.json 解析失败，已按空状态处理', { repo: cwd, error });
      const scenario = state.scenarios.find((item) => item.id === id);
      if (!scenario) throw new Error(`这份仓库的治理里没有场景 ${id}（可能刚被清掉，刷新看看）。`);
      if (status === 'rejected') {
        state.scenarios = state.scenarios.filter((item) => item.id !== id);
        for (const item of state.cases) if (item.scenarioId === id) item.status = 'dropped';
        const now = Date.now();
        let seq = 0;
        for (const disk of scanManagedSuite(cwd).cases) {
          if (disk.scenarioId !== id) continue;
          const already = state.cases.find((item) => item.target === disk.path);
          if (already) already.status = 'dropped';
          else {
            seq += 1;
            state.cases.push({
              id: `c_drop_${now.toString(36)}_${seq}`,
              kind: disk.kind,
              purpose: disk.purpose,
              code: '',
              target: disk.path,
              scenarioId: id,
              status: 'dropped',
              at: now,
            });
          }
        }
        const pruned = await saveGovernance(state);
        if (pruned.errors.length) deps.logWarn?.('拒绝场景清理受管用例失败', { repo: cwd, scenario: id, errors: pruned.errors });
        const suite = scanManagedSuite(cwd);
        deps.log('测试方案治理：场景标成"不需要"并删除', { repo: cwd, scenario: scenario.name, pruned: pruned.removed.length });
        return {
          ...state,
          suite,
          overlaps: suite.overlaps,
          cwdSource: source,
          removed: scenario.name,
          ...(pruned.removed.length ? { prunedCases: pruned.removed } : {}),
        };
      }
      scenario.status = status;
      scenario.at = Date.now();
      await saveGovernance(state);
      const suite = scanManagedSuite(cwd);
      deps.log('测试方案治理：场景状态改了', { repo: cwd, scenario: scenario.name, status });
      return { ...state, suite, overlaps: suite.overlaps, cwdSource: source };
    });
  },
};
