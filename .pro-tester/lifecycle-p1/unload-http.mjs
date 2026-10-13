/**
 * 用**真 WebServer**（DSH 0.2.0-rc.2 的 `dsh-host-webserver`，从本机包缓存里读）验同一件事：
 * 装上插件 → 起一条真 HTTP 服务 → POST 面板端点（200）→ `fork.dispose()` → 同一个端口上再 POST 一次。
 *
 * 卸载之后还答得出 200，就说明应答的是**已经被卸载的那个实例的闭包**（路由没被摘掉）。
 */
const CACHE = '/Users/vian/.dsh/cache/dsh-packages/0.2.0-rc.2/node_modules/@deepseek-ai';
const { Context } = await import(`${CACHE}/cordis/lib/index.js`);
const { WebServer } = await import(`${CACHE}/dsh-host-webserver/lib/index.js`);
const { default: ToolRuntime } = await import(`${CACHE}/dsh-tools/lib/index.js`);

const root = new Context();
root.provide('systemPrompt', { tools: () => () => undefined, section: () => () => undefined });
root.provide('connection', { requestRejection: () => undefined, rpc: { handle: () => undefined } });
root.provide('skills', { register: () => () => undefined });
// 插件声明了 inject=['tools','connection','webServer']：三样齐了 apply 才会跑（缺 tools 时它根本不装）。
await Promise.all([
  root.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'none' }),
  root.plugin(ToolRuntime, { mode: 'native' }),
]);
const webServer = root.get('webServer');
const plugin = await import('../../lib/index.js');
const fork = root.plugin(plugin);
await fork;
// 路由是：前缀 `/pro-tester` + 端点名（handler 自己 slice 掉前缀），所以 URL 是 /pro-tester/pro-tester/<端点>。
const url = `http://127.0.0.1:${webServer.port}/pro-tester/pro-tester/state`;
const call = async (label) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'p1', method: 'pro-tester/state', payload: {} }),
  });
  const text = await res.text();
  console.log(`${label}: HTTP ${res.status} ${text.slice(0, 120)}`);
};
await call("装上后 ");
await fork.dispose();
await call("卸载后 ");
await new Promise((r) => setTimeout(r, 200));
await call("卸载后(再等 200ms)");
console.log('activeResources =', process.getActiveResourcesInfo().join(','));
// 真 WebServer 自己占着端口（那是宿主自己的句柄，不归这个插件），所以这里显式收尾，让命令能结束。
process.exit(0);
