import test from 'node:test';
import assert from 'node:assert/strict';

test('宿主加了新的停止原因时，段的 status 不能变成 undefined（跨进程枚举没有校验）', async () => {
  const { segmentOf } = await import('../../src/pro-tester/panel/watch-segment.js');
  const summary = { state: 'stopped', since: 0, nudges: 1, pending: 0, total: 3, items: [], stopReason: 'host-added-reason' };
  const item = segmentOf(summary as never, '');
  assert.equal(typeof item?.status, 'string', 'status 是 undefined 时容器渲染出一个空段（不报错，静默少一块）');
});
