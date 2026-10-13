/** 真实宿主替身：真 cordis + 真 dsh-tools + 真 WebServer + 真 SkillRegistry（DSH 0.2.0-rc.2 的产物）。 */
const CACHE = '/Users/vian/.dsh/cache/dsh-packages/0.2.0-rc.2/node_modules/@deepseek-ai';
const { Context } = await import(`${CACHE}/cordis/lib/index.js`);
const { default: ToolRuntime } = await import(`${CACHE}/dsh-tools/lib/index.js`);
const { WebServer } = await import(`${CACHE}/dsh-host-webserver/lib/index.js`);
const { default: SkillRegistry } = await import(`${CACHE}/dsh-skill/lib/index.js`);

export async function buildApp({ bundle = process.env.PRO_TESTER_BUNDLE || '../../lib/index.js' } = {}) {
  const root = new Context();
  root.provide('systemPrompt', { tools: () => () => undefined, section: () => () => undefined });
  const forks = [
    root.plugin(ToolRuntime, { mode: 'native' }),
    root.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'none' }),
    root.plugin(SkillRegistry, {}),
  ];
  root.provide('connection', { requestRejection: () => undefined, rpc: { handle: () => undefined } });
  await Promise.all(forks);
  const webServer = root.get('webServer');
  const tools = root.get('tools');
  const skills = root.get('skills');
  const plugin = await import(new URL(bundle, import.meta.url).href);
  const fork = root.plugin(plugin);
  await fork;
  return { root, forks, webServer, tools, skills, fork, plugin };
}

/** 直接 POST 一条 client-request 到面板通道，观察到底是谁在应答。 */
export async function post(port, method, payload = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/pro-tester`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'probe-1', method, payload }),
  });
  const text = await res.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}
