import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safetyFacts } from '../src/pro-tester/analysis/facts/safety.js';
import { renderFacts } from '../src/pro-tester/analysis/collect.js';

// 正确行为：事实输出只是"线索"，它进的是探针提示词（`renderFacts` → `childPrompt`，见 dispatch/pool.ts:175），
// 所以**不许把疑似密钥的值抄进去**——前缀与长度足够定位，值本身一位都不该出现。
const SECRET = 's3cr3tV4lue-DO-NOT-LEAK-9f8e7d6c';

test('安全事实：密钥字面量只留前缀与长度，值本身不进提示词', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sec-facts-'));
  const file = join(root, 'leaky.ts');
  writeFileSync(file, `export const settings = {\n  apiKey: "${SECRET}",\n};\n`);
  const facts = await safetyFacts.collect({ root, repoRoot: root, files: [file] });
  const text = renderFacts(facts);
  // 任意 8 位连续片段都不该出现（只留前缀 4 位 + 长度是允许的）
  const fragments = Array.from({ length: SECRET.length - 8 }, (_, i) => SECRET.slice(i, i + 8));
  const leaked = fragments.filter((fragment) => text.includes(fragment));
  assert.deepEqual(leaked, [], `疑似密钥的片段进了事实输出（会被 renderFacts 原样嵌进探针提示词）：${leaked.join('、')}`);
});
