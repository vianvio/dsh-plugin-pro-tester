/**
 * 分派前的事实采集（`dispatch/pool.ts:143-149` 串行 await 8 个提供方）在真实仓库上的耗时。
 * 每个提供方都走 SourceAccess（readFileSync）+ 全文本正则，跑在宿主的事件循环上。
 */
import { performance } from 'node:perf_hooks';
import { collectProviderFacts } from '../src/pro-tester/analysis/collect.js';
import { createSourceAccess } from '../src/pro-tester/analysis/imports.js';
import { listFilesUnder } from '../src/pro-tester/analysis/fs.js';
import { FACT_PROVIDERS } from '../src/pro-tester/analysis/registry.js';
import type { FactScope } from '../src/pro-tester/analysis/types.js';

const root = process.cwd();
const files = listFilesUnder(root);
const scope: FactScope = { root, files, paths: [root] };
console.log(`范围：${files.length} 个源文件（跳过 node_modules/.git/dist）`);

const source = createSourceAccess();
const ids = Object.keys(FACT_PROVIDERS);
const total0 = performance.now();
for (const id of ids) {
  const t0 = performance.now();
  const result = await collectProviderFacts(id, [scope], source);
  console.log(`${id.padEnd(11)} ${(performance.now() - t0).toFixed(1).padStart(7)} ms   ${result.facts.length} 条事实`);
}
console.log(`串行合计 ${(performance.now() - total0).toFixed(1)} ms（现状：dispatch/pool.ts 的 for…await）`);
