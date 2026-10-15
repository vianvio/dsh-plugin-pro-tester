/**
 * 残留：`docs/architecture.md:225` 给 `watch-item.tsx` 写着「手动停」，而那个按钮在 44df82f
 * （"删掉 manual 与停止监督按钮"）就删了——`watch-item.tsx:135` 自己写着「没有"停止"按钮」，
 * `panel-rpc/watch-handlers.ts:5` 也写着「曾经有一个，删了」。
 *
 * c68962fe 改的正是这一段文档（`docs/architecture.md` 是那次提交的 8 个文件之一）：它在
 * `watch-item.tsx` 上面加了三行新条目，却把这一行过时的话留在原地。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('文档不再声称 watch-item 上有「手动停」（那个按钮已经不存在）', () => {
  const chip = readFileSync('src/pro-tester/panel/watch-item.tsx', 'utf8');
  assert.equal(/手动停/.test(chip), false, '芯片里没有"手动停"这回事');
  assert.match(chip, /没有"停止"按钮/, '芯片自己说清了：没有停止按钮');

  const line = readFileSync('docs/architecture.md', 'utf8')
    .split('\n')
    .find((row) => row.includes('watch-item.tsx'));
  assert.ok(line, '架构文档里该有 watch-item.tsx 这一行');
  assert.equal(/手动停/.test(line!), false, `文档还在说有「手动停」：${line!.trim()}`);
});
