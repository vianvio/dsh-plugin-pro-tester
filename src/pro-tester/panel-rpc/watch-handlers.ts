/**
 * **状态栏芯片**的两条端点：读结构化监督状态、手动停掉监督。
 *
 * 为什么单独两条而不复用 `pro-tester/state`：状态栏是**常驻**的（每几秒问一次），而 `pro-tester/state`
 * 会连整份 run 一起回（几十 KB）。这里只回一个几百字节的结构化摘要（`domain/fix-loop.ts` 的
 * `fixWatchSummary`），判据与面板那一行**同一份**。
 */
import { stopFixWatch } from '../domain/fix-loop.js';
import { fixWatchSummary } from '../domain/fix-watch.js';
import { pushEvent } from '../persistence/mutations.js';
import { textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';

export const watchHandlers: Record<'pro-tester/watch' | 'pro-tester/watch-stop', PanelHandler> = {
  /** 现在盯着没有、还剩几条、停下来的原因是什么（没有监督时回 `null`，芯片据此不显示）。 */
  'pro-tester/watch': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    return run ? (fixWatchSummary(run) ?? null) : null;
  },

  /** 手动停掉监督（状态栏上点「停止监督」）：与你发消息/按停止是同一种结果，原因记 `manual`。 */
  'pro-tester/watch-stop': async (body: PanelBody, deps: HandlerDeps) => {
    const sessionId = textOf(body, 'sessionId');
    const store = deps.storeFor(sessionId);
    await store.load();
    const run = store.current();
    if (!run) throw new Error('还没有 run：没有可停的监督。');
    if (run.fixLoop?.state !== 'watching') throw new Error('现在没有正在进行的修复监督（它已经收尾或停掉了）。');
    await store.mutate((current) => {
      current.fixLoop = stopFixWatch(current.fixLoop, { reason: 'manual', note: '你在状态栏上手动停掉了监督' });
      pushEvent(current, 'note', '修复监督关闭：你在状态栏上手动停掉了它', { reason: 'manual' });
    });
    deps.log('手动停掉修复监督', { sessionId });
    return fixWatchSummary(store.current()!) ?? null;
  },
};
