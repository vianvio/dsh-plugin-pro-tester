/**
 * 回收子代理的结构化结果（`absorb.ts`）：**等级与证据的对应关系在这里定死**。
 *
 * 单独一个文件：这一层的错法都很安静——下标错一格、空记录被跳过、指了不存在的证据，
 * 结果都是"明明跑过的发现被记成仅静态"，界面上看不出来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { absorbChildResult } from '../src/pro-tester/dispatch/absorb.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

test('归档时的空记录不许把 evidenceIndex 顶偏', () => {
  // 真事故：commandsRun 里混了一条空占位，归档时被跳过，下标却按**归档后**的顺序取 → 指对了证据也被降级成"仅静态"。
  const run = createRun('空记录', { paths: [] });
  const task = { id: 't_1', label: 'A', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };
  run.tasks.push(task);
  absorbChildResult(run, task, {
    summary: 'A',
    commandsRun: [{ command: '', output: '' }, { command: 'echo real', output: 'real' }],
    findings: [{ title: 'A：指第 2 条命令', kind: 'bug', severity: 'major', area: 'a', cause: 'c', evidenceIndex: 1 }],
  });
  assert.equal(run.findings[0]?.evidenceLevel, 'verified', '下标对着原始序号，不是归档后的顺序');
  assert.equal(run.evidence.length, 1, '空记录不归档：证据里只有那条真命令');
});

test('自报的命令条数只数真命令：空占位不许把报告的「累计执行 N 条命令」抬上去', async () => {
  // 真事故：`task.commandsRun = commands.length` 把 10 条空占位算成 10 条命令，
  // 报告抬头写"累计执行 10 条命令"，证据附录里 0 条——数字与证据对不上，别人没法复算。
  const { renderReport } = await import('../src/pro-tester/reporting/markdown.js');
  const run = createRun('命令计数', { paths: [] });
  const task = { id: 't_1', label: 'A', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };
  run.tasks.push(task);
  absorbChildResult(run, task, {
    summary: 'A',
    commandsRun: Array.from({ length: 10 }, () => ({ command: '', output: '' })),
    findings: [],
  });
  assert.equal(task.commandsRun, 0, '10 条空占位一条都不算命令');
  assert.equal(run.evidence.length, 0, '空记录不归档');
  assert.match(renderReport(run, { generatedAt: 0 }), /累计执行 0 条命令/, '报告抬头必须与证据一致');
});
