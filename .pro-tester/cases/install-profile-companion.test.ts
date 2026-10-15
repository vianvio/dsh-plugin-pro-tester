/**
 * 缺口用例：`scripts/install-profile.mjs` 第 6 步（同伴插件核对）没有任何测试引用它。
 * 它存在的理由恰恰是"少一块但什么都不报"——所以这一步自己不能被静默地写坏。
 * 用临时 profile（DSH_PROFILE_DIR）跑，**不碰本机真实 profile**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('装到一个缺同伴插件的 profile：第 6 步要点名缺了谁、并给装法', () => {
  const profile = mkdtempSync(join(tmpdir(), 'probe-profile-'));
  mkdirSync(join(profile, '_plugins'));
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'probe-profile', private: true,
    dependencies: { 'dsh-plugin-pro-tester': 'file:./_plugins/dsh-plugin-pro-tester-0.1.0.tgz' },
    dsh: { profile: { bundles: ['dsh-plugin-pro-tester'] } },
  }));
  const out = execFileSync('node', [join(ROOT, 'scripts/install-profile.mjs')], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, DSH_PROFILE_DIR: profile },
  });
  assert.match(out, /6\/6 同伴插件：\*\*缺 dsh-plugin-status-bar\*\*/, '缺了要说出来（不报错的那种少一块最难查）');
  assert.match(out, /bundles/, '并且给出该怎么装');
});
