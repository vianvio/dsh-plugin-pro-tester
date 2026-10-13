/**
 * 事实采集的两件事：
 * 1. `pool.ts` 的串行 `await` 是不是瓶颈（CPU 同步活的"并行"到底有没有收益）；
 * 2. 采集期间事件循环最长停转多久（同步 readFileSync + 正则都在事件循环上）。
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
const ids = Object.keys(FACT_PROVIDERS);

const serial = async (): Promise<number> => {
  const source = createSourceAccess();
  const t0 = performance.now();
  for (const id of ids) await collectProviderFacts(id, [scope], source);
  return performance.now() - t0;
};
const concurrent = async (): Promise<number> => {
  const source = createSourceAccess();
  const t0 = performance.now();
  await Promise.all(ids.map((id) => collectProviderFacts(id, [scope], source)));
  return performance.now() - t0;
};

console.log(`范围 ${files.length} 个源文件`);
console.log(`串行 for…await（现状 pool.ts:143-149） ${(await serial()).toFixed(1)} ms`);
console.log(`Promise.all（并发）                ${(await concurrent()).toFixed(1)} ms`);

// 事件循环停转：1ms 定时器在采集期间最长被推迟多久。
let last = performance.now();
let maxGap = 0;
const timer = setInterval(() => {
  const now = performance.now();
  maxGap = Math.max(maxGap, now - last);
  last = now;
}, 1);
await new Promise((resolve) => setTimeout(resolve, 50));
maxGap = 0;
last = performance.now();
await serial();
clearInterval(timer);
console.log(`采集期间事件循环最长停转 ${maxGap.toFixed(1)} ms（1ms 定时器被推迟的时间）`);
