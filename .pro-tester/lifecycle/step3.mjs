import { buildApp, post } from './harness.mjs';

const names = async (skills) => {
  const out = await skills.list({ cwd: process.cwd() });
  const arr = Array.isArray(out) ? out : (out.candidates ?? []);
  return arr.map((s) => s.name).filter((n) => /pro-tester/.test(String(n)));
};
const ch = 'pro-tester';
const app = await buildApp();
const port = app.webServer.port;
const call = async (method, payload = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${ch}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'p1', method, payload }),
  });
  return { status: res.status, body: await res.json() };
};
console.log('0) 装上后 skill:', JSON.stringify(await names(app.skills)), '| tools:', typeof app.tools.get('tester_report'));
const h1 = app.webServer.prefixes.get(ch).handler;
console.log('1) 装好后真端点 pro-tester/state:', JSON.stringify(await call('pro-tester/state', { sessionId: 's-1' })).slice(0, 220));
await app.fork.dispose();
console.log('2) 卸载后 skill:', JSON.stringify(await names(app.skills)), '| tools:', typeof app.tools.get('tester_report'));
console.log('3) 卸载后真端点 pro-tester/state:', JSON.stringify(await call('pro-tester/state', { sessionId: 's-1' })).slice(0, 220));
const h2 = app.webServer.prefixes.get(ch)?.handler;
console.log('4) 卸载后路由还在 =', app.webServer.prefixes.has(ch), '| handler 仍是同一个函数 =', h1 === h2);
process.exit(0);
