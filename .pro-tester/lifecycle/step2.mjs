import { buildApp, post } from './harness.mjs';

const app = await buildApp();
const port = app.webServer.port;
const ep = 'pro-tester/state';
console.log('1) 装好后打真端点:', JSON.stringify(await post(port, ep)));
const firstHandler = app.webServer.prefixes.get('/pro-tester').handler;

await app.fork.dispose();
console.log('2) 卸载后路由表:', JSON.stringify([...app.webServer.prefixes.keys()]));
console.log('3) 卸载后打同一个真端点（旧闭包还在应答？）:', JSON.stringify(await post(port, ep)));

// 模拟热重载/重新启用：同一进程里再装一次
const reloaded = await import(new URL('../../lib/index.js', import.meta.url).href + `?reload=${Date.now()}`);
const fork2 = app.root.plugin(reloaded);
await fork2;
const secondHandler = app.webServer.prefixes.get('/pro-tester')?.handler;
console.log('4) 重新装上后 handler 换了没有 =', firstHandler !== secondHandler);
console.log('5) 重新装上后打同一个真端点:', JSON.stringify(await post(port, ep)));
await fork2.dispose();
console.log('6) 第二次卸载后路由表:', JSON.stringify([...app.webServer.prefixes.keys()]));
process.exit(0);
