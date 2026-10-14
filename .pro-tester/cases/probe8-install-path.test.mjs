/**
 * 探针 8（可删减）：**事实勘误**——`installFixLoop` 被事实清单标成「只被测试引用」，
 * 但它在生产装配链上：`src/index.ts` → `host/install.ts` → `installFixLoopFor` → `installFixLoop`。
 *
 * 照字面把它当死代码删掉 = 删掉整条修复监督的装配（不会红，因为测试会一起被删）。
 * 断言的是**正确行为**（这条链当前是通的）：跑通过 = 事实那条分类在这一点上不成立。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

test('installFixLoop 在生产装配链上（不是只被测试引用）', () => {
  assert.match(read('src/index.ts'), /from '\.\/pro-tester\/host\/install\.js'/, 'src/index.ts 是宿主入口，它装配 host/install.ts');
  assert.match(read('src/pro-tester/host/install.ts'), /installFixLoopFor\(ctx, \{/, 'host/install.ts 必须真的调用装配入口');
  assert.match(read('src/pro-tester/host/fix-loop.ts'), /return installFixLoop\(ctx, \{/, 'installFixLoopFor 必须真的转发到 installFixLoop');
});
