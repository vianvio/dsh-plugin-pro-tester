/**
 * 面板端点各自的实现。
 *
 * 每个端点只做一件事，返回**纯数据**：面板不做推导，宿主也不画界面。这样"面板说 A、报告说 B"
 * 没有发生的空间——两边读的是同一份 run。
 */
import { dismissChecks } from '../persistence/mutations.js';
import { snapshot, type RunStore } from '../persistence/run-store.js';
import { recordDispatchFailure, startProbes, type AutoDispatch, type ProbeStartDeps } from '../dispatch/start.js';
import { verifyChecks } from '../dispatch/verify.js';
import { expandSelections, mainStatus, probeDeps, textOf, type PanelBody } from './panel-deps.js';
import { handleDiagnostics } from './diagnostics.js';
import { splitStrategies, startRun } from '../dispatch/start-run.js';
import { fixRequestText, verifyTargets } from '../domain/checklist.js';
import { PANEL_ENDPOINTS, type PanelEndpoint } from '../domain/panel-endpoints.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { renderReport } from '../reporting/markdown.js';
import { renderStatus } from '../reporting/status.js';
import { detailOf } from '../reporting/detail.js';
import { parallelism } from '../dispatch/provider.js';
import { scanRepos } from '../git/scan.js';
import { expandTargets } from '../git/targets.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { HostBuildInfo } from '../panel/types.js';
import type { RunPlanResult } from '../dispatch/run-plan.js';
import type { Run } from '../domain/types.js';

export interface HandlerDeps {
  /**
   * **这个会话**的那份 run（按会话隔离）。面板每次调用都带当前会话 id，宿主据此取 store——
   * 会话之间互不干扰（真事故：全局一个文件时，A 会话的诊断结论会出现在 B 会话的面板上）。
   */
  storeFor: (sessionId?: string) => RunStore;
  subagents: SubagentSeam | undefined;
  /** 面板的"新建 run"要落盘，也要在日志里留一行。 */
  log: (message: string, data?: Record<string, unknown>) => void;
  /**
   * 「开始修复」的投递口（宿主装配时注入；没有 agents 服务时为 undefined，面板会如实报错）。
   * `woke`: 投进去之后主对话会不会**立刻开始**（见 `host/notify.ts`：`inject` 不唤醒，`followup` 会）。
   */
  notifyMainSession?: (sessionId: string | undefined, text: string) => { ok: boolean; woke?: boolean; reason?: string };
  /**
   * 「派探针」的父代理（宿主装配时注入：会话 id → 活的 Agent）。
   *
   * **必须拿到真的 Agent**：子代理要挂到它的 ctx 上，驱动还会读它的 `options` 与 `session`。
   * 传 `undefined` 会让驱动抛 `Cannot read properties of undefined (reading 'options')`——面板上只能看到
   * 这句天书，这就是"探针全挂了"的那次故障。所以这里宁可如实拒绝，也不把 undefined 递下去。
   */
  resolveParent?: (sessionId?: string) => unknown | undefined;
  /** 宿主半的构建信息：面板拿它在界面上说清"宿主是不是旧代码"（客户端有 HMR、宿主半没有）。 */
  hostBuild?: () => HostBuildInfo;
  /**
   * 「运行这条方案」的执行面（宿主装配时注入，见 `dispatch/run-plan.ts`）：落盘 → 真跑 → 按证据归档。
   * 没注入就如实拒绝——面板不自己伪造一个"跑过了"。
   */
  runPlan?: (store: RunStore, runId: string, itemId: string) => Promise<RunPlanResult>;
  /**
   * 诊断报告的**读侧**（宿主装配时注入，见 `utils/diag.ts`）：客户端日志上送（adopt）+ 合并报告导出。
   * 没注入就如实拒绝——面板不自己伪造一份"诊断"。
   */
  diagnostics?: {
    report: (consumerId?: string | null) => string;
    adopt: (entries: unknown[], source?: string) => void;
    consumerId: () => string;
  };
}

export const panelHandlers: Record<PanelEndpoint, (body: PanelBody, deps: HandlerDeps) => Promise<unknown>> = {
  'pro-tester/state': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load(Boolean(body.reload));
    return { run: snapshot(store.current()), parallelism: parallelism(deps.subagents), host: deps.hostBuild?.() ?? null, main: mainStatus(deps, body) };
  },

  'pro-tester/detail': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) return null;
    return detailOf(run, typeof body.id === 'string' ? body.id : '');
  },

  'pro-tester/report': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    return { report: run ? renderReport(run) : '', status: run ? renderStatus(run) : renderStatus(null) };
  },

  'pro-tester/repos': async (body: PanelBody) => {
    // 面板第二种入口要用它：把工作区里的仓库、未提交改动、分支、提交列出来让人勾。
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
    return scanRepos({ cwd });
  },

  'pro-tester/new': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
    const targets = await expandSelections(body, cwd);
    // 方向合法性**只有一份判据**（`splitStrategies`）：未知方向一律拒，不静默丢——
    // 静默丢会让"这次没收窄"变成一句看不出来的谎（真发现的原文：一边拒、一边静默丢）。
    const requested = Array.isArray(body.strategies) ? body.strategies.filter((id): id is string => typeof id === 'string') : [];
    const { strategies, unknown } = splitStrategies(requested, STRATEGY_IDS);
    if (unknown.length) throw new Error(`没有登记这些分析方向：${unknown.join('、')}。这台宿主上的方向：${STRATEGY_IDS.join('、')}。`);
    // 范围 / 标题 / 开跑事件：与工具那条入口共用同一个用例（`dispatch/start-run.ts`）。
    const { run } = await startRun(
      { store, log: (message, data) => deps.log(message, data) },
      {
        cwd,
        targets,
        paths: Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === 'string') : [],
        ...(typeof body.repo === 'string' && body.repo ? { repo: body.repo } : {}),
        ...(typeof body.title === 'string' && body.title.trim() ? { title: body.title.trim() } : {}),
        ...(typeof body.description === 'string' && body.description.trim() ? { description: body.description.trim() } : {}),
        ...(strategies.length ? { strategies } : {}),
      },
    );
    // 新建 = 开始跑：立刻把这次选的方向放出去（不再要求用户再点一次按钮）。
    // 派不出去**不抛**：run 已经建好了，这次测试得留下来——原因记进 run 的时间线，面板也会显示。
    const probes = probeDeps(deps, body);
    let autoDispatch: AutoDispatch;
    try {
      const result = await startProbes(probes, run, strategies.length ? { strategies } : {});
      autoDispatch = result.unavailable
        ? { started: false, reason: result.unavailable }
        : { started: true, provider: result.provider, concurrency: result.concurrency, tasks: result.started.length };
      if (result.unavailable) await recordDispatchFailure(probes, run.id, result.unavailable);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await recordDispatchFailure(probes, run.id, reason);
      autoDispatch = { started: false, reason };
    }
    return { run: snapshot(run), autoDispatch };
  },

  /**
   * 面板点「重跑」：重跑选中的方向（默认是**没跑成**的那些），或补派还没派过的方向。
   *
   * 它不再是"启动开关"——新建已经会自动开跑（见 `startProbes`）。留着它是为了**失败可恢复**：
   * 探针挂了、宿主当时不能并行、方向被收窄过，都可以在这里补一笔，而不用重新建一次测试。
   *
   * 与 `tester_dispatch` 走同一条 `dispatch()`——面板只是另一个入口，行为与工具一致。
   * 拿不到父代理或没有子代理服务时**如实报错**，而不是让按钮看起来点成功了。
   */
  'pro-tester/dispatch': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run：先在面板里新建一次测试（或让模型用 tester_run 开一个）。');
    const requested = Array.isArray(body.strategies) ? body.strategies.filter((id): id is string => typeof id === 'string') : [];
    // **与新建、与工具走同一份判据**（`splitStrategies`）：未知方向一律拒，不静默丢。
    // 从前这里把 requested 原样交给 startProbes，未知 id 只落成一条 note、回执还写 `dispatched: true`
    // ——"什么都没做成"被报成成功（真发现 f_5befb13d）。
    const { strategies, unknown } = splitStrategies(requested, STRATEGY_IDS);
    if (unknown.length) throw new Error(`没有登记这些分析方向：${unknown.join('、')}。这台宿主上的方向：${STRATEGY_IDS.join('、')}。`);
    const result = await startProbes(probeDeps(deps, body), run, strategies.length ? { strategies } : {});
    if (result.unavailable) throw new Error(result.unavailable);
    deps.log('面板重跑方向', { runId: run.id, strategies: strategies.length ? strategies : '(全部)' });
    return { dispatched: true, provider: result.provider, concurrency: result.concurrency, started: result.started };
  },

  /**
   * 面板点「运行」：把这条方案的用例代码**落盘真跑**，输出归档成证据（`dispatch/run-plan.ts`）。
   *
   * 一条方案从此有结论：通过 / 失败（exit≠0）/ 还没跑过——而不是一页读起来很顺的描述。
   */
  'pro-tester/run-plan': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const id = textOf(body, 'id');
    const sessionId = textOf(body, 'sessionId');
    if (!id) throw new Error('要跑哪一条方案？没给 id。');
    if (!deps.runPlan) throw new Error('这台宿主没有接上「跑方案」的执行面（插件版本对不上）。');
    const result = await deps.runPlan(store, run.id, id);
    if (!result.ok) {
      // 失败分支也要留一行（带 sessionId / runId / itemId）：从前只有成功那一步记日志，
      // "方案不存在 / 不可运行"在端点层零痕迹（真发现 f_3bd2e917）。
      deps.log('跑方案失败', { sessionId, runId: run.id, planItem: id, reason: result.reason ?? '这条方案跑不起来。' });
      throw new Error(result.reason ?? '这条方案跑不起来。');
    }
    deps.log('跑了一条方案', { sessionId, runId: run.id, planItem: id, exitCode: result.exitCode, ...(result.timedOut ? { timedOut: true } : {}) });
    return result;
  },

  /** 从待检查清单里删除（`undo` 则恢复）：只动清单，不删发现与证据。 */
  'pro-tester/dismiss': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
    if (!ids.length) throw new Error('没有要操作的待检查项。');
    const undo = body.undo === true;
    dismissChecks(run, ids, !undo);
    await store.persist();
    deps.log(undo ? '面板恢复了待检查项' : '面板删除了待检查项', { count: ids.length });
    return { dismissed: run.checklist?.dismissed?.length ?? 0 };
  },

  /**
   * 面板点「校验完成情况」：把待检查项**复核到底**——分批派、批完自动接下一批（`dispatch/verify.ts`）；
   * 已经有一轮在跑时不重复派（如实回 `alreadyRunning`）。复核只回答"这条还在不在"（`dispatch/check.ts`）。
   */
  'pro-tester/verify': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
    const outcome = await verifyChecks(probeDeps(deps, body), run.id, ids.length ? { ids } : {});
    if (outcome.unavailable) throw new Error(outcome.unavailable);
    if (!outcome.batches && !outcome.alreadyRunning && !outcome.remaining) throw new Error('没有要复核的条目：待检查与仍未修复都是空的（清单空了，或全部复核成已修复了）。');
    deps.log('面板发起复核', { runId: run.id, dispatched: outcome.dispatched, remaining: outcome.remaining });
    return {
      dispatched: outcome.dispatched,
      remaining: outcome.remaining,
      alreadyRunning: outcome.alreadyRunning ?? false,
      ...(outcome.unknown?.length ? { unknownChecks: outcome.unknown } : {}),
    };
  },

  /**
   * 面板点「开始修复」：把待检查（含仍未修复）的条目作为一条用户消息投进主对话，**并唤醒它**。
   *
   * 投不出去（没有 agents 服务 / 会话不在内存里）就**如实报错**；投得出去但没能唤醒（宿主只支持
   * `inject`）也如实回报 `woke: false`，面板会说清"它不会自己开始"（见 `host/notify.ts`）。
   */
  'pro-tester/fix': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const items = verifyTargets(run);
    if (!items.length) throw new Error('没有待修复的条目：清单为空，或全部都复核成"已修复"了。');
    if (!deps.notifyMainSession) throw new Error('这台宿主没接上主对话通道（agents 服务），无法把清单投进去。');
    const sessionId = textOf(body, 'sessionId');
    const injected = deps.notifyMainSession(sessionId, fixRequestText(run));
    if (!injected.ok) throw new Error(injected.reason ?? '投递失败。');
    deps.log('把待检查清单投进主对话', { runId: run.id, items: items.length, woke: injected.woke ?? true });
    return { injected: true, items: items.length, woke: injected.woke ?? true };
  },

  'pro-tester/clear': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.clear();
    deps.log('面板清空了 run');
    return { cleared: true };
  },

  /**
   * 「诊断」：合成宿主 + 客户端两半的日志报告（读侧实现拆在 `diagnostics.ts`，见那里的注释）。
   */
  'pro-tester/diagnostics': handleDiagnostics,
};

export { PANEL_ENDPOINTS };
export type { PanelEndpoint };
