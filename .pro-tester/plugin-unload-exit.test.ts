/** 缺口：卸完之后一条断言都没有——没有测试把装上的插件卸掉，再看进程能不能自己退出。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 子进程：装上构建产物 → 把注册过的 disposer 全跑一遍 → 什么都不做，看进程能不能自己退出。
const CHILD = `
const disposers = [];
const m = await import('./lib/index.js');
const ctx = {
  tools: { register: () => undefined },
  webServer: { register: (route) => route },
  connection: { rpc: { handle: () => undefined } },
  get: (n) => (n === 'skills' ? { register: () => () => undefined }
    : n === 'subagents' ? { list: () => ['spawn'], start: async () => { throw new Error('unused'); } } : undefined),
  effect: (cb) => { const d = cb(); disposers.push(() => { if (typeof d === 'function') d(); }); return () => undefined; },
  logger: { error: () => undefined, warn: () => undefined },
};
m.apply(ctx);
setTimeout(() => { for (const d of disposers) d(); console.log('disposed=' + disposers.length); }, 50);
`;

test('装完再卸掉之后，进程能自己退出（没有留下的常驻句柄）', (t) => {
  if (!existsSync(join(process.cwd(), 'lib/index.js'))) return t.skip('还没构建（npm test 会先构建）');
  const home = mkdtempSync(join(tmpdir(), 'unload-home-'));
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, MESH_PRO_TESTER_HOME: home },
  });
  assert.equal(res.error, undefined, `卸完之后进程没能自己退出（超时被杀）：${res.error?.message}`);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /disposed=1/, `插件注册的 disposer 只有一份，卸载时要真的被跑到：${res.stdout}`);
});
