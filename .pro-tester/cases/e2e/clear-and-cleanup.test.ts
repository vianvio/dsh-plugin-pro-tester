// @purpose 端到端场景 sc_clear：批尾自动清理仅收临时目录/草稿/成功探针会话，清空端点连报告与野生残留一并收净且严保受管正式套件
// @scenario sc_clear
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/clear-and-cleanup.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { cleanupProbeArtifacts } from '../../../src/pro-tester/host/temp-clean.js';
import { cleanupAfterBatch } from '../../../src/pro-tester/dispatch/cleanup.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { createRun } from '../../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { writeConfigFlag } from '../../../src/pro-tester/persistence/config.js';

function prepareWorkspace(runId: string) {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-clear-'));
  const dshHome = mkdtempSync(join(tmpdir(), 'e2e-dsh-'));
  mkdirSync(join(repo, '.pro-tester', 'results', runId), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'tmp', runId), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'cases', 'unit'), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'reports'), { recursive: true });
  writeFileSync(join(repo, '.pro-tester', 'results', runId, 'p1.json'), '{"findings":[]}');
  writeFileSync(join(repo, '.pro-tester', 'tmp', runId, 'f_1.test.mjs'), '// tmp');
  writeFileSync(join(repo, '.pro-tester', 'cases', 'unit', 'keep.test.ts'), '// @purpose 保留正式单测\n');
  writeFileSync(join(repo, '.pro-tester', 'governance.json'), '{"scenarios":[]}\n');
  writeFileSync(join(repo, '.pro-tester', 'reports', `${runId}.md`), '# report\n');
  writeFileSync(join(repo, '.pro-tester', 'wild-scratch.mjs'), '// wild');
  mkdirSync(join(dshHome, 'sessions', 'ws', 'child-ok'), { recursive: true });
  writeFileSync(join(dshHome, 'sessions', 'ws', 'child-ok', 's.jsonl'), 'ok');
  mkdirSync(join(dshHome, 'sessions', 'ws', 'child-fail'), { recursive: true });
  writeFileSync(join(dshHome, 'sessions', 'ws', 'child-fail', 's.jsonl'), 'fail');
  return { repo, dshHome };
}

test('sc_clear：批尾收尾仅清成功探针会话与草稿，保留报告、tmp 用例与正式 cases/ 套件', async () => {
  const run = createRun('批尾清理', { paths: ['src'] });
  const { repo, dshHome } = prepareWorkspace(run.id);
  run.scope.repo = repo;
  run.tasks.push(
    { id: 't1', label: 'ok', area: 'a', prompt: 'p', provider: 'spawn', state: 'ok', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 1, childId: 'child-ok' } as never,
    { id: 't2', label: 'fail', area: 'b', prompt: 'p', provider: 'spawn', state: 'failed', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 0, childId: 'child-fail' } as never,
  );
  process.env.DSH_HOME = dshHome;
  try {
    await cleanupAfterBatch(
      {
        run,
        cleanup: cleanupProbeArtifacts,
        log: () => undefined,
        mutate: async <T>(fn: (r: typeof run) => T) => fn(run),
      } as never,
      run,
      run.tasks,
    );
    assert.equal(existsSync(join(dshHome, 'sessions', 'ws', 'child-ok')), false, '成功探针会话应清掉');
    assert.equal(existsSync(join(dshHome, 'sessions', 'ws', 'child-fail')), true, '失败探针会话应保留供排查');
    assert.equal(existsSync(join(repo, '.pro-tester', 'reports', `${run.id}.md`)), true, '批尾绝不删报告');
    assert.equal(existsSync(join(repo, '.pro-tester', 'cases', 'unit', 'keep.test.ts')), true, '正式套件严保');
  } finally {
    delete process.env.DSH_HOME;
  }
});

test('sc_clear：面板「清空」清掉草稿/tmp/报告/野生残留，但绝不伤 .pro-tester/cases/ 与 governance.json', async () => {
  const store = new RunStore(scratchPath(`e2e-clear-${Date.now()}.json`));
  const run = createRun('清空', { paths: ['src'] });
  const { repo, dshHome } = prepareWorkspace(run.id);
  run.scope.repo = repo;
  store.set(run);
  process.env.DSH_HOME = dshHome;
  try {
    const reply = await handlePanelEndpoint('pro-tester/clear', {}, {
      storeFor: () => store,
      cleanup: cleanupProbeArtifacts,
      sessionCwd: () => repo,
      log: () => undefined,
    } as never);
    assert.equal(reply.ok, true);
    assert.equal(store.current(), null);
    assert.equal(existsSync(join(repo, '.pro-tester', 'tmp', run.id)), false);
    assert.equal(existsSync(join(repo, '.pro-tester', 'reports')), false);
    assert.equal(existsSync(join(repo, '.pro-tester', 'wild-scratch.mjs')), false);
    assert.equal(existsSync(join(repo, '.pro-tester', 'cases', 'unit', 'keep.test.ts')), true, '清空绝不能误删正式受管套件');
    assert.equal(existsSync(join(repo, '.pro-tester', 'governance.json')), true, '清空绝不能误删治理基线');
  } finally {
    delete process.env.DSH_HOME;
  }
});

test('sc_clear：config.json 的 keepTemp 开关生效，开启后跳过临时文件删除并记录跳过原因', async () => {
  const run = createRun('保留开关', { paths: ['src'] });
  const { repo } = prepareWorkspace(run.id);
  await writeConfigFlag('keepTemp', true);
  try {
    const report = await cleanupProbeArtifacts({ runId: run.id, scopeRepo: repo, caseFiles: true });
    assert.ok(report.skipped.some((s) => s.includes('keepTemp')));
    assert.equal(existsSync(join(repo, '.pro-tester', 'tmp', run.id, 'f_1.test.mjs')), true);
  } finally {
    await writeConfigFlag('keepTemp', false);
  }
});
