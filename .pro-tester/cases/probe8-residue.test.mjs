/**
 * 探针 8（可删减）：`bd125188` 把两个闸门（催满 20 次 / 没进展就停）删了，代码里删干净了，
 * 但**测试文件里还留着描述它们的标题与断言**——同一个 commit 改过这两个文件。
 *
 * 断言的是**正确行为**：跑失败 = 现象被抓住（残留还在）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

test('测试文件里不许还写着被删掉的那个上限判据', () => {
  // 三处都是"上限"闸门的残留：代码里已经没有任何次数上限（onTurnStopping 直接接着推下一条）。
  const banned = [
    [/到上限/, '解除路径里还写着"到上限"（代码里没有这条路径）'],
    [/上限多少/, '摘要字段清单里还写着"上限多少"（FixWatchSummary 没有 limit 字段）'],
    [/\/ 上限 \//, '用例标题里还写着"上限"'],
  ];
  const stale = [];
  for (const file of ['test/fix-loop.test.ts', 'test/fix-watch.test.ts']) {
    read(file).split('\n').forEach((line, index) => {
      for (const [pattern, why] of banned) {
        if (pattern.test(line)) stale.push(`${file}:${index + 1} ${why}：${line.trim().slice(0, 60)}`);
      }
    });
  }
  assert.deepEqual(stale, [], `这两个文件被 bd125188 改过，描述上限的文字没跟着删：\n${stale.join('\n')}`);
});

test('删掉两行断言之后不许留下逐字重复的一行（谁也不再断言被删掉的那个字段）', () => {
  // bd125188 把 `noProgressLimit` / `stalled` 两行断言换成了一行 `assert.equal(summary.nudges, 0)`，
  // 而它上一行本来就是这一句。
  const lines = read('test/fix-watch.test.ts').split('\n');
  const dupes = [];
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1].trim();
    const cur = lines[i].trim();
    if (prev && prev === cur && prev.startsWith('assert')) dupes.push(`test/fix-watch.test.ts:${i + 1} 与上一行逐字相同：${cur}`);
  }
  // 同样的形状在 test/fix-loop.test.ts:71 也有一处（`assert.equal(aborted.kind, 'stop')` 连写两遍），
  // 那处不是本次三个范围的 commit 引入的，但同一个改法能一起清掉。
  assert.deepEqual(dupes, [], `删除后留下的重复断言（第二行永远为真，看着像覆盖了两件事）：\n${dupes.join('\n')}`);
});
