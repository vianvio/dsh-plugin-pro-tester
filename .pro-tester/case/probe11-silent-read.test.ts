import test from 'node:test';
import assert from 'node:assert/strict';

test('这次会话点过「开始修复」、而宿主从没答过一次 /watch 时，读失败仍要如实说出来', async () => {
  const { segmentOf } = await import('../../src/pro-tester/panel/watch-segment.js');
  const item = segmentOf(null, '宿主半没有上线（Unknown endpoint）', false);
  assert.notEqual(item, undefined, '判据只看读到过一次成功（seenFix），这种宿主上永远静默');
});
