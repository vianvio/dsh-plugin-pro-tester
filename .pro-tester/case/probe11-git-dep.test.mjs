import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('对外依赖里不能出现 git 规格：npm 12 的 allow-git 默认 none，消费者装不上', () => {
  const git = Object.entries(pkg.dependencies ?? {}).filter(([, range]) => /^(git|git[+]|github|gitlab|bitbucket|gist):/.test(String(range)));
  assert.deepEqual(git, [], 'dependencies 里出现 git 规格（npm 会以 EALLOWGIT 拒绝解析）');
});
