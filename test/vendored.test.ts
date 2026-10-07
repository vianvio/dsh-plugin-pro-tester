/**
 * vendored 同步锚点守卫：**"这两份有没有分叉"要能被机械判定**。
 *
 * 真发现 f_fcb26753：10 个 vendored 文件的首行只写了口号（"从 plugin-shared 复制进来的最小集合"），
 * 没有版本/提交/校验和；上游 `plugin-shared` 不在这台机器上，于是没有任何办法回答"本仓库的副本
 * 是否落后/领先"。现在：首行必须带 `plugin-shared` 锚点 + 指向 `VENDOR.json`，而
 * `scripts/vendor-manifest.mjs` 生成的校验和清单会被逐个重算——文件改了、清单没更新，这条就红。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const UTILS = fileURLToPath(new URL('../src/utils/', import.meta.url));

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

test('vendored 文件带可执行的同步锚点：首行 + VENDOR.json 校验和', () => {
  const manifest = JSON.parse(readFileSync(join(UTILS, 'VENDOR.json'), 'utf8')) as {
    source?: string;
    upstreamPath?: string;
    generatedAt?: string;
    files: Record<string, { sha256: string }>;
  };
  const files = walk(UTILS)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => relative(UTILS, file))
    .sort();

  assert.ok(files.length >= 10, `src/utils 下的 vendored 文件不该少于 10 个，实际 ${files.length}`);
  assert.deepEqual(files, Object.keys(manifest.files).sort(), 'VENDOR.json 必须覆盖 src/utils 下每个 .ts/.tsx（新增/删除文件都要更新清单）');
  assert.match(manifest.source ?? '', /plugin-shared/, '清单要写清上游仓库');
  assert.match(manifest.upstreamPath ?? '', /plugin-shared/, '清单要写清上游路径');
  assert.match(manifest.generatedAt ?? '', /^\d{4}-\d{2}-\d{2}T/, '清单要有生成时间（判断基线有多旧）');

  for (const file of files) {
    const bytes = readFileSync(join(UTILS, file));
    const first = bytes.toString('utf8').split('\n')[0] ?? '';
    assert.match(first, /^\/\/ vendored：/, `${file} 缺 vendored 出处标记——同步纪律靠它`);
    assert.match(first, /plugin-shared/, `${file} 的锚点没写上游仓库名`);
    assert.match(first, /VENDOR\.json/, `${file} 的锚点要指向校验和清单，而不是只写一句口号`);
    const sha = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha, manifest.files[file]!.sha256, `${file} 与基线不一致：先同步上游（或反向同步），再跑 node scripts/vendor-manifest.mjs`);
  }
});
