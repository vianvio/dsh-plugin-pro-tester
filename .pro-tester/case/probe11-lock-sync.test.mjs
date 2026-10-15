import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const lock = readFileSync(new URL('pnpm-lock.yaml', root), 'utf8');

test('pnpm-lock.yaml 必须覆盖 package.json 的每一条声明（否则 frozen-lockfile 失败）', () => {
  const declared = Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}), ...(pkg.peerDependencies ?? {}) });
  const missing = declared.filter(([name, spec]) => !lock.includes(`${name}:`) || !lock.includes(String(spec)));
  assert.deepEqual(missing.map(([name]) => name), [], '这些声明不在锁里，会报 ERR_PNPM_OUTDATED_LOCKFILE');
});
