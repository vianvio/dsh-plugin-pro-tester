import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';

// 正确行为：被测仓库是**不可信内容**（`git` 能携带符号链接）。范围根下的 `.pro-tester/reports` 是链接时，
// 报告不该跟着链接写到仓库外面去（写文件要 `O_NOFOLLOW` / 先 `lstat` 判目录）。
test('报告目录是符号链接时：不许跟着链接把报告写到仓库外', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sec-sym-root-'));
  const victim = mkdtempSync(join(tmpdir(), 'sec-sym-victim-'));
  mkdirSync(join(root, '.pro-tester'), { recursive: true });
  symlinkSync(victim, join(root, '.pro-tester', 'reports'));
  const run = { id: 'r_sym00001', scope: { repo: root, paths: [], targets: [] } };
  try {
    await reportFileIo.write({ run, markdown: '# 报告\n', cwd: root } as never);
  } catch {
    // 如实拒绝也算对：这条路径本来就不该写。
  }
  assert.equal(existsSync(join(victim, 'r_sym00001.md')), false, `报告被链接顶到了仓库外：${victim}`);
  rmSync(victim, { recursive: true, force: true });
});
