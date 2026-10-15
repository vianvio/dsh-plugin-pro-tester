import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const profile = '/Users/vian/.dsh/profiles/desktop';
const name = 'dsh-plugin-pro-tester-0.2.0.tgz';

test('profile 锁里记的字节与依赖，要与当前这份 0.2.0 tgz 一致（同版本两份字节 = 改了看不到效果）', () => {
  const lock = readFileSync(`${profile}/pnpm-lock.yaml`, 'utf8');
  const tgz = readFileSync(`${profile}/_plugins/${name}`);
  const from = lock.indexOf('sha512-', lock.indexOf(name));
  const recorded = lock.slice(from, lock.indexOf(',', from));
  assert.ok(recorded.startsWith('sha512-'), '锁里没有这个包的 integrity');
  assert.equal(`sha512-${createHash('sha512').update(tgz).digest('base64')}`, recorded, '锁里记的不是现在这份 tgz 的字节');
  const snapAt = lock.indexOf('dsh-plugin-pro-tester@file:');
  const snap = lock.slice(snapAt, snapAt + 300);
  assert.ok(snap.includes('dsh-plugin-status-bar'), '锁里这个包的依赖表缺少同伴——按锁安装不会装上它');
});
