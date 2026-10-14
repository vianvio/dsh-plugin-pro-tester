/** 缺口⑤：pre-step 一批多消息的语义没测过——现有用例每次只喂一条。真实路径：同一步里第一条是
 * 「开始修复」自己投的（skip），第二条才是用户又说话 → 必须解除（host/fix-loop.ts:90 的循环）。
 * 谁把它改成只看 messages[0]，今天全绿。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('一步领走两条消息（自己那条在前、用户的话在后）：照样要解除监督', async () => {
  const store = new RunStore(scratchPath(`p4-batch-${Math.random().toString(36).slice(2)}.json`));
  store.set({ ...createRun('监督', { paths: ['src'], repo: '/tmp/demo' }), fixLoop: startFixWatch({ at: 1, ignoreMessageId: 'm-fix' }) });
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  installFixLoop({ on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never, {
    storeFor: () => store, agents: () => ({ get: () => ({ id: 's' }) }), log: () => undefined, logWarn: () => undefined, enabled: () => true,
  });
  await handlers.get('agent/pre-step')!({
    agent: { id: 's' },
    messages: [
      { id: 'm-fix', role: 'user', source: { kind: 'user' } }, // 我们自己投的「开始修复」→ skip
      { id: 'm-user', role: 'user', source: { kind: 'user' } }, // 用户又说话了 → 解除
    ],
  });
  assert.equal(store.current()!.fixLoop?.state, 'stopped');
  assert.equal(store.current()!.fixLoop?.stopReason, 'user-message');
});
