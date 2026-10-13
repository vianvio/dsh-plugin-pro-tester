import test from 'node:test';
import assert from 'node:assert/strict';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';

test('工具抛异常时，失败那一行必须走 warn 通道而不是 info', async () => {
  const infos: string[] = [], warns: string[] = [];
  const store = { load: async () => null, current: () => null };
  const deps = {
    storeFor: () => store, subagents: () => undefined, webRecipe: () => '',
    reportFile: { read: async () => undefined, write: async () => { throw new Error('x'); } },
    log: (m: string) => infos.push(m), logWarn: (m: string) => warns.push(m),
  };
  const tool = goodTesterTools(deps as never).find((t) => t.name === 'tester_finding')!;
  await assert.rejects(() => tool.execute({ title: 'x', kind: 'bug', severity: 'minor', area: 'a', cause: 'c' } as never, { agent: { session: { id: 's' } } } as never));
  assert.ok(warns.some((m) => /失败/.test(m)), `失败没有进 warn 通道：warn=${JSON.stringify(warns)} info=${JSON.stringify(infos)}`);
});