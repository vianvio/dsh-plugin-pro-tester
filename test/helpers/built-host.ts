/**
 * e2e 的公用材料：**构建产物 + 一个最小假宿主 + 面板通道的调用器**。
 *
 * 为什么抽出来：`test/e2e-host-apply.test.ts` 与 `test/e2e-host-case.test.ts` 都要"把 `lib/index.js`
 * 装进一个假宿主里，然后像面板那样调一次端点"。两份各写一份假宿主，就会出现"这边装了、那边没装"
 * 的假绿——那种绿比没有测试更糟。
 *
 * 注意：这里刻意**不 import 源码**——走的是构建产物（`lib/index.js`），所以"忘了构建"必须看得见
 * （`loadBuiltHost()` 返回 null，调用方 skip 并说清原因）。
 */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function loadBuiltHost() {
  const bundle = new URL('../../lib/index.js', import.meta.url);
  if (!existsSync(bundle)) return null;
  return import(pathToFileURL(bundle.pathname).href);
}

/** 最小假宿主：工具、skill、webServer/connection 三个注册面（可选：agents 服务 + 一副假子代理）。 */
export function fakeHost(options: { seam?: unknown; agents?: unknown; projections?: unknown; failWebServer?: boolean } = {}) {
  const tools: string[] = [];
  /** 工具对象本身（要真调一次工具时用）。 */
  const toolList: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }[] = [];
  const skills: { name: string; content: string; whenToUse?: string }[] = [];
  const routes: string[] = [];
  const registered: { path?: string; handler: (request: unknown, response: unknown) => Promise<void> }[] = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>();
  const disposers: (() => void)[] = [];
  const webServer = {
    register: (route: { path?: string }) => {
      if (options.failWebServer) throw new Error('webServer unavailable');
      if (registered.some((item) => item.path === route?.path)) throw new Error(`duplicate route: ${route?.path}`);
      const entry = route as (typeof registered)[number];
      registered.push(entry);
      const label = String(route?.path ?? 'route');
      routes.push(label);
      return () => {
        const idx = registered.indexOf(entry);
        if (idx >= 0) registered.splice(idx, 1);
        const rIdx = routes.indexOf(label);
        if (rIdx >= 0) routes.splice(rIdx, 1);
      };
    },
  };
  const connection = { requestRejection: () => undefined, rpc: { handle: () => () => undefined } };
  const ctx = {
    tools: { register: (tool: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) => { tools.push(tool.name); toolList.push(tool); } },
    // 服务用 `ctx.get` 读（注入无关的安全读法）；`webServer`/`connection` 如实测那样是**属性**。
    webServer: options.failWebServer ? undefined : webServer,
    connection,
    on: (event: string, listener: (...args: unknown[]) => unknown) => {
      let set = listeners.get(event);
      if (!set) { set = new Set(); listeners.set(event, set); }
      set.add(listener);
      const off = () => { set?.delete(listener); };
      disposers.push(off);
      return off;
    },
    get: (name: string) => {
      if (name === 'subagents') return options.seam ?? { list: () => ['spawn'], start: async () => { throw new Error('not used'); } };
      if (name === 'skills') return { register: (skill: { name: string; content: string; whenToUse?: string }) => { skills.push(skill); return () => { const i = skills.indexOf(skill); if (i >= 0) skills.splice(i, 1); }; } };
      if (name === 'agents') return options.agents;
      if (name === 'sessionProjections') return options.projections;
      return undefined;
    },
    effect: (callback: () => unknown) => {
      const cleanup = callback();
      const fn = () => { if (typeof cleanup === 'function') cleanup(); };
      disposers.push(fn);
      return fn;
    },
    logger: { error: () => undefined, warn: () => undefined },
  };
  const dispose = () => {
    for (const fn of disposers.splice(0).reverse()) fn();
  };
  return { ctx, tools, toolList, skills, routes, registered, listeners, dispose };
}

export function invoker(route: { handler: (request: unknown, response: unknown) => Promise<void> }) {
  return async (method: string, payload: unknown): Promise<{ status: number; result: { ok: boolean; value: any; error?: { message: string } } }> => {
    const body = JSON.stringify({ type: 'client-request', rpcId: 'r1', method, payload });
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
    const response = {
      writeHead: (code: number) => { status = code; },
      end: (chunk?: string) => { text = String(chunk ?? ''); },
    };
    await route.handler(request as never, response as never);
    const envelope = JSON.parse(text) as { result: { ok: boolean; value: any; error?: { message: string } } };
    return { status, result: envelope.result };
  };
}
