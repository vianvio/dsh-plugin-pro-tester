/**
 * 同一句「读不到」的文案与同一条 5 秒轮询，在两条显示路径上各写一遍
 * （watch-item.tsx:34 的 POLL_MS + :73-77 的文案 / watch-wire.tsx:36 的 POLL_MS + watch-segment.ts:75-83 的 BROKEN_SEGMENT）。
 * 断言**正确行为**：跑失败 = 同一句话现在有两个出处（改一处，另一处不会跟着变）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('「修复进度读不到」只许有一处出处（芯片与段读同一份）', () => {
  const files = ['src/pro-tester/panel/watch-item.tsx', 'src/pro-tester/panel/watch-segment.ts'];
  const homes = files.filter((file) => readFileSync(file, 'utf8').includes('修复进度读不到'));
  assert.equal(homes.length, 1, `同一句话写在两处：\n${homes.join('\n')}`);
});

test('轮询间隔只许有一处定义（两条显示路径共用一份）', () => {
  const files = ['src/pro-tester/panel/watch-item.tsx', 'src/pro-tester/panel/watch-wire.tsx'];
  const homes = files.filter((file) => /const POLL_MS\s*=\s*5000/.test(readFileSync(file, 'utf8')));
  assert.equal(homes.length, 1, `同一个间隔常量写了两份：\n${homes.join('\n')}`);
});
