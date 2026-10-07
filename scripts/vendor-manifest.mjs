#!/usr/bin/env node
/**
 * 生成/更新 `src/utils/VENDOR.json`：vendored 副本的**基线校验和清单**。
 *
 * 为什么需要它：这些文件是从共享仓库 `plugin-shared` 复制过来的，上流的文件与提交信息（本机没有
 * 上游副本时）无法直接查。清单把"这一份副本从基线之后有没有被改过"变成机器可判定的问题：
 * `test/vendored.test.ts` 会重算每个文件的 sha256 与清单比对，改了 vendored 文件却忘了同步/更新
 * 清单，测试就红。上游仓库在本机时，拿它的文件算一遍 sha256 即可判断两份是否分叉。
 *
 * 用法：`node scripts/vendor-manifest.mjs`
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UTILS = join(ROOT, 'src', 'utils');

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

const files = walk(UTILS)
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => relative(UTILS, file))
  .sort();

const manifest = {
  source: 'plugin-shared（agent-mesh 桌面插件的公共源码；本机没有上游副本，基线是这份清单）',
  upstreamPath: 'src/utils（共享仓库 plugin-shared）',
  generatedAt: new Date().toISOString(),
  note: 'sha256 是基线；改了 vendored 文件就要先同步上游、再重新生成这份清单（test/vendored.test.ts 会强制）。',
  files: Object.fromEntries(
    files.map((file) => [file, { sha256: createHash('sha256').update(readFileSync(join(UTILS, file))).digest('hex') }]),
  ),
};

writeFileSync(join(UTILS, 'VENDOR.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`VENDOR.json 已更新：${files.length} 个文件。`);
