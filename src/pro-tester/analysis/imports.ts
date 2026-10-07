/**
 * 扫源码文本要用的几件小事——**这一层只有这一个入口**。
 *
 * 实现拆成两份（每份都在仓库的 260 行预算内）：
 *
 * * `tokenize.ts`：词法近似——`stripComments` / `stripLiterals` / `codeMask`（行号保持的掩码）、
 *   `specifiersIn`（注释与字面量里的 import 不算）、`lineStarts` / `lineAt`（O(log n) 行号）、`argsSpan`；
 * * `reads.ts`：`readSource`（失败显式返回原因）、`resolveModule`、`SourceAccess`（一次采集共享缓存）。
 *
 * 为什么单独一层：这些判据从前在 `facts/deps.ts`、`facts/tests.ts`、`facts/duplicates.ts` 各写一遍，
 * "哪份事实漏了多少边 / 读不了的文件算不算空"取决于问的是哪个工具。依赖图、测试引用、协作形状
 * （`facts/patterns.ts`）、查重（`facts/duplicates.ts`）读的必须是同一张图、同一份文件文本。
 */
export * from './tokenize.js';
export * from './reads.js';
