/** 提交信息说「修复做完、清单清空时那一段跟着消失」；这条把"做完"那一帧钉住。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

test('修复已完成（state=finished）那一段该跟着消失，而不是永久占位', () => {
  const finished = { state: 'finished' as const, since: 1, nudges: 0, pending: 0, total: 3, items: [], stopReason: 'all-resolved' as const, note: '清单里每条都有归宿' };
  assert.equal(segmentOf(finished, '', true), undefined, `实际还挂着：${JSON.stringify(segmentOf(finished, '', true))}`);
});
