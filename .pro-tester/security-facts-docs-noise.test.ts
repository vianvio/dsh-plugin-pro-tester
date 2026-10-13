import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { safetyFacts } from '../src/pro-tester/analysis/facts/safety.js';

// 正确行为：文档里写着"要查哪些危险默认值"（方向清单本身就是这几个关键词），不能当成代码里的危险默认值报出来。
// 事实输出的信噪比就是这条方向的价值：三条假线索会把真线索淹掉。
test('安全事实：文档里的关键词清单不算代码里的危险默认值', async () => {
  const root = resolve(import.meta.dirname, '..');
  const files = ['README.md', 'docs/design.md'].map((rel) => resolve(root, rel));
  const facts = await safetyFacts.collect({ root, repoRoot: root, files });
  const defaults = facts.find((fact) => fact.command.includes('危险的默认值'))?.output ?? '';
  assert.doesNotMatch(defaults, /README\.md|design\.md/, `文档被当成代码报了：\n${defaults}`);
});
