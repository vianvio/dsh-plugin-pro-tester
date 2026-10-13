import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';

// 正确行为：报告里有被测仓库的代码片段与命令输出，权限应当与插件自己的状态文件同档
// （persistence/run-journal.ts:166 用 writeFileAtomic(..., { mode: 0o600, dirMode: 0o700 })）。
test('报告文件与目录的权限：与插件自己的状态同档（0600 / 0700）', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sec-mode-'));
  const run = { id: 'r_mode0001', scope: { repo: cwd, paths: [], targets: [] } };
  const written = await reportFileIo.write({ run, markdown: '# 报告\n', cwd } as never);
  const fileMode = statSync(written.path).mode & 0o777;
  const dirMode = statSync(join(cwd, '.pro-tester', 'reports')).mode & 0o777;
  assert.equal(fileMode.toString(8), '600', `报告文件权限是 ${fileMode.toString(8)}（同机其他用户可读）`);
  assert.equal(dirMode.toString(8), '700', `报告目录权限是 ${dirMode.toString(8)}`);
});
