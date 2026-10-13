import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';

// 正确行为：报告落点由**范围根**决定，而范围根是外部数据（`tester_run.repo` / 面板 body.cwd）。
// 它必须先是一个**存在的目录**才配当落点——凭空 mkdir -p 出一串目录、把报告写到工作区外面，
// 是"数据决定路径去哪"（domain/report-file.ts:33 那条白名单只挡住了 run id）。
test('报告落点：范围根不存在时必须拒绝，不许凭空建目录写到工作区外', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sec-report-cwd-'));
  const outside = join(cwd, '..', `sec-report-outside-${process.pid}`);
  rmSync(outside, { recursive: true, force: true });
  const run = { id: 'r_deadbeef', scope: { repo: outside, paths: [], targets: [] } };
  await assert.rejects(
    () => reportFileIo.write({ run, markdown: '# 报告\n', cwd } as never),
    /不存在|不是目录/,
    '范围根不存在时应当如实拒绝（而不是把它建出来）',
  );
  assert.equal(existsSync(resolve(outside)), false, `工作区外被建出了目录：${resolve(outside)}`);
});
