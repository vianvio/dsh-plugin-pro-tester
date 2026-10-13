import { buildApp } from './harness.mjs';
const ch = 'pro-tester';
const app = await buildApp();
const port = app.webServer.port;
const call = async (method, payload = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}/${ch}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'p1', method, payload }),
  });
  const body = await res.json();
  return { status: res.status, marker: body?.result?.value?.host?.marker ?? null };
};
console.log('1) 装上后 pro-tester/state →', JSON.stringify(await call('pro-tester/state', { sessionId: 's-1' })));
console.log('   routes =', JSON.stringify([...app.webServer.prefixes.keys()]));

await app.fork.dispose();
console.log('2) 卸载后 routes =', JSON.stringify([...app.webServer.prefixes.keys()]));
console.log('3) 卸载后 pro-tester/state →', JSON.stringify(await call('pro-tester/state', { sessionId: 's-1' })));

const url2 = new URL('../../lib/index.js', import.meta.url).href + `?reload=${Date.now()}`;
const m2 = await import(url2);
console.log('4) 第二个实例自己的 marker =', m2.hostBuild().marker);
const fork2 = app.root.plugin(m2);
await fork2;
console.log('5) 重新装上后 routes =', JSON.stringify([...app.webServer.prefixes.keys()]));
console.log('6) 重新装上后 pro-tester/state →', JSON.stringify(await call('pro-tester/state', { sessionId: 's-1' })));
await app.fork.dispose();
await fork2.dispose();
process.exit(0);
