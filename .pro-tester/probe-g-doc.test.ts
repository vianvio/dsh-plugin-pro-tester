import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name);
  return statSync(full).isDirectory() ? walk(full) : [full];
});

test('docs/architecture.md 描述 watch-item.tsx 的能力时不许再写「手动停」——那个按钮在 44df82f 就删了', () => {
  const doc = readFileSync('docs/architecture.md', 'utf8').split('\n');
  const claimed = doc.filter((line) => /watch-item\.tsx|watch-handlers\.ts/.test(line) && /手动停/.test(line));
  const code = walk('src').filter((file) => /停止监督|手动停/.test(readFileSync(file, 'utf8')))
    .map((file) => file.replace(/^src\//, ''));
  console.log('DOC_CLAIMS=', JSON.stringify(claimed.map((l) => l.trim())));
  console.log('CODE_SAYS=', JSON.stringify(code));
  assert.deepEqual(claimed, [], '文档说这个芯片能「手动停」，代码里没有这个按钮（watch-item.tsx:135 / fix-watch.test.ts:89）');
});
