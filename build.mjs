#!/usr/bin/env node
import { build, context } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';

/**
 * `npm run build` —— 一次性构建；`npm run dev` —— 监听。
 *
 * # 两半产物，两种生效方式
 *
 * * **宿主半**（`src/index.ts` → `lib/index.js`）跑在 DSH 宿主进程里，ESM 只导入一次，而且桌面端
 *   有意禁用了 loader 的缓存清理——**改了要重启 DSH**。
 * * **客户端半**（`src/client.tsx` → `lib/client.js`）由 DSH 的客户端 HMR 接收器接住，**不用重启**，
 *   但前提是有东西在它眼皮底下把 bundle 重建出来（`npm run dev` 就是干这个的）。
 *
 * 客户端产物必须是**经典脚本**：页面用 `<script src>` 加载，走不了 ESM。所以打成 CJS 包在一个
 * 自注册外壳里（`window.__ModuleLoader__.load({id, factory})`），`id` 必须与包名逐字相同。
 *
 * # 谁可以保持外部
 *
 * 只有 DSH 运行环境提供的：`@deepseek-ai/*` 与 react 三件套。
 *
 * 一个例外写在下面 `BUNDLED` 里：`@deepseek-ai/dsh-atomic-write` **不在** profile 的依赖里
 * （实测 `require.resolve` 从已安装插件的位置找不到它），留在 external 就是加载时
 * MODULE_NOT_FOUND——而"只有一个 app"的机器上没人去补装它。0.3.0-rc.1 起它在运行期导入
 * 同伴依赖 `@deepseek-ai/dsh-error`（后者无其他运行期依赖），因此一并内联进产物没有负担。
 * 判据是**运行期解析**：解析不到就必须打进产物。
 */
const watch = process.argv.includes('--watch');
const MODULE_ID = 'dsh-plugin-pro-tester';
/** 从 external 名单里"捞"回来、必须打进产物的包（0.3.0 起 atomic-write 依赖 dsh-error，一并内联）。 */
const BUNDLED = ['@deepseek-ai/dsh-atomic-write', '@deepseek-ai/dsh-error'];

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
await mkdir('lib', { recursive: true });

/** 把某个包解析成绝对路径：绝对路径不再匹配 `@deepseek-ai/*` 这条 external 通配，于是照常打包。 */
const bundleListed = {
  name: 'bundle-listed-packages',
  setup(pluginBuild) {
    const pattern = new RegExp(`^(${BUNDLED.join('|')})$`);
    pluginBuild.onResolve({ filter: pattern }, (args) => ({
      path: createRequire(args.importer || import.meta.url).resolve(args.path),
    }));
  },
};

const hostOptions = {
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['@deepseek-ai/*'],
  sourcemap: true,
  metafile: true,
  define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
  plugins: [bundleListed],
  // 打进来的依赖是 CJS，它们在 ESM 产物里用 `require`——esbuild 会生成一个会抛
  // 「Dynamic require of "events" is not supported」的壳。给它一个真的 require 即可。
  banner: { js: "import { createRequire as __proTesterCreateRequire } from 'node:module'; const require = __proTesterCreateRequire(import.meta.url);" },
};

const clientOptions = {
  entryPoints: ['src/client.tsx'],
  outfile: 'lib/client.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/*'],
  define: { 'process.env.NODE_ENV': '"production"', __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
  banner: { js: `window.__ModuleLoader__.load({id:"${MODULE_ID}",factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
  sourcemap: true,
  metafile: true,
};

if (!watch) {
  const host = await build(hostOptions);
  const client = await build(clientOptions);
  for (const [label, result] of [['lib/index.js', host], ['lib/client.js', client]]) {
    const bytes = result.metafile?.outputs?.[label]?.bytes ?? 0;
    console.log(`${label}  ${(bytes / 1024).toFixed(1)} KiB`);
  }
  console.log(`构建完成（v${pkg.version}）。宿主半改了要重启 DSH；客户端半由 HMR 接住。`);
} else {
  const report = (file) => () => console.log(`${new Date().toLocaleTimeString()}  ${file} 重建完成`);
  const watcher = (options, file) => ({
    name: `report-${file}`,
    setup(pluginBuild) {
      pluginBuild.onEnd((result) => {
        if (result.errors.length === 0) report(file)();
      });
    },
  });
  await context({ ...hostOptions, plugins: [bundleListed, watcher(hostOptions, 'lib/index.js')] }).then((ctx) => ctx.watch());
  await context({ ...clientOptions, plugins: [watcher(clientOptions, 'lib/client.js')] }).then((ctx) => ctx.watch());
  console.log('监听中：src/**（宿主半改了要重启；客户端半会被 HMR 接住）');
}
