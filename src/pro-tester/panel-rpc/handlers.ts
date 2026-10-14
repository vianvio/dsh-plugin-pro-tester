/**
 * 面板端点各自的实现。
 *
 * 每个端点只做一件事，返回**纯数据**：面板不做推导，宿主也不画界面。这样"面板说 A、报告说 B"
 * 没有发生的空间——两边读的是同一份 run。
 */
import { dismissChecks } from '../persistence/mutations.js';
import { readHandlers } from './read-handlers.js';
import type { RunStore } from '../persistence/run-store.js';
// 「新建」的回话也走**面板读侧那条契约**（只送画得出来的字段）：它带的 run 刚派完探针，
// 每条任务上挂着一份约 3 万字的提示词，而面板从不渲染它。载荷的裁剪判据只有一处（`panelRun`）。
import { panelRun } from '../domain/panel-payload.js';
import { expandSelections, cwdForPanel, probeDeps, textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';
import { recordDispatchFailure, startProbes, type AutoDispatch, type ProbeStartDeps } from '../dispatch/start.js';
import { verifyChecks } from '../dispatch/verify.js';
import { deliverReport } from '../dispatch/deliver-report.js';
import { governanceHandlers } from './governance-handlers.js';
import { settingsHandlers } from './settings-handlers.js';
import { runControlHandlers } from './run-control-handlers.js';
import { splitStrategies, startRun } from '../dispatch/start-run.js';
import { fixTargets, verifyTargets } from '../domain/checklist.js';
import { fixRequestText } from '../domain/fix-request.js';
import { describeCleanup } from '../domain/temp-files.js';
import { PANEL_ENDPOINTS, RUN_CASE_KEYS, type PanelEndpoint, type RunCaseReply } from '../domain/panel-endpoints.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { expandTargets } from '../git/targets.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { ReportDelivered } from '../domain/report-file.js';
import type { HostBuildInfo } from '../panel/types.js';
import type { RunCaseResult } from '../dispatch/run-case.js';
import type { Run } from '../domain/types.js';


export const panelHandlers: Record<PanelEndpoint, PanelHandler> = {
  ...governanceHandlers,
  ...settingsHandlers,
  ...runControlHandlers,
  // 读侧四件（state / detail / report / repos）住在 `read-handlers.ts`：这里只把名字挂上。
  ...readHandlers,
  'pro-tester/new': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    // 范围根（`buildScope` 的 cwd）也走**同一份判据**：面板带过来的工作区 → 按会话 id 反查 → 进程目录。
    // 从前这里只认 `body.cwd`，客户端读不到会话时就安静地把根记成宿主进程目录
    // （`~/.dsh/profiles/<profile>`）——用户看到的正是"按描述写入后识别出的路径不对"。
    const { cwd, source: cwdSource } = cwdForPanel(deps, body);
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
    // `cwdSource` 一并回给面板：范围根是怎么定下来的要看得见（`body`/`session`/`process` 三选一）。
    return { run: panelRun(run), autoDispatch, cwdSource };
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
   * 面板点「跑用例」：把这条发现里的用例代码**落盘真跑**，输出归档成证据（`dispatch/run-case.ts`）。
   *
   * 一条发现从此有结论：现象被抓住 / 这条路径这次是好的 / 超时 / 没跑起来 / 还没跑过——
   * 而不是一句读起来很顺的描述。回执就是 `RunCaseReply`（窄契约，键名与面板共用一份）。
   */
  'pro-tester/run-case': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, RUN_CASE_KEYS.session));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const id = textOf(body, RUN_CASE_KEYS.finding);
    const sessionId = textOf(body, RUN_CASE_KEYS.session);
    if (!id) throw new Error(`要跑哪条发现的用例？没给 ${RUN_CASE_KEYS.finding}。`);
    if (!deps.runCase) throw new Error('这台宿主没有接上「跑用例」的执行面（插件版本对不上）。');
    const result = await deps.runCase(store, run.id, id);
    if (!result.ok) {
      // 失败分支也要留一行（带 sessionId / runId / findingId）：从前只有成功那一步记日志，
      // "发现不存在 / 没有用例"在端点层零痕迹（真发现 f_3bd2e917）。
      (deps.logWarn ?? deps.log)('跑用例失败', { sessionId, runId: run.id, finding: id, reason: result.reason ?? '这条用例跑不起来。' });
      throw new Error(result.reason ?? '这条用例跑不起来。');
    }
    deps.log('跑了一条用例', { sessionId, runId: run.id, finding: id, exitCode: result.exitCode, outcome: result.outcome, reproduced: result.reproduced ?? false, ...(result.timedOut ? { timedOut: true } : {}) });
    // 只回窄契约：完整输出在证据里（`evidenceId` 指过去），跨通道带的是它的短版本。
    const reply: RunCaseReply = {
      outcome: result.outcome ?? 'not-run',
      exitCode: result.exitCode ?? -1,
      evidenceId: result.evidenceId ?? '',
      reply: result.reply ?? result.output ?? '',
      command: result.command ?? '',
      file: result.file ?? '',
    };
    return reply;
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
   * 面板点「开始修复」：**先把报告落盘**，再把要处理的条目（待检查 + 仍未修复 + **场景已变**）作为一条
   * 用户消息投进主对话，**并唤醒它**。
   *
   * 为什么必须先出报告（真反馈："还是没把诊断结论的文件路径插进对话，还是直接贴了原文"）：这条消息是
   * **索引 + 路径**（逐条一行，根因 / 复现 / 证据原文都在报告里），可它从前**不确保报告存在**——run 还没
   * 出过报告时（点「开始修复」时最常见的情形），消息里就只有索引、**没有任何路径**，"细节在文件里"
   * 于是落不了地。三条边界：判据只有 `fixTargets` 一份；**报告写不出来就如实拒绝**，绝不投一条指不到
   * 文件的工单；投递失败 / 没唤醒（`host/notify.ts` 的 `inject`）都如实回报。
   */
  'pro-tester/fix': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const items = fixTargets(run);
    if (!items.length) throw new Error('没有要处理的条目：清单为空，或全部都复核成"已修复 / 说不清"了。');
    if (!deps.notifyMainSession) throw new Error('这台宿主没接上主对话通道（agents 服务），无法把清单投进去。');
    if (!deps.reportFile) throw new Error('这台宿主没有报告落盘面（reportFile），工单指不到报告文件——先修好装配再试。');
    const sessionId = textOf(body, 'sessionId');

    // 1) 先出报告（与 `tester_report` 同一个编排）：工单里"细节在哪儿"必须是真的。
    //    阶段留给 `tester_report`（工单本身不是"出报告"）；写不出来就如实拒绝，不投没路径的工单。
    let delivered: ReportDelivered;
    try {
      delivered = await deliverReport({ store, file: deps.reportFile, cwd: cwdForPanel(deps, body).cwd, advancePhase: false, ...(deps.logWarn ? { log: deps.logWarn } : {}) });
    } catch (error) {
      throw new Error(`报告没能落盘，工单没投（它的细节全指着那个文件）：${error instanceof Error ? error.message : String(error)}`);
    }

    // 2) 投工单——用落盘**之后**的那份 run（`reportPath` 这时一定在）。
    const current = store.current() ?? run;
    const injected = deps.notifyMainSession(sessionId, fixRequestText(current));
    if (!injected.ok) throw new Error(injected.reason ?? '投递失败。');
    const obsolete = items.filter((item) => item.status === 'obsolete').length;
    deps.log('把要处理的清单投进主对话', { runId: current.id, items: items.length, obsolete, report: delivered.display, woke: injected.woke ?? true });
    return { injected: true, items: items.length, obsolete, report: delivered.display, woke: injected.woke ?? true };
  },

  'pro-tester/clear': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    // **先取现场再清**（真发现）：`clear()` 之后 run 就没了，再想记"清掉的是哪一份、里面有什么"
    // 只能靠猜。清空不可逆，日志里必须留下"清掉的是什么"。
    await store.load();
    const before = store.current();
    const counts = before
      ? { runId: before.id, title: before.title, findings: before.findings.length, tasks: before.tasks.length, evidence: before.evidence.length }
      : {};
    await store.clear();
    // **清空是"这份 run 彻底不要了"的唯一时刻**：这时才把 `.pro-tester/` 整份清掉（草稿 + 跑用例落盘的
    // 用例文件 + 空目录）并清掉这次探针的会话记录。批次收尾时**不动**用例文件（报告里的复现命令还指着
    // 它）；而 run 都没了，那条命令也就无从谈起（见 docs/design.md 的收尾清理那一节）。
    let cleaned: string | undefined;
    if (before && deps.cleanup) {
      try {
        const report = await deps.cleanup({
          runId: before.id,
          ...(before.scope.repo ? { scopeRepo: before.scope.repo } : {}),
          probeSessionIds: before.tasks.map((task) => task.childId).filter((id): id is string => Boolean(id)),
          caseFiles: true,
          // 「清空」是"这份 run 彻底不要了"的时刻：报告也一起清（批次收尾不碰它，见 domain/temp-files.ts）。
          reportFiles: true,
        });
        cleaned = describeCleanup(report);
      } catch (error) {
        // 清理失败不该让"清空"失败：run 已经没了，如实留一行就够。
        deps.logWarn?.('清空之后的收尾清理失败（run 已清掉）', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    deps.log('面板清空了 run', { sessionId: textOf(body, 'sessionId'), ...counts, ...(cleaned ? { cleanup: cleaned } : {}) });
    return { cleared: true, ...(cleaned ? { cleanup: cleaned } : {}) };
  },

};

export { PANEL_ENDPOINTS };
export type { PanelEndpoint };
