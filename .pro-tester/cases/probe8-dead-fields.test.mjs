/**
 * 探针 8（可删减）：搬空之后留下的**只写不读**字段。
 *
 * * `FixWatchSummary.since`（bd125188 改过这个接口）——宿主算它、状态栏声明它，**没有任何界面读它**，
 *   唯一读者是 `test/fix-watch.test.ts:52` 那句断言；
 * * `FixLoopState.lastNudgeAt`（bd125188 删掉 `stalled`/`lastPending` 时留在原地）——只有写入与读盘规整，
 *   全仓（含测试）零读者。
 *
 * 断言的是**正确行为**：跑失败 = 字段确实只写不读（现象被抓住）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

test('FixWatchSummary 的每个字段都要有界面读者（since 只有测试在断言它）', () => {
  const summary = read('src/pro-tester/domain/fix-watch.ts');
  const panel = read('src/pro-tester/panel/watch-item.tsx');
  const fields = [...summary.matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1]);
  assert.ok(fields.length >= 6, `没解析出字段清单（实际 ${fields.length} 个）：${fields.join(', ')}`);
  const unread = fields.filter((field) => !new RegExp(`summary\\.${field}\\b`).test(panel));
  assert.deepEqual(unread, [], `这些字段状态栏一个都不读（算出来只是给测试断言用的）：${unread.join(', ')}`);
});

test('持久化在 run 上的字段不许只写不读（lastNudgeAt）', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(`../../${dir}`, import.meta.url), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(entry.name)) files.push(rel);
    }
  };
  walk('src');
  const occurrences = [];
  const reads = [];
  for (const file of files) {
    read(file).split('\n').forEach((line, index) => {
      if (!/lastNudgeAt/.test(line)) return;
      occurrences.push(`${file}:${index + 1}`);
      // 写入（`lastNudgeAt: …`）、声明（`lastNudgeAt?: …`）、读盘规整（`typeof value.lastNudgeAt`）都不算"有人读它"。
      if (!/lastNudgeAt\s*\??\s*:/.test(line) && !/typeof value\.lastNudgeAt/.test(line)) reads.push(`${file}:${index + 1} ${line.trim().slice(0, 50)}`);
    });
  }
  if (occurrences.length) {
    assert.ok(reads.length > 0, `lastNudgeAt 出现在 ${occurrences.join(' / ')}，但没有一个读者：它是纯写入的状态（删掉它全量测试仍绿）`);
  }
});
