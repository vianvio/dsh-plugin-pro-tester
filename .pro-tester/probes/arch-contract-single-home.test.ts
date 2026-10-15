/**
 * 架构文档第五节 5b：「同一份契约只有一处定义」。`FixWatchSummary` 是宿主与界面之间的那份契约
 * （domain/fix-watch.ts 的注释自己写着"面板与状态栏读同一份"），panel 里却各抄了一份同形声明。
 * 断言**正确行为**：跑失败 = 现在有 3 处声明（原文就是证据）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = 'src';
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
  });

test('这份摘要契约只许有一处定义（不许在 panel 里按"同形"再抄一遍）', () => {
  const offenders = walk(SRC)
    .filter((file) => /interface\s+(Fix)?WatchSummary\b/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(SRC, file));
  assert.deepEqual(offenders, [join('pro-tester', 'domain', 'fix-watch.ts')], `摘要契约的家只能是 domain/fix-watch.ts：\n${offenders.join('\n')}`);
});
