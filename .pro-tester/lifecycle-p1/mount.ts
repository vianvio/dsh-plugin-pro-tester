/**
 * 生命周期探针的宿主替身：**真 cordis 4.0.4 + 真 ToolRuntime 0.2.0-rc.2**（本仓 node_modules）。
 *
 * 面板那两个注册面用**契约一致**的替身，而不是仓库自带 `test/helpers/built-host.ts` 里那个
 * `register: (route) => route` 的版本：
 *
 *  * `webServer.register` 照真实现返回「摘掉这条路由」的 disposer
 *    （`dsh-host-webserver/lib/index.js:177`：`return () => { table.delete(route.path); }`）；
 *  * `skills.register` 照真实现返回 disposer（`dsh-skill/lib/index.js:193`，JSDoc 写着
 *    "the exact Cordis effect disposer"）。
 *
 * 只有替身如实返回 disposer，"注册了没释放"才观察得到；返回 route 本身等于没有释放面
 * （真发现：e2e 里那条路由的泄漏因此完全测不出来）。
 */
export async function mount(options: { source?: boolean } = {}) {
  const { Context } = await import('@deepseek-ai/cordis');
  const { default: ToolRuntime } = await import('@deepseek-ai/dsh-tools');
  const root = new Context();
  root.provide('systemPrompt', { tools: () => () => undefined, section: () => () => undefined });

  /** 路由表：真 WebServer 里就是 prefixes/exact 两张表。 */
  const routes = new Map<string, { path: string; handler: unknown }>();
  root.provide('webServer', {
    register(route: { path: string; handler: unknown }) {
      if (routes.has(route.path)) throw new Error(`webserver: duplicate prefix route "${route.path}"`);
      routes.set(route.path, route);
      return () => {
        routes.delete(route.path);
      };
    },
  });
  root.provide('connection', { requestRejection: () => undefined, rpc: { handle: () => undefined } });

  const skills = new Map<string, { name: string }>();
  root.provide('skills', {
    register(skill: { name: string }) {
      skills.set(skill.name, skill);
      return () => {
        skills.delete(skill.name);
      };
    },
  });

  const forks = [root.plugin(ToolRuntime, { mode: 'native' })];
  await Promise.all(forks);
  const plugin = await import(options.source ? '../../src/index.js' : '../../lib/index.js');
  const fork = root.plugin(plugin);
  await fork;

  const tools = root.get('tools') as { get(name: string): unknown };
  return { root, forks, fork, routes, skills, tools, plugin };
}

/** 照 DSH `rpcFetchHandler` 的信封 POST 一条 client-request 到那条面板路由。 */
export async function post(route: { handler: (request: unknown, response: unknown) => Promise<void> }, method: string, payload: unknown = {}) {
  const body = JSON.stringify({ type: 'client-request', rpcId: 'p1', method, payload });
  const request = {
    method: 'POST',
    url: `/pro-tester/${method}`,
    headers: { 'content-type': 'application/json' },
    on(event: string, listener: (chunk?: unknown) => void) {
      if (event === 'data') listener(Buffer.from(body));
      if (event === 'end') listener();
    },
  };
  let status = 0;
  let text = '';
  const response = { writeHead: (code: number) => void (status = code), end: (chunk?: string) => void (text = String(chunk ?? '')) };
  await route.handler(request as never, response as never);
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON 就原样返回 */
  }
  return { status, body: parsed as { result?: { ok?: boolean; error?: { message?: string } } } };
}
