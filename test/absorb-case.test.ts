/**
 * 回收探针回传的**用例**：`case` 那一块要真的收下来（不是"探针写了就写了"）。
 *
 * 真发现：契约里早就有 `case`，`absorb` 却把它丢了——探针老老实实写了可执行的用例代码，
 * 面板上那条发现仍然是"只有一句话"，报告里也进不了"可运行"的统计。用户看到的是"说了能跑却没有"。
 * 这里同时钉住另一半：**收下用例不等于已验证**（等级只由证据决定），以及半成品要丢掉。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startTask } from '../src/pro-tester/persistence/mutations.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { absorbChildResult } from '../src/pro-tester/dispatch/absorb.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

const TASK = { id: 't_1', label: 'A', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };
const CODE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('加法', () => { assert.equal(add(1, 2), 3); });\n";

test('探针回传的用例收得下来：代码 / 落点 / 跑它的命令三样都在', () => {
  const run = createRun('回收用例', { paths: [] });
  run.tasks.push({ ...TASK });
  absorbChildResult(run, { ...TASK }, {
    summary: 'A',
    commandsRun: [{ command: 'node --test test/math.test.ts', output: '1 failing', exitCode: 1 }],
    findings: [
      {
        title: '加法坏了',
        kind: 'bug',
        severity: 'major',
        area: 'math',
        cause: 'math.ts:1 写错',
        evidenceIndex: 0,
        case: { code: CODE, target: 'test/math.test.ts', command: 'node --test test/math.test.ts' },
      },
    ],
  });
  const saved = run.findings[0];
  assert.ok(saved?.case, '用例必须落在发现里，否则面板没有可点的按钮');
  assert.equal(saved.case.code, CODE);
  assert.equal(saved.case.target, 'test/math.test.ts');
  assert.equal(saved.case.command, 'node --test test/math.test.ts');
});

test('收下用例 ≠ 已验证：等级仍然只由证据决定（用例是给复核用的入口）', () => {
  const run = createRun('用例不升级', { paths: [] });
  run.tasks.push({ ...TASK });
  absorbChildResult(run, { ...TASK }, {
    summary: 'A',
    commandsRun: [],
    findings: [{ title: '读代码觉得有问题', kind: 'risk', severity: 'minor', area: 'a', cause: 'c', case: { code: CODE } }],
  });
  assert.ok(run.findings[0]?.case, '用例收下来了');
  assert.equal(run.findings[0]?.evidenceLevel, 'static', '没有证据就只能记"仅静态"——用例不是证据');
});

test('半成品丢掉：空对象 / 只有 target 没代码，不许在面板上画一个点了没反应的按钮', () => {
  const run = createRun('半成品', { paths: [] });
  run.tasks.push({ ...TASK });
  absorbChildResult(run, { ...TASK }, {
    summary: 'A',
    commandsRun: [],
    findings: [
      { title: '空气用例', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', case: {} },
      { title: '只有落点', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', case: { target: 'test/x.test.ts' } },
    ],
  });
  assert.equal(run.findings[0]?.case, undefined, '空对象不算用例');
  assert.equal(run.findings[1]?.case?.code, '', '只有落点也要如实落成"没有代码"（面板据此标出来）');
  assert.equal(run.findings[1]?.case?.target, 'test/x.test.ts');
});

test('探针 structured 里带的 case 要落进那条发现（面板/报告/跑用例都读它）', () => {
  const run = EMPTY_RUN('run_absorb', '探针用例', buildScope({ cwd: '/tmp', paths: ['src'], claim: 'c' }));
  const task = startTask(run, { label: '实现探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'implementation', strategyLabel: '实现错误' });
  absorbChildResult(run, task, {
    summary: 'ok',
    commandsRun: [{ command: 'node probe.mjs', output: 'broken', exitCode: 1 }],
    findings: [
      {
        title: '重试次数不对', kind: 'implementation', severity: 'major', area: 'retry', where: 'retry.ts:20', cause: '循环写成 <=',
        evidenceIndex: 0,
        case: { code: "test('重试三次', () => { assert.equal(retries(), 3); });", target: 'test/retry.test.ts' },
      },
    ],
  });
  const finding = run.findings[0]!;
  assert.equal(finding.case?.code?.includes('重试三次'), true, '探针给的用例不能在这一层被丢掉');
  assert.equal(finding.case?.target, 'test/retry.test.ts', '落点也要原样收下');
});
