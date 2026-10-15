/**
 * 缺口用例：`package.json` 加了依赖，`pnpm-lock.yaml` 没跟着更新 —— 冻结锁文件的安装直接失败。
 * c68962fe 加了 `"dsh-plugin-status-bar": "github:vianvio/dsh-plugin-status-bar"`，仓库里没有任何一条
 * 测试看过 `dependencies`（`grep -rn "dependencies" test/` 命中 0 条）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('package.json 里声明的每个依赖都要出现在 pnpm-lock.yaml 的根 importer 里', () => {
  const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8')) as { dependencies?: Record<string, string> };
  const lock = readFileSync(`${ROOT}pnpm-lock.yaml`, 'utf8');
  const rootBlock = lock.slice(lock.indexOf('\n  .:'), lock.indexOf('\npackages:'));
  const missing = Object.keys(pkg.dependencies ?? {}).filter((name) => !rootBlock.includes(`${name}:`));
  assert.deepEqual(missing, [], '这几个依赖不在锁文件里：pnpm install --frozen-lockfile 会 ERR_PNPM_OUTDATED_LOCKFILE');
});
