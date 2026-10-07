/**
 * 子代理 dispose 失败必须留痕：它是 dispatch 层第二处"零留痕的异常"（真发现 f_4a29193f）。
 *
 * 复核者实测过：同一文件里别的失败都走 `deps.log`，唯独 `child.dispose()` 的 catch 是注释-only——
 * 注入 dispose 抛错时 deps.log 收到 0 条。子会话没被释放可能是资源泄漏的线索，不能无声吞掉。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { fakeParent, findingsPayload } from './helpers/subagents.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

test('子代理 dispose 失败：如实留一行日志（含 taskId 与原始错误）', async () => {
  const run = createRun('dispose 留痕', { paths: ['src'], repo: '/tmp/repo' });
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const seam = {
    list: () => ['spawn'],
    start: async () => ({
      id: 'child-1',
      result: Promise.resolve({ structured: findingsPayload('架构：分层与依赖') }),
      dispose: async () => {
        throw new Error('driver dispose boom');
      },
    }),
  };
  const result = await dispatch(
    dispatchDeps(run, { subagents: seam as never, parent: fakeParent(), log: (message, data) => logs.push({ message, data }) }),
    { strategies: ['architecture'], wait: true },
  );
  assert.equal(result.started.length, 1, '探针本身照常跑完（dispose 失败不该影响回收结果）');
  const line = logs.find((entry) => /dispose 失败/.test(entry.message));
  assert.ok(line, `dispose 失败要留痕，实际日志：${JSON.stringify(logs)}`);
  assert.match(String(line!.data?.error), /driver dispose boom/, '原始错误要带上');
  assert.ok(String(line!.data?.taskId ?? '').startsWith('t_'), 'taskId 要能对上是哪条任务');
});
