import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { startTask } from '../src/pro-tester/persistence/mutations.js';
import { absorbChildResult } from '../src/pro-tester/dispatch/absorb.js';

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