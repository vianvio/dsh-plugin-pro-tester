/** 范围解析（analysis/{fs,scope}.ts 的同步 readdirSync/statSync）在一次分派里要花多久。 */
import { listAllFilesUnder, listFilesUnder, findRepoRoot } from '../src/pro-tester/analysis/fs.js';
const root = process.cwd();
const time = (fn: () => void, rounds = 5): number => { fn(); const t0 = performance.now(); for (let i = 0; i < rounds; i += 1) fn(); return (performance.now() - t0) / rounds; };
const n = listFilesUnder(root).length;
console.log(`源文件 ${n} 个`);
console.log(`listFilesUnder（源文件）    ${time(() => void listFilesUnder(root)).toFixed(1)} ms`);
console.log(`listAllFilesUnder（全部）   ${time(() => void listAllFilesUnder(root)).toFixed(1)} ms`);
console.log(`findRepoRoot                ${time(() => void findRepoRoot(root)).toFixed(2)} ms`);
