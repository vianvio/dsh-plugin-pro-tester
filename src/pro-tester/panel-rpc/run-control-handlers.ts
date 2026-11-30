/**
 * 「停止」端点：**探测与校验共用**的急停（拆出来是因为 `handlers.ts` 已经很满，
 * 而这件事与"跑一次测试"的主流程是两回事）。
 */
import { cancelVerifyJob } from '../dispatch/verify-jobs.js';
import { isTaskActive } from '../domain/run.js';
import { pushEvent, settleTask } from '../persistence/mutations.js';
import { textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';

export const runControlHandlers: Record<'pro-tester/stop', PanelHandler> = {

  /**
   * 「停止」：**探测与校验共用**的急停——取消复核轮次 + 取消共享信号 + 把所有子代理显式关掉 + 在跑/排队的任务落成 `aborted`。
   */
  'pro-tester/stop': async (body: PanelBody, deps: HandlerDeps) => {
    const sessionId = textOf(body, 'sessionId');
    const store = deps.storeFor(sessionId);
    await store.load();
    const run = store.current();
    // 先取消该 run 的复核槽位，避免在停子代理期间旧 continuation 醒来继续派发下一批。
    if (run) cancelVerifyJob(run.id);
    // 先停子代理再落状态：反过来会出现"状态已中止、子代理还在跑"的窗口。
    const stopped = deps.stopSession
      ? await deps.stopSession(sessionId)
      : { children: 0, errors: ['这台宿主没接上停止开关（没注入 stopSession）'] };
    const active = run ? run.tasks.filter((task) => isTaskActive(task)) : [];
    if (run && active.length) {
      await store.mutate((current) => {
        for (const task of current.tasks) {
          if (!isTaskActive(task)) continue;
          settleTask(current, task, { state: 'aborted', error: `用户点了停止：所有子代理已关闭（${stopped.children} 个）` });
        }
        pushEvent(current, 'note', `停止：${active.length} 个在跑/排队的任务已中止，关闭 ${stopped.children} 个子代理`, { children: stopped.children, tasks: active.length });
      });
    }
    deps.log('面板点了停止', { sessionId, tasks: active.length, children: stopped.children, errors: stopped.errors.length });
    return { stopped: active.length, children: stopped.children, errors: stopped.errors };
  },
};
