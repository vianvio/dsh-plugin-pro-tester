/**
 * 宿主半的构建期元数据与日志：**用来回答"我装的到底是哪一版、它有没有真的上线"**。
 *
 * 除内存环形缓冲外，启动时通过 `attachHostDiagnostics` 挂载持久 JSONL 文件 sink
 * （`persistence/log-sink.ts` → `<goodTesterHome()>/logs/host-YYYY-MM-DD.jsonl`）
 * 并将 `warn` / `error` 转发到 `ctx.logger`，保证进程重启后现场可复原。
 */
import { fileURLToPath } from 'node:url';
import { bundleMtime, describeHostBuild } from '../../utils/host-build.js';
import { sharedLog, type DiagEntry } from '../../utils/diag.js';
import { createHostLogSink } from '../persistence/log-sink.js';

/** 构建期由 `build.mjs` 从 package.json 注入；源码直跑（测试）时不存在。 */
declare const __PLUGIN_VERSION__: string;
export const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';

/** 每次加载都带一个时间戳：日志里能分清"这是哪一次构建的产物"。 */
export const BUILD_MARKER = `pro-tester-host ${new Date().toISOString()}`;

export const diag = sharedLog('pro-tester-host');

const BUNDLE_PATH = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return '';
  }
})();

export const hostBuild = () =>
  describeHostBuild({ marker: BUILD_MARKER, bundlePath: BUNDLE_PATH, loadedAt: Date.now(), loadedMtime: bundleMtime(BUNDLE_PATH) });

interface HostLoggerContext {
  logger?: { warn?: (message: string) => void; error?: (message: string) => void };
  effect?: (callback: () => () => void | Promise<void>, label?: string) => unknown;
}

/** 绑定持久 JSONL 落盘与 `ctx.logger` 告警转发，并在插件卸载时经 `ctx.effect` 注销。 */
export function attachHostDiagnostics(ctx?: HostLoggerContext, beforeDetach?: () => void | Promise<void>): () => void {
  const fileSink = createHostLogSink({ buildMarker: BUILD_MARKER, version: PLUGIN_VERSION });
  const logger = ctx?.logger;
  const unsubscribe = diag.addSink((entry: DiagEntry) => {
    fileSink(entry);
    if (entry.level === 'error') {
      logger?.error?.(`[pro-tester] ${entry.scope}: ${entry.message}${entry.data ? ` ${JSON.stringify(entry.data)}` : ''}`);
    } else if (entry.level === 'warn') {
      logger?.warn?.(`[pro-tester] ${entry.scope}: ${entry.message}${entry.data ? ` ${JSON.stringify(entry.data)}` : ''}`);
    }
  });
  // Cordis 会并发清理独立 effect。注销失败也要先落盘，随后再断开本实例的日志出口。
  ctx?.effect?.(() => () => {
    const pending = beforeDetach?.();
    if (pending) return pending.finally(unsubscribe);
    unsubscribe();
  }, 'pro-tester: detach host log sink');
  return unsubscribe;
}
