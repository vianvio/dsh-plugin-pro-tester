/**
 * **状态栏芯片**的读端点：修复进行到哪了（结构化）。
 *
 * 只有读、没有写：用户口径是"**只需要知道开始修复了**，不需要理解在不在监督"——所以状态栏上没有
 * 任何"停止监督"之类的按钮（曾经有一个，删了）。想让它停下，就像平时一样在会话里说话、或按停止。
 *
 * 为什么单独两条而不复用 `pro-tester/state`：状态栏是**常驻**的（每几秒问一次），而 `pro-tester/state`
 * 会连整份 run 一起回（几十 KB）。这里只回一个几百字节的结构化摘要（`domain/fix-loop.ts` 的
 * `fixWatchSummary`），判据与面板那一行**同一份**。
 */
import { fixWatchSummary } from '../domain/fix-watch.js';
import { textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';

export const watchHandlers: Record<'pro-tester/watch', PanelHandler> = {
  /** 修复进行到哪了：状态、还剩几条、都是哪几条、停下来没有（没有修复时回 `null`，芯片就不显示）。 */
  'pro-tester/watch': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    return run ? (fixWatchSummary(run) ?? null) : null;
  },
};