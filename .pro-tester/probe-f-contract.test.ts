import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const fieldsOf = (text: string, head: string): string[] => {
  const body = text.split(head)[1]!.split('}')[0]!;
  return body.split('\n').map((line) => line.trim()).filter((line) => /^[a-zA-Z]+\??:/.test(line))
    .map((line) => line.split(':')[0]!.replace('?', '')).sort();
};

test('「修复进度摘要」的形状有三个所有者：宿主 domain/fix-watch.ts + 客户端两份手抄（必须同形，否则只能靠人守）', () => {
  const host = fieldsOf(readFileSync('src/pro-tester/domain/fix-watch.ts', 'utf8'), 'export interface FixWatchSummary {');
  const chip = fieldsOf(readFileSync('src/pro-tester/panel/watch-item.tsx', 'utf8'), 'interface WatchSummary {');
  const segment = fieldsOf(readFileSync('src/pro-tester/panel/watch-segment.ts', 'utf8'), 'export interface WatchSummary {');
  console.log('HOST=', host.join(','));
  console.log('CHIP=', chip.join(','));
  console.log('SEGMENT=', segment.join(','));
  assert.deepEqual(chip, host, 'watch-item.tsx 里的那份与宿主必须同形');
  assert.deepEqual(segment, host, 'watch-segment.ts 里的那份与宿主必须同形');
});
