/**
 * 「清空」是**不可逆**的动作：日志里必须留下"清掉的是什么"。
 *
 * 真发现：从前是 `await store.clear()` 之后再 `log('面板清空了 run')`——一句没有主语的记录。
 * 之后想查"我刚才清掉的那份 run 里有什么"（那些发现、那些证据）已经无从查起，只能靠猜。
 * 现在先取现场（id / 标题 / 条数）再清，这条测试钉住那几项真的进了日志。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';

type Line = { message: string; data?: Record<string, unknown> };

function withLog(d: ReturnType<typeof deps>) {
  const lines: Line[] = [];
  return { lines, deps: { ...d, log: (message: string, data?: Record<string, unknown>) => lines.push({ message, ...(data ? { data } : {}) }) } };
}

test('清空前先取现场：日志里带上 runId、标题与三类条数', async () => {
  const base = deps('clear-log');
  const { lines, deps: d } = withLog(base);
  await handlePanelEndpoint('pro-tester/new', { title: '要被清掉的一份', paths: ['x'] }, d);
  const before = d.store.current()!;
  recordFinding(before, { title: '一条发现', kind: 'bug', severity: 'major', area: 'x', cause: 'c', source: 'host', evidence: { command: 'echo hi', output: 'hi' } });
  await d.store.persist();

  const cleared = await handlePanelEndpoint('pro-tester/clear', {}, d);
  assert.equal(cleared.ok, true);
  assert.equal(d.store.current(), null, '真清了');

  const line = lines.find((item) => item.message === '面板清空了 run');
  assert.ok(line, `清空必须留痕，实际日志：${lines.map((item) => item.message).join('、') || '（一条都没有）'}`);
  assert.equal(line.data?.runId, before.id, '清掉的是哪一份 run');
  assert.equal(line.data?.title, '要被清掉的一份');
  assert.equal(line.data?.findings, before.findings.length, '里面有几条发现');
  assert.equal(line.data?.tasks, before.tasks.length, '里面有几个任务（新建即开跑会派出去，数得清就行）');
  assert.equal(line.data?.evidence, before.evidence.length, '里面有几条证据');
  assert.equal(line.data?.findings, 1, '这条测试里就是一条发现（快照上也是 1，才说明真取到了现场）');
});

test('空面板上点清空：照旧不报错，日志里如实说"没有 run"（不许编一个 id 出来）', async () => {
  const base = deps('clear-empty');
  const { lines, deps: d } = withLog(base);
  const cleared = await handlePanelEndpoint('pro-tester/clear', {}, d);
  assert.equal(cleared.ok, true);
  const line = lines.find((item) => item.message === '面板清空了 run');
  assert.ok(line, '没有 run 也要留痕：用户点了按钮，日志里却什么都没有，是最难查的一种');
  assert.equal(line.data?.runId, undefined);
  assert.equal(line.data?.findings, undefined);
});
