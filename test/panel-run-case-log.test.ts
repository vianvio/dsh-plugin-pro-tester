/**
 * 「跑用例失败」这条日志：**级别与业务 id 必须在同一行上**。
 *
 * 真发现 f_3fe104a4：从前带 `runId` / `findingId` 的那一行是 info（按级别筛日志时筛不到），
 * 而带 warn 的那一条没有 id——两条放在一起才拼得出一件事故，排查时得对着时间戳手工对齐。
 * 现在失败路径走注入的 `logWarn`（`host/install.ts` 接到 `diag.warn` 上），一行里说明白。
 *
 * 断言的是"一行就够"：条数也要钉住（不许为了补级别再加一条重复的行）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { caseIo } from '../src/pro-tester/host/case-io.js';
import { panelDeps as deps } from './helpers/panel-deps.js';

interface Line {
  level: 'info' | 'warn';
  message: string;
  data?: Record<string, unknown>;
}

const withLeveledLog = (base: ReturnType<typeof deps>) => {
  const lines: Line[] = [];
  const push = (level: Line['level']) => (message: string, data?: Record<string, unknown>) => lines.push({ level, message, ...(data ? { data } : {}) });
  return { lines, deps: { ...base, log: push('info'), logWarn: push('warn') } };
};

test('跑用例被拒：一条 warn 行就带齐 sessionId / runId / findingId', async () => {
  const base = deps('run-case-log');
  const { lines, deps: d } = withLeveledLog(base);
  const run = EMPTY_RUN('run_rc_log', '日志', buildScope({ cwd: '/tmp', repo: '/tmp', claim: 'x' }));
  // 这条发现**没有用例**：跑用例那条路必须拒（并留痕）。
  const { finding } = recordFinding(run, { title: '没有用例的发现', kind: 'bug', severity: 'major', area: 'x', cause: 'c', source: 'host' });
  d.store.set(run);
  await d.store.persist();
  // 执行面接真的那一个：这条测试要验的正是"这条发现没有用例"这条真实拒收路径。
  const wired = { ...d, runCase: (s: typeof d.store, runId: string, id: string) => runFindingCase(s, runId, id, { io: caseIo }) };

  const reply = await handlePanelEndpoint('pro-tester/run-case', { sessionId: 's_1', findingId: finding.id }, wired);
  assert.equal(reply.ok, false, '没有用例要拒');

  const failed = lines.filter((line) => /跑用例失败/.test(line.message));
  assert.equal(failed.length, 1, `失败只留一行（实际：${lines.map((line) => `${line.level}:${line.message}`).join('、') || '（一条都没有）'}）`);
  const line = failed[0]!;
  assert.equal(line.level, 'warn', '按级别筛日志时要筛得到（跑用例失败不是常规信息）');
  assert.equal(line.data?.runId, run.id, '要能对上是哪次测试');
  assert.equal(line.data?.finding, finding.id, '要能对上是哪条发现');
  assert.equal(line.data?.sessionId, 's_1', '会话 id 也在：面板是多会话的');
  assert.equal(typeof line.data?.reason, 'string', '拒收理由要在日志里（不是只有面板看到那句）');
});

test('跑用例成功：只留一行 info，且带着判词与退出码', async () => {
  const base = deps('run-case-log-ok');
  const { lines, deps: d } = withLeveledLog(base);
  const run = EMPTY_RUN('run_rc_ok', '日志', buildScope({ cwd: '/tmp', repo: '/tmp', claim: 'x' }));
  const { finding } = recordFinding(run, {
    title: '有用例的发现', kind: 'bug', severity: 'major', area: 'x', cause: 'c', source: 'host',
    case: { code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('x', () => { assert.equal(1, 1); });" },
  });
  d.store.set(run);
  await d.store.persist();
  // 执行面用假的：这条测试只验日志一行写全了（真跑在 `case-run.test.ts` 里）。
  const logged = { ...d, runCase: async () => ({ ok: true, exitCode: 0, outcome: 'passed' as const, reproduced: false, command: 'node --test x', evidenceId: 'ev_x', reply: 'ok' }) };

  const reply = await handlePanelEndpoint('pro-tester/run-case', { sessionId: 's_1', findingId: finding.id }, logged);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  const line = lines.find((item) => /跑了一条用例/.test(item.message));
  assert.ok(line, '成功也要留痕');
  assert.equal(line.level, 'info');
  assert.equal(line.data?.finding, finding.id);
  assert.equal(line.data?.outcome, 'passed', '判词要在（"跑过了"不等于"抓住了"）');
  assert.equal(line.data?.exitCode, 0);
});
