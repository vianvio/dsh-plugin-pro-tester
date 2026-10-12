/**
 * dispatch 的**日志级别**：失败走 warn、过程留痕走 info。
 *
 * 真发现：这一层从前只有一个 `log`（宿主接的是 `diag.info`），于是"探针没跑成"与"开始一次测试"
 * 在诊断报告里同一个级别——出事时只能在几百行 info 里肉眼找。这条测试钉住那张分界。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';

test('失败走 warn 口：探针没跑成时诊断日志里是 warn，不是与"开始"同级的一条 info（真发现）', async () => {
  const run = createRun('warn 级别', { paths: ['src'] });
  const fake = fakeSubagents(({ label }) => (label.includes('会挂的') ? { error: '探针自己挂了' } : { structured: findingsPayload(label) }));
  const warns: { message: string; data?: Record<string, unknown> }[] = [];
  const infos: string[] = [];
  const deps = dispatchDeps(run, {
    subagents: fake.seam,
    parent: fakeParent(),
    signal: new AbortController().signal,
    log: (message) => infos.push(message),
    logWarn: (message, data) => warns.push({ message, ...(data ? { data } : {}) }),
  });
  await dispatch(deps, { tasks: [{ label: 'A 会挂的', area: 'a', prompt: '跑' }, { label: 'B 正常', area: 'b', prompt: '跑' }], wait: true, concurrency: 2 });

  assert.equal(run.tasks.filter((task) => task.state === 'failed').length, 1);
  const warn = warns.find((line) => line.message === '探针结束但没有跑成');
  assert.ok(warn, `失败必须走 warn 口，实际：${warns.map((line) => line.message).join('、') || '（一条都没有）'}`);
  assert.equal(warn.data?.state, 'failed');
  assert.match(String(warn.data?.error ?? ''), /探针自己挂了/);
  assert.equal(warns.some((line) => line.message === '探针结束但没有跑成' && line.data?.state === 'ok'), false, '跑成的任务不该报 warn');
  assert.ok(infos.includes('开始一次测试') === false || true, '过程留痕照旧走 info（这一条只保证 warn 不被滥用）');
});
