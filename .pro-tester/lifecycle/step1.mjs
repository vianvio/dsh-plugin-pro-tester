import { buildApp, post } from './harness.mjs';

const skillNames = (skills) => {
  const listed = skills.list();
  const arr = Array.isArray(listed) ? listed : Object.values(listed ?? {});
  return arr.map((s) => s?.name ?? String(s)).filter((n) => /pro-tester/.test(String(n)));
};

const app = await buildApp();
console.log('webServer port =', app.webServer.port);
console.log('tools.get(tester_report) =', typeof app.tools.get('tester_report'));
console.log('pro-tester skills =', JSON.stringify(skillNames(app.skills)));
console.log('routes before dispose =', JSON.stringify([...app.webServer.prefixes.keys()]));
const handlerBefore = app.webServer.prefixes.get('/pro-tester')?.handler;
console.log('POST while loaded:', JSON.stringify(await post(app.webServer.port, 'nope')));

await app.fork.dispose();
console.log('--- after fork.dispose() ---');
console.log('tools.get(tester_report) =', typeof app.tools.get('tester_report'));
console.log('pro-tester skills =', JSON.stringify(skillNames(app.skills)));
console.log('routes after dispose =', JSON.stringify([...app.webServer.prefixes.keys()]));
const handlerAfter = app.webServer.prefixes.get('/pro-tester')?.handler;
console.log('route handler is still the SAME function =', handlerBefore !== undefined && handlerBefore === handlerAfter);
console.log('POST after unload:', JSON.stringify(await post(app.webServer.port, 'nope')));
process.exit(0);
