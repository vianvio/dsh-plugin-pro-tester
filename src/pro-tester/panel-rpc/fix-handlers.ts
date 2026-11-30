/**
 * 「开始修复」与「清空」两条端点（从 `handlers.ts` 拆出来的：那边已经很满，而这两条是
 * "对整份 run 做一件事"的动作，与逐条读写的那些端点不是一类）。
 *
 * ## 修复监督的武装点就在这里
 *
 * 用户口径：**只有点了「开始修复」的那个会话**会被拦（每条问题都要有归宿）；中途中断、或在同一个
 * 会话里继续发消息，监督立刻关闭。所以武装放在**投递成功之后**——投都没投出去就武装，只会去催一件
 * 没人开始做的事。`messageId` 一并记下：「开始修复」那条消息故意是 `source.kind: 'user'`，
 * 不记住它，点完的第一条"用户消息"就会把监督关掉（见 `domain/fix-loop.ts` 的 `ignoreMessageId`）。
 */
import { startFixWatch } from '../domain/fix-loop.js';
import { sessionIdForRun } from '../domain/run-session.js';
import { fixRequestText } from '../domain/fix-request.js';
import { fixTargets } from '../domain/checklist.js';
import { pushEvent } from '../persistence/mutations.js';
import { deliverReport } from '../dispatch/deliver-report.js';
import { describeCleanup } from '../domain/temp-files.js';
import { cwdForPanel, textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';
import type { ReportDelivered } from '../domain/report-file.js';

export const fixHandlers: Record<'pro-tester/fix' | 'pro-tester/clear', PanelHandler> = {
  'pro-tester/fix': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run。');
    const items = fixTargets(run);
    if (!items.length) throw new Error('没有要处理的条目：清单为空，或全部都复核成"已修复 / 说不清"了。');
    if (!deps.notifyMainSession) throw new Error('这台宿主没接上主对话通道（agents 服务），无法把清单投进去。');
    if (!deps.reportFile) throw new Error('这台宿主没有报告落盘面（reportFile），工单指不到报告文件——先修好装配再试。');
    const sessionId = sessionIdForRun(run, textOf(body, 'sessionId'));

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
    // **武装修复监督**（用户口径：只有点了「开始修复」才拦；中断/继续发消息立刻解除；只针对这个会话）。
    // 放在投递成功之后：投都没投出去就武装，只会去催一件没人开始做的事。
    await store.mutate((latest) => {
      latest.fixLoop = startFixWatch({ at: Date.now(), ...(injected.messageId ? { ignoreMessageId: injected.messageId } : {}) });
      pushEvent(latest, 'note', `修复监督已开启（${items.length} 条要处理）：这一轮每条都要有归宿，写回用 tester_resolve；你在这个会话里再发消息或中断，监督立刻关闭。`);
    });
    const obsolete = items.filter((item) => item.status === 'obsolete').length;
    deps.log('把要处理的清单投进主对话', { runId: current.id, items: items.length, obsolete, report: delivered.display, woke: injected.woke ?? true });
    return { injected: true, items: items.length, obsolete, report: delivered.display, woke: injected.woke ?? true };
  },


  'pro-tester/clear': async (body: PanelBody, deps: HandlerDeps) => {
    // 清空顺手解除监督（run 本身马上就没了，这里只是别留下"看着还开着"的状态）。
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
