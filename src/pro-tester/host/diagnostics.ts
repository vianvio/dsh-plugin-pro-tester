/**
 * 宿主半的构建期元数据与日志：**用来回答"我装的到底是哪一版、它有没有真的上线"**。
 *
 * 三条信息缺一不可：
 *
 * * `BUILD_MARKER` —— 构建时刻。桌面端会禁止 loader 缓存清理，改了源码不重启进程就还是老代码；
 *   有一条"这次构建是什么时候"的日志，才不会对着旧行为排查新代码。
 * * `PLUGIN_VERSION` —— 构建期从 package.json 注入（见 `build.mjs`）；源码直跑（测试）时不存在。
 * * `hostBuild()` —— 产物路径与 mtime，"装了但没生效"时先看这一行。
 */
import { fileURLToPath } from 'node:url';
import { bundleMtime, describeHostBuild } from '../../../vendor/plugin-shared/host-build.js';
import { sharedLog } from '../../../vendor/plugin-shared/diag.js';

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
