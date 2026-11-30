/**
 * 第一层与第二层改进的专项回归测试：
 * - 探针硬超时与自动 dispose
 * - 证据硬度细分（动态复现 vs 静态只读核查）
 * - 确定性假阳性闸门（文件不存在 / 行号越界，fail-open）+ 同文件相近行号关联
 * - 多语言词法扫描与测试/依赖识别（Python 三引号/# 注释、Go、Rust）+ 未解析语言占比提示
 * - 可选仓库配置（`.pro-tester/config.json`）
 * - `normalizeMeasurement` 拒绝空命令、`writeConfigFlag` 原子写与坏 JSON 留痕
 * - `reuseChildren` 过期/淘汰自动 drain、复核 JSON 捞回、不重复发首轮 prompt
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyCommandStrength, evidenceStrengthOf } from '../src/pro-tester/domain/evidence.js';
import { normalizeMeasurement } from '../src/pro-tester/domain/governance.js';
import { verifyFindingLocation } from '../src/pro-tester/analysis/location-gate.js';
import { loadRepoConfig } from '../src/pro-tester/analysis/repo-config.js';
import { codeMask, countAsserts, countCases, specifiersIn, stripComments } from '../src/pro-tester/analysis/tokenize.js';
import { languageCoverageFactsOf } from '../src/pro-tester/analysis/collect.js';
import { listFilesUnder } from '../src/pro-tester/analysis/fs.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { runOne } from '../src/pro-tester/dispatch/worker.js';
import { cleanupAfterBatch } from '../src/pro-tester/dispatch/cleanup.js';
import { keepChild, REUSE_MAX, clearRoster } from '../src/pro-tester/host/reuse.js';
import { configNumber, configPath, lastConfigReadError, readConfig, writeConfigFlag } from '../src/pro-tester/persistence/config.js';
import { clusterFindings } from '../src/pro-tester/reporting/cluster.js';
import type { Run, Task } from '../src/pro-tester/domain/types.js';

const mkDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

test('证据硬度细分：区分动态复现与只读检索命令', () => {
  assert.equal(classifyCommandStrength('grep -rn "foo" src/'), 'observed');
  assert.equal(classifyCommandStrength('rg -n "bar" src/ | head -n 20'), 'observed');
  assert.equal(classifyCommandStrength('git log -n 5 --oneline'), 'observed');
  assert.equal(classifyCommandStrength('node --test test/foo.test.ts'), 'reproduced');
  assert.equal(classifyCommandStrength('cd repo && npm test'), 'reproduced');
  assert.equal(classifyCommandStrength('pytest tests/test_api.py'), 'reproduced');

  assert.equal(evidenceStrengthOf({ command: 'rg -n foo src/', output: 'src/a.ts:1:foo' }), 'observed');
  assert.equal(evidenceStrengthOf({ command: 'node --test a.test.mjs', output: 'fail 1' }), 'reproduced');
  assert.equal(evidenceStrengthOf({ command: '', output: '' }), 'static');
});

test('normalizeMeasurement 拒绝没有命令的覆盖率记录', () => {
  assert.equal(normalizeMeasurement({ e2e: 80, total: 90, command: '', output: 'ok' }), undefined);
  assert.equal(normalizeMeasurement({ e2e: 80, total: 90, command: '   ', output: 'ok' }), undefined);
  const ok = normalizeMeasurement({ e2e: 80, total: 90, command: 'npm run coverage', output: '80% / 90%' });
  assert.ok(ok);
  assert.equal(ok.command, 'npm run coverage');
});

test('config.ts：原子写、坏 JSON 留痕且拒绝盲目覆盖损坏文件', async () => {
  const { rmSync } = await import('node:fs');
  const path = configPath();
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '{bad-json');
  assert.deepEqual(readConfig(), {});
  assert.ok(lastConfigReadError()?.reason, '坏 JSON 必须留下可读错误原因');

  await assert.rejects(() => writeConfigFlag('autoRunCases', true), /损坏.*拒绝覆写/, '损坏的配置文件禁止直接覆写以防丢失原配置项');
  rmSync(path, { force: true });
  await writeConfigFlag('autoRunCases', true);
  assert.equal(readConfig().autoRunCases, true);
  assert.equal(lastConfigReadError(), undefined);
});

test('确定性假阳性闸门：核验文件存在性、行号越界与范围归属（fail-open）', () => {
  const root = mkDir('loc-gate-');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/a.ts'), 'line1\nline2\nline3\n');

  const ok = verifyFindingLocation(root, 'src/a.ts:2');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.notes, []);

  const missing = verifyFindingLocation(root, 'src/not-found.ts:10');
  assert.equal(missing.ok, false);
  assert.match(missing.notes[0] ?? '', /不存在/);

  const oob = verifyFindingLocation(root, 'src/a.ts:99');
  assert.equal(oob.ok, false);
  assert.match(oob.notes[0] ?? '', /行号越界/);

  const outOfScope = verifyFindingLocation(root, 'src/a.ts:2', new Set([join(root, 'src/other.ts')]));
  assert.equal(outOfScope.ok, false);
  assert.match(outOfScope.notes[0] ?? '', /不在本次测试范围内/);
});

test('同文件相近行号自动关联与聚簇分组', () => {
  const run: Run = EMPTY_RUN('run_nearby', '测试', { paths: [], repo: '/tmp' });
  const f1 = recordFinding(run, {
    title: '问题 A', kind: 'bug', severity: 'major', area: 'src', where: 'src/x.ts:20', cause: 'src/x.ts:20 判反', source: 't1',
  }).finding;
  const f2 = recordFinding(run, {
    title: '问题 B', kind: 'risk', severity: 'minor', area: 'src', where: 'src/x.ts:28', cause: 'src/x.ts:28 缺校验', source: 't2',
  }).finding;
  const f3 = recordFinding(run, {
    title: '远处问题 C', kind: 'risk', severity: 'minor', area: 'src', where: 'src/x.ts:200', cause: 'src/x.ts:200 另一处', source: 't3',
  }).finding;

  assert.deepEqual(f1.relatedFindingIds, [f2.id]);
  assert.deepEqual(f2.relatedFindingIds, [f1.id]);
  assert.equal(f3.relatedFindingIds, undefined);

  const clusters = clusterFindings(run);
  assert.equal(clusters.length, 1);
});

test('多语言词法扫描：Python # 注释与三引号、Go 与 Rust import/测试/断言、未解析语言占比', () => {
  const py = [
    '# import fake_comment_mod',
    'doc = """',
    'import fake_docstring_mod',
    '"""',
    'import real_mod',
  ].join('\n');
  assert.deepEqual(specifiersIn(py, 'app.py'), ['real_mod']);
  assert.doesNotMatch(stripComments(py, 'app.py'), /fake_comment_mod/);

  const go = [
    'package demo',
    'import (',
    '  "fmt"',
    '  "testing"',
    ')',
    'func TestAdd(t *testing.T) {',
    '  t.Errorf("boom")',
    '}',
  ].join('\n');
  assert.deepEqual(specifiersIn(go, 'demo_test.go').sort(), ['fmt', 'testing']);
  assert.equal(countCases(codeMask(go, 'demo_test.go')), 1);
  assert.equal(countAsserts(codeMask(go, 'demo_test.go')), 1);

  const rs = [
    'use crate::core::engine;',
    'mod helper;',
    "fn borrow<'a>(s: &'a str) -> &'a str { s }",
    '#[test]',
    'fn it_works() {',
    '  assert_eq!(1 + 1, 2);',
    '}',
  ].join('\n');
  assert.deepEqual(specifiersIn(rs, 'lib.rs').sort(), ['crate::core::engine', 'helper']);
  assert.equal(countCases(codeMask(rs, 'lib.rs')), 1);
  assert.equal(countAsserts(codeMask(rs, 'lib.rs')), 1);

  const langFacts = languageCoverageFactsOf([{ root: '/r', repoRoot: '/r', files: ['/r/a.ts', '/r/b.java', '/r/c.swift'] }]);
  assert.equal(langFacts.length, 1);
  assert.match(langFacts[0]!.output, /67%/);
  assert.match(langFacts[0]!.output, /\.java: 1/);
});

test('仓库级配置 .pro-tester/config.json 生效（ignoreDirs 与数值解析）', () => {
  const root = mkDir('repo-cfg-');
  mkdirSync(join(root, '.pro-tester'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'vendor_gen'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"name":"demo"}');
  writeFileSync(join(root, 'src/ok.ts'), 'export const ok = 1;\n');
  writeFileSync(join(root, 'vendor_gen/skip.ts'), 'export const skip = 1;\n');
  writeFileSync(join(root, '.pro-tester/config.json'), JSON.stringify({
    ignoreDirs: ['vendor_gen'],
    maxFileLines: 300,
    duplicateMinLines: 5,
    defaultStrategies: ['behavior', 'security'],
    testRunner: 'pnpm vitest run {target}',
    probeTimeoutMs: 60000,
    probeIdleTimeoutMs: 30000,
  }));

  const loaded = loadRepoConfig(root);
  assert.equal(loaded.exists, true);
  assert.equal(loaded.config.maxFileLines, 300);
  assert.equal(loaded.config.duplicateMinLines, 5);
  assert.deepEqual(loaded.config.defaultStrategies, ['behavior', 'security']);
  assert.equal(loaded.config.probeTimeoutMs, 60000);
  assert.equal(loaded.config.probeIdleTimeoutMs, 30000);

  const files = listFilesUnder(root);
  assert.ok(files.some((f) => f.endsWith('src/ok.ts')));
  assert.ok(!files.some((f) => f.includes('vendor_gen')));
});

test('常规一次性探针硬超时：自动 dispose 并标记失败', async () => {
  const run: Run = EMPTY_RUN('run_timeout_test', '超时测试', { paths: [], repo: '/tmp' });
  const task: Task = { id: 't_1', label: '安全', area: 'src', prompt: 'check', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run.tasks.push(task);

  let disposed = false;
  await runOne(
    {
      run,
      parent: {},
      signal: new AbortController().signal,
      probeTimeoutMs: 40,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => ({
          id: 'child-hang',
          result: new Promise(() => undefined), // 永不返回
          dispose: async () => { disposed = true; },
        }),
      },
      mutate: async (change) => change(run),
    },
    task,
    'spawn',
  );

  assert.equal(disposed, true, '超时后必须自动 dispose 子代理');
  assert.equal(task.state, 'failed');
  assert.match(task.error ?? '', /超时/);
});

test('reuseChildren 名册超上限淘汰时自动 drain 释放常驻席位', () => {
  const drained: string[] = [];
  const fakeService = {
    drainContinuableChildren: async (_parent: unknown, ids: string[]) => { drained.push(...ids); },
  };
  const sid = 'sess-drain-test';
  clearRoster(sid);
  for (let i = 0; i <= REUSE_MAX; i += 1) {
    keepChild(sid, `k_${i}`, `child_${i}`, { id: 'p' }, fakeService);
  }
  assert.equal(drained.length, 1, '超出 REUSE_MAX 时应自动 drain 最旧的常驻子代理');
  clearRoster(sid);
});

test('双层超时：活跃探针持续心跳不被空闲超时误杀，真卡死探针按空闲超时早杀', async () => {
  // 1) 活跃探针：idle=35ms，total=200ms，每 15ms 心跳一次，80ms 后正常完成 → 必须 ok
  const run1: Run = EMPTY_RUN('run_alive', '活跃探针', { paths: [], repo: '/tmp' });
  const t1: Task = { id: 't_alive', label: '架构', area: 'src', prompt: 'p', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run1.tasks.push(t1);
  let unsubscribed = false;
  await runOne(
    {
      run: run1,
      parent: {},
      signal: new AbortController().signal,
      probeTimeoutMs: 250,
      probeIdleTimeoutMs: 40,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => {
          let beat: (() => void) | undefined;
          const timer = setInterval(() => beat?.(), 15);
          return {
            id: 'child-alive',
            watchActivity: (cb) => {
              beat = cb;
              return () => { unsubscribed = true; clearInterval(timer); };
            },
            result: new Promise((resolve) => setTimeout(() => resolve({ structured: { summary: '活过空闲期', commandsRun: [], findings: [] }, stopReason: 'completed' }), 95)),
            dispose: async () => { clearInterval(timer); },
          };
        },
      },
      mutate: async (change) => change(run1),
    },
    t1,
    'spawn',
  );
  assert.equal(t1.state, 'ok', `持续活跃的探针不该被空闲超时误杀：${t1.error ?? ''}`);
  assert.equal(unsubscribed, true, '结束后必须退订活动监听');

  // 2) 卡死探针：idle=35ms，total=500ms，没有任何事件 → 在 ~35ms 触发无响应空闲超时
  const run2: Run = EMPTY_RUN('run_idle', '卡死探针', { paths: [], repo: '/tmp' });
  const t2: Task = { id: 't_idle', label: '安全', area: 'src', prompt: 'p', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run2.tasks.push(t2);
  let disposed = false;
  const startedAt = Date.now();
  await runOne(
    {
      run: run2,
      parent: {},
      signal: new AbortController().signal,
      probeTimeoutMs: 500,
      probeIdleTimeoutMs: 35,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => ({
          id: 'child-stalled',
          watchActivity: () => () => undefined,
          result: new Promise(() => undefined),
          dispose: async () => { disposed = true; },
        }),
      },
      mutate: async (change) => change(run2),
    },
    t2,
    'spawn',
  );
  const elapsed = Date.now() - startedAt;
  assert.equal(disposed, true);
  assert.equal(t2.state, 'failed');
  assert.match(t2.error ?? '', /无响应超时/);
  assert.ok(elapsed < 350, `应按空闲超时提前终止，实际耗时 ${elapsed}ms`);
});

test('超时前抢救交付文件：探针已写出合法结果文件但未及时收尾 → 抢救为 ok 不白跑', async () => {
  const run: Run = EMPTY_RUN('run_salvage', '超时抢救', { paths: [], repo: '/tmp' });
  const task: Task = {
    id: 't_salvage',
    label: '契约',
    area: 'src',
    prompt: 'p',
    provider: 'spawn',
    state: 'queued',
    startedAt: Date.now(),
    commandsRun: 0,
    findingIds: [],
    evidenceIds: [],
    resultFilePath: '/tmp/.pro-tester/results/run_salvage/probe-1.json',
  };
  run.tasks.push(task);

  await runOne(
    {
      run,
      parent: {},
      signal: new AbortController().signal,
      probeTimeoutMs: 35,
      webRecipe: () => '',
      readResultFile: async () => ({
        ok: true,
        path: '/tmp/.pro-tester/results/run_salvage/probe-1.json',
        text: JSON.stringify({
          summary: '盘上已写好',
          commandsRun: [{ command: 'node --test a.mjs', exitCode: 1, output: 'fail' }],
          findings: [{ title: '已抢救发现', kind: 'bug', severity: 'major', area: 'src', cause: 'a.ts:1 缺校验', evidenceIndex: 0 }],
        }),
      }),
      subagents: {
        list: () => ['spawn'],
        start: async () => ({ id: 'child-slow-finish', result: new Promise(() => undefined), dispose: async () => undefined }),
      },
      mutate: async (change) => change(run),
    },
    task,
    'spawn',
  );

  assert.equal(task.state, 'ok', `盘上已有合法交付文件应抢救为 ok（实际 ${task.state}：${task.error ?? ''}）`);
  assert.equal(task.findingIds.length, 1);
  assert.ok(run.events.some((ev) => ev.message.includes('抢救回收结果')));
});

test('收尾清理：只清成功探针的子会话，失败探针保留子会话与草稿目录供排查', async () => {
  const run: Run = EMPTY_RUN('run_clean_partial', '部分失败', { paths: [], repo: '/tmp/repo' });
  const okTask: Task = { id: 't_ok', label: '成功', area: 'a', prompt: 'p', provider: 'spawn', state: 'ok', startedAt: 1, commandsRun: 1, findingIds: [], evidenceIds: [], childId: 'child-ok' };
  const failTask: Task = { id: 't_fail', label: '失败', area: 'b', prompt: 'p', provider: 'spawn', state: 'failed', startedAt: 1, commandsRun: 0, findingIds: [], evidenceIds: [], childId: 'child-fail' };
  run.tasks.push(okTask, failTask);

  const requests: { probeSessionIds?: string[]; resultFiles?: boolean }[] = [];
  await cleanupAfterBatch(
    {
      run,
      parent: {},
      signal: new AbortController().signal,
      webRecipe: () => '',
      subagents: undefined,
      mutate: async (change) => change(run),
      cleanup: async (req) => {
        requests.push({ probeSessionIds: req.probeSessionIds, resultFiles: req.resultFiles });
        return { removed: [], removedSessions: [], bytes: 0, errors: [], skipped: [] };
      },
    },
    run,
    [okTask, failTask],
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]?.probeSessionIds, ['child-ok'], '只清成功探针会话，保留失败探针现场');
  assert.equal(requests[0]?.resultFiles, false, '本批有失败任务时不删 results 草稿目录');
});

test('configNumber：支持环境变量与全局配置读取超时数值', () => {
  const prev = process.env.DSH_PRO_TESTER_PROBE_TIMEOUT_MS;
  try {
    process.env.DSH_PRO_TESTER_PROBE_TIMEOUT_MS = '900000';
    assert.equal(configNumber('DSH_PRO_TESTER_PROBE_TIMEOUT_MS', 'probeTimeoutMs', { min: 10_000, max: 3_600_000 }), 900000);
    process.env.DSH_PRO_TESTER_PROBE_TIMEOUT_MS = '5';
    assert.equal(configNumber('DSH_PRO_TESTER_PROBE_TIMEOUT_MS', 'probeTimeoutMs', { min: 10_000, max: 3_600_000 }), undefined, '越界值应忽略');
  } finally {
    if (prev === undefined) delete process.env.DSH_PRO_TESTER_PROBE_TIMEOUT_MS;
    else process.env.DSH_PRO_TESTER_PROBE_TIMEOUT_MS = prev;
  }
});

test('瞬态座席离线（MESH_SEAT_OFFLINE）：自动退避重试恢复；持续离线时亮出真实错误而非"没按契约交回"', async () => {
  // 1) 第 1 次 MESH_SEAT_OFFLINE，第 2 次恢复成功
  const run1: Run = EMPTY_RUN('run_retry_ok', '瞬态重试恢复', { paths: [], repo: '/tmp' });
  const t1: Task = { id: 't_r1', label: '架构', area: 'src', prompt: 'p', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run1.tasks.push(t1);
  let starts1 = 0;
  let disposed1 = 0;
  await runOne(
    {
      run: run1,
      parent: {},
      signal: new AbortController().signal,
      transientRetryDelayMs: 5,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => {
          starts1 += 1;
          const cur = starts1;
          return {
            id: `child-retry-${cur}`,
            watchActivity: (_beat, onError) => {
              if (cur === 1) queueMicrotask(() => onError?.({ message: '已匹配座席当前离线或停用，请在供给面板查看状态', code: 'MESH_SEAT_OFFLINE' }));
              return () => undefined;
            },
            result: cur === 1
              ? new Promise((resolve) => setTimeout(() => resolve({ output: [], stopReason: 'error' }), 5))
              : Promise.resolve({ structured: { summary: '重连后跑通', commandsRun: [], findings: [] }, stopReason: 'completed' }),
            dispose: async () => { disposed1 += 1; },
          };
        },
      },
      mutate: async (change) => change(run1),
    },
    t1,
    'spawn',
  );
  assert.equal(starts1, 2, '瞬态座席离线必须触发重试');
  assert.equal(disposed1, 2, '每次子代理结束都必须 dispose');
  assert.equal(t1.state, 'ok');
  assert.ok(run1.events.some((ev) => ev.message.includes('瞬态通道异常') && ev.message.includes('自动重试')));

  // 2) 持续离线：重试耗尽后直接亮出底层错误码与消息
  const run2: Run = EMPTY_RUN('run_retry_fail', '持续离线', { paths: [], repo: '/tmp' });
  const t2: Task = { id: 't_r2', label: '模式', area: 'src', prompt: 'p', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run2.tasks.push(t2);
  let starts2 = 0;
  await runOne(
    {
      run: run2,
      parent: {},
      signal: new AbortController().signal,
      transientRetryDelayMs: 5,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => {
          starts2 += 1;
          return {
            id: `child-offline-${starts2}`,
            watchActivity: (_beat, onError) => {
              queueMicrotask(() => onError?.({ message: '已匹配座席当前离线或停用，请在供给面板查看状态', code: 'MESH_SEAT_OFFLINE' }));
              return () => undefined;
            },
            result: new Promise((resolve) => setTimeout(() => resolve({ output: [], stopReason: 'error' }), 5)),
            dispose: async () => undefined,
          };
        },
      },
      mutate: async (change) => change(run2),
    },
    t2,
    'spawn',
  );
  assert.equal(starts2, 3, '首次 + 2 次自动重试共 3 次');
  assert.equal(t2.state, 'failed');
  assert.match(t2.error ?? '', /已匹配座席当前离线或停用/);
  assert.match(t2.error ?? '', /MESH_SEAT_OFFLINE/);
  assert.doesNotMatch(t2.error ?? '', /没有按契约回结构化结果/);
});

test('用户停止（stopReason=aborted）：结算为 aborted 而非 failed', async () => {
  const run: Run = EMPTY_RUN('run_abort', '停止测试', { paths: [], repo: '/tmp' });
  const task: Task = { id: 't_ab', label: '安全', area: 'src', prompt: 'p', provider: 'spawn', state: 'queued', startedAt: Date.now(), commandsRun: 0, findingIds: [], evidenceIds: [] };
  run.tasks.push(task);
  await runOne(
    {
      run,
      parent: {},
      signal: new AbortController().signal,
      webRecipe: () => '',
      subagents: {
        list: () => ['spawn'],
        start: async () => ({ id: 'child-aborted', result: Promise.resolve({ output: [], stopReason: 'aborted' }), dispose: async () => undefined }),
      },
      mutate: async (change) => change(run),
    },
    task,
    'spawn',
  );
  assert.equal(task.state, 'aborted');
  assert.equal(task.error, '任务已中止');
});
