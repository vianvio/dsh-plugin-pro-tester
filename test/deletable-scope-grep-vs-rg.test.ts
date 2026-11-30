import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo } from './helpers/git-repo.js';

const write = (root: string, name: string, content: string): void => {
  mkdirSync(join(root, name.split('/').slice(0, -1).join('/')), { recursive: true });
  writeFileSync(join(root, name), content);
};
const run = (cwd: string, cmd: string[]): string => {
  try {
    return execFileSync(cmd[0]!, cmd.slice(1), { cwd, stdio: 'pipe' }).toString();
  } catch (e: any) {
    return String(e.stdout ?? '');
  }
};

test('提示词让探针用的 grep -rn 会把 ignored 目录算成引用，rg 的结论相反', () => {
  const repo = makeRepo('grep-vs-rg-');
  write(repo.root, '.gitignore', 'dist/\n');
  write(repo.root, 'src/only-in-build.ts', 'export const LEGACY_SYMBOL = 1;\n');
  repo.commit('基线');
  write(repo.root, 'dist/bundle.js', 'const x = LEGACY_SYMBOL;\n'); // 唯一"引用"来自被 ignore 的构建产物

  const viaGrep = run(repo.root, ['grep', '-rn', 'LEGACY_SYMBOL', '.']);
  const viaRg = run(repo.root, ['rg', '-n', 'LEGACY_SYMBOL', '.']);

  console.log('--- grep -rn 的结论 ---\n' + viaGrep.trim());
  console.log('--- rg 的结论 ---\n' + viaRg.trim());

  assert.match(viaGrep, /dist\/bundle\.js/, '前置：grep -rn 确实会命中被 ignore 的构建产物');
  assert.doesNotMatch(viaRg, /dist\/bundle\.js/, 'rg 默认跳过被 ignore 的目录');
  assert.notEqual(viaGrep, viaRg, '同一仓库两份引用清单不一致：可删减的结论随命令而变');
});
