// 客户端半只在宿主如实回 ok:false 时记日志；传输层直接抛（通道没人接 / HTTP 405，
// 面板每 5 秒问一次的 pro-tester/watch 就是这条）时一行都不留 —— 诊断报告里查不到"宿主半没上线"。
// 加载真产物 lib/client.js（先跑 node build.mjs），与 test/client-entry.test.ts 同一套接法。
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BUNDLE = fileURLToPath(new URL('../../lib/client.js', import.meta.url));
const require_ = createRequire(import.meta.url);
type Config = { name: string; inject?: () => Record<string, unknown> };
type ClientModule = { apply: (ctx: unknown) => void };

function loadClient(): ClientModule | null {
  if (!existsSync(BUNDLE)) return null;
  const scope = globalThis as { window?: unknown };
  let spec: { factory?: (req: (id: string) => unknown) => ClientModule } | undefined;
  scope.window = { __ModuleLoader__: { load: (loaded: typeof spec) => { spec = loaded; } } };
  try { require_(BUNDLE); } finally { delete scope.window; }
  assert.ok(spec?.factory, 'lib/client.js 必须是自注册外壳（先跑 node build.mjs）');
  return spec.factory(require_);
}

test('传输层失败（宿主半没上线 / HTTP 405）必须在客户端诊断日志里留下可查的一行', async (t) => {
  const client = loadClient();
  if (!client) return t.skip('还没跑 node build.mjs');
  const injects: { make: () => Config }[] = [];
  const registered: Config[] = [];
  const ctx = {
    slots: { inject: (name: string, make: () => Config) => { injects.push({ make }); }, register: (def: Config) => { registered.push(def); return def; } },
    connection: { rpc: { call: async () => { throw new Error('transport failure for /pro-tester: HTTP 405'); } } },
    sessions: { list: { getSnapshot: () => ({}) } },
    get: () => undefined,
  };
  client.apply(ctx);
  injects.forEach((entry) => entry.make());
  const call = registered.find((entry) => entry.name === 'conversation.view')!.inject!().call as (endpoint: string) => Promise<unknown>;

  const logs = (globalThis as { __dshDiagLogs?: Map<string, { list: () => { message: string }[] }> }).__dshDiagLogs;
  const log = logs?.get('pro-tester-client');
  const before = log?.list().length ?? 0;
  await assert.rejects(() => call('pro-tester/state'), /宿主半没有上线/, '人话翻译本身是对的（已有测试钉着）');

  const fresh = (log?.list() ?? []).slice(before);
  assert.ok(fresh.some((entry) => entry.message.includes('pro-tester/state')), `传输层失败必须留一行（这 5 秒一次的轮询会一直静默失败），实际新增 ${fresh.length} 行`);
});
