/**
 * 探针 8（可删减）：**孤儿注释块**——一块 `/** … *​/` 后面紧跟的又是一块 `/**`，
 * 中间没有隔任何代码：说明它描述的那个声明已经被搬走/删掉，注释留在了原地。
 *
 * 本次范围内两处（都能一眼看出来描述的不是下面那个函数）：
 * * `src/pro-tester/host/fix-loop.ts:116` 「把话递给 agent：优先 steer…」——`steerAgent` 早就搬到 `notify.ts` 了，
 *   它现在紧贴在 `installFixLoopFor` 上面；
 * * `src/pro-tester/domain/fix-loop.ts:31` 「修复监督的状态（判据见 `domain/fix-loop.ts`）」——自指且悬空
 *   （`FixLoopState` 在 67 行，它上面还压着 `FIX_LOOP_STOP_REASONS`）。
 *
 * 断言的是**正确行为**：跑失败 = 还有孤儿注释块。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

/** 注释块（含单行 `/** … *​/`）的起止行号。 */
function blocks(lines) {
  const found = [];
  let start = -1;
  lines.forEach((line, index) => {
    if (start < 0 && /^\s*\/\*\*/.test(line)) {
      if (/\*\/\s*$/.test(line)) found.push([index, index]);
      else start = index;
      return;
    }
    if (start >= 0 && /\*\/\s*$/.test(line)) {
      found.push([start, index]);
      start = -1;
    }
  });
  return found;
}

test('范围内两个文件不许有孤儿注释块（注释与它描述的声明已经对不上了）', () => {
  const orphans = [];
  for (const file of ['src/pro-tester/host/fix-loop.ts', 'src/pro-tester/domain/fix-loop.ts']) {
    const lines = read(file).split('\n');
    const found = blocks(lines);
    for (let i = 1; i < found.length; i += 1) {
      const [start] = found[i];
      const [, prevEnd] = found[i - 1];
      const between = lines.slice(prevEnd + 1, start).filter((line) => line.trim() !== '');
      // 只查文件中间的（文件头注释底下压着第一块声明注释是正常写法）。
      if (between.length === 0 && found[i - 1][0] > 0) {
        orphans.push(`${file}:${start + 1} 孤儿注释块（上一块结束于第 ${prevEnd + 1} 行）：${lines[start].trim().slice(0, 50)}`);
      }
    }
  }
  assert.deepEqual(orphans, [], `注释描述的东西已经不在下面了，读的人会以为它属于下一个声明：\n${orphans.join('\n')}`);
});
