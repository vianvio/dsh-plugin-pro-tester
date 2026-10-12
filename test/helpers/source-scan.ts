/**
 * 扫源码文本的测试公用件：**哪些文件算源码**、怎么读、怎么把注释去掉再扫。
 *
 * 抽出来是因为"守卫"分在两个文件里（重复/单源守卫、文档与装配守卫），而它们必须扫**同一批文件**——
 * 各写一份 `walk` 迟早会出现"一个文件里扫了、另一个文件里漏了"（同一类假绿的另一副面孔）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export { stripComments } from '../../src/pro-tester/analysis/imports.js';

export const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

export function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

/** 全部源码文件（`src/**\/*.ts(x)`，含 vendored 的 utils）。 */
export const sourceFiles = (): string[] => walk(SRC).filter((file) => /\.(ts|tsx)$/.test(file));

/** 一份源码的文本（路径相对 `src/`）。 */
export const sourceText = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
