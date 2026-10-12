import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import {EMPTY_RUN,} from '../src/pro-tester/domain/run.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { recordEvidence, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { scratchPath } from './helpers/scratch.js';

test('用例与它的跑动结论要熬过落盘+重读（面板刷新后不能退回"未跑"）', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'roundtrip-'));
  writeFileSync(join(repo, 'package.json'), '{"name":"x","private":true}\n');
  const path = scratchPath('roundtrip.json');
  const store = new RunStore(path);
  const run = EMPTY_RUN('run_rt', 'roundtrip', buildScope({ cwd: repo, repo, claim: 'c' }));
  const evidence = recordEvidence(run, { command: 'cd /r && node --test x.mjs', output: '故意失败', exitCode: 1, source: 'case:f_1', cwd: repo });
  const { finding } = recordFinding(run, {
    title: '切换后没有附交接块', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host',
    case: { code: "test('故意失败', () => { assert.equal(1, 2); });", target: 'test/x.test.ts', run: { at: 1, exitCode: 1, evidenceId: evidence.id, command: 'node --test test/x.test.ts' } },
  });
  store.set(run);
  await store.persist();

  const reopened = new RunStore(path);
  await reopened.load(true);
  const reloaded = reopened.current()!.findings.find((item) => item.id === finding.id)!;
  assert.equal(reloaded.case?.code.includes('故意失败'), true, '用例代码要在');
  assert.equal(reloaded.case?.target, 'test/x.test.ts', '落点要在');
  assert.equal(reloaded.case?.run?.evidenceId, evidence.id, '跑动结论要指回证据（否则面板刷新后退回"未跑"）');
  assert.equal(reloaded.case?.run?.exitCode, 1, '结论本身要在（失败 = 抓住现象）');
});