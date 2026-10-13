import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { reportPathOf } from '../src/pro-tester/domain/report-file.js';
import { reportDirOf } from '../src/pro-tester/host/report-io.js';

test('报告落点的「范围根」判据只有一份：domain 那份与 IO 那份必须给出同一个绝对路径', () => {
  const run = { id: 'r_abc123', scope: { repo: '/repo/app' } };
  const fromDomain = reportPathOf(run.scope.repo, run.id);
  const fromIo = resolve(reportDirOf(run, '/session/cwd'), reportPathOf(undefined, run.id));
  assert.equal(fromIo, fromDomain, '两条判据分叉了：写盘走 IO 那份，测试与文档读的是 domain 那份');
});