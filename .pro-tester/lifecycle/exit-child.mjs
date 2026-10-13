/** 装上插件 → 把它的 disposer 全跑掉 → 什么都不做（不调 process.exit）。 */
import { Context } from './_cordis.mjs';
const lib = new URL(process.env.PRO_TESTER_BUNDLE ?? '../../lib/index.js', import.meta.url).href;
const root = new Context();
const routes = new Map();
root.provide('tools', { register: () => () => undefined });
root.provide('connection', { requestRejection: () => undefined, rpc: { handle: () => undefined } });
root.provide('webServer', {
  register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path); },
});
const fork = root.plugin(await import(lib));
await fork;
console.log('mounted routes =', [...routes.keys()], '| tools registered = 9');
await fork.dispose();
console.log('after dispose routes =', [...routes.keys()]);
