/**
 * 「方案」= **可执行的测试用例代码**（真反馈：不要只是一页文字描述）。
 *
 * 这一组钉住整条链：工具收代码 → 用例落盘真跑 → 输出按证据归档 → 面板/报告读得到结论。
 * 跑的是**真的命令**（临时仓库里真写文件、真 `node --test`），不是断言"我们调用了一个函数"。
 *
 * 「用例」住在 `dispatch/run-plan.ts`（真发现 f_29ae1256：不该长在装配层）；真正的 IO 由宿主注入，
 * 这里用宿主的那个适配器（`host/plan-io.ts`）——测试跑的就是生产那条路。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { isRunnable, normalizePlanItem, planItemOf, planStats } from '../src/pro-tester/domain/plan.js';
import { runPlanItem, type RunPlanDeps } from '../src/pro-tester/dispatch/run-plan.js';
import { planIo } from '../src/pro-tester/host/plan-io.js';
import { buildScope } from '../src/pro-tester/domain/run.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';

// 用例用**纯 JS**写：默认落点是 `.test.mjs`，`node --test` 自带就能跑——不要求被测仓库装 tsx。
const PASSING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('加法', () => { assert.equal(1 + 1, 2); });\n";
const FAILING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('故意失败', () => { assert.equal(1 + 1, 3); });\n";
// `.ts` 目标的用例：默认命令走 `node --import tsx --test`。
const TS_PASSING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nconst n: number = 2;\ntest('TS 用例', () => { assert.equal(n, 2); });\n";

interface LogLine {
  message: string;
  data?: Record<string, unknown>;
}

/** 生产的执行面 + 一个把日志收下来的口（断言"每条真跑过的命令都留了痕"）。 */
function planDeps(logs: LogLine[], timeoutMs?: number): RunPlanDeps {
  return {
    io: planIo,
    log: (message, data) => {
      logs.push({ message, ...(data ? { data } : {}) });
    },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

/** 一个真仓库（只需要 package.json：node --test 不看它，但范围根要真实存在）。 */
function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'plan-run-'));
  writeFileSync(join(root, 'package.json'), '{"name":"fixture","private":true}\n');
  return root;
}

function storeWith(plan: { unit?: unknown[]; e2e?: unknown[] }, repo: string): RunStore {
  const store = new RunStore(scratchPath(`plan-${Math.random().toString(36).slice(2)}.json`));
  const run = EMPTY_RUN('run_plan', '跑方案', buildScope({ cwd: repo, repo, claim: '跑方案' }));
  run.plan = {
    unit: (plan.unit ?? []).map((item, index) => normalizePlanItem(item, `unit_${index}`)),
    e2e: (plan.e2e ?? []).map((item, index) => normalizePlanItem(item, `e2e_${index}`)),
  };
  store.set(run);
  return store;
}

/** 把本仓的 tsx 链进临时仓库：默认命令 `node --import tsx --test` 才能在真仓库里解析到它。 */
function linkTsx(repo: string): void {
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  symlinkSync(join(process.cwd(), 'node_modules', 'tsx'), join(repo, 'node_modules', 'tsx'));
}

test('老数据（字符串方案）读得回来，但标成「还只是描述」', () => {
  const item = normalizePlanItem('断言首轮带交接块', 'unit_0');
  assert.equal(item.title, '断言首轮带交接块');
  assert.equal(item.code, '', '没有代码 = 不可运行');
  assert.equal(isRunnable(item), false);
  assert.equal(isRunnable({ id: 'x', title: 't', code: 'test(1)' }), true);
});

test('运行方案：代码真的落盘、真的跑、输出按证据归档（通过 → exit 0）', async () => {
  const repo = makeRepo();
  const store = storeWith({ e2e: [{ id: 'plan_pass', title: '一条会过的用例', code: PASSING }] }, repo);
  const logs: LogLine[] = [];

  const result = await runPlanItem(store, store.current()!.id, 'plan_pass', planDeps(logs));
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.exitCode, 0, 'node --test 真跑：这条用例通过');
  assert.equal(result.command, 'node --test .pro-tester/plan_pass.test.mjs', '没给命令就用按扩展名分流的默认（这里是 .mjs → node --test）');
  assert.equal(readFileSync(join(repo, '.pro-tester/plan_pass.test.mjs'), 'utf8'), PASSING, '没给 target 就落到 .pro-tester/<id>.test.mjs');

  const run = store.current()!;
  assert.equal(run.evidence.length, 1, '输出归档成证据');
  assert.match(run.evidence[0]!.command, /node --test \.pro-tester\/plan_pass\.test\.mjs/, '证据里留着真跑的命令（可复现）');
  assert.equal(run.evidence[0]!.source, 'plan:plan_pass');
  const item = planItemOf(run, 'plan_pass')!;
  assert.equal(item.run?.exitCode, 0, '结论写在**这条方案自己身上**');
  assert.equal(item.run?.evidenceId, run.evidence[0]!.id, '面板/报告顺着它指到证据');
  assert.ok(run.events.some((event) => /方案「一条会过的用例」跑了一次：通过/.test(event.message)));

  // 真跑过就必须留痕：开始（runId/planItem/command/cwd）+ 结束（exitCode/耗时）。
  const start = logs.find((line) => line.message === '跑方案：开始');
  assert.equal(start?.data?.runId, run.id);
  assert.equal(start?.data?.planItem, 'plan_pass');
  assert.equal(start?.data?.command, 'node --test .pro-tester/plan_pass.test.mjs');
  assert.equal(start?.data?.cwd, repo);
  const finish = logs.find((line) => line.message === '跑方案：结束');
  assert.equal(finish?.data?.exitCode, 0);
  assert.equal(typeof finish?.data?.ms, 'number');
});

test('默认规则只有一份：.mjs 走 node --test、.ts 走 node --import tsx --test（两条都真跑）', async () => {
  const repo = makeRepo();
  linkTsx(repo);
  const store = storeWith(
    {
      unit: [
        { id: 'plan_default', title: '默认落点', code: PASSING },
        { id: 'plan_ts', title: 'TS 落点', code: TS_PASSING, target: 'test/计划.test.ts' },
      ],
    },
    repo,
  );
  const logs: LogLine[] = [];

  const mjs = await runPlanItem(store, store.current()!.id, 'plan_default', planDeps(logs));
  assert.equal(mjs.command, 'node --test .pro-tester/plan_default.test.mjs', '.mjs/.js → node --test');
  assert.equal(mjs.exitCode, 0, mjs.output ?? '');

  const ts = await runPlanItem(store, store.current()!.id, 'plan_ts', planDeps(logs));
  assert.equal(ts.command, 'node --import tsx --test test/计划.test.ts', '.ts/.tsx → node --import tsx --test');
  assert.equal(ts.exitCode, 0, ts.output ?? '');
  assert.ok(existsSync(join(repo, 'test', '计划.test.ts')), '显式 target 就落到那个路径');

  const starts = logs.filter((line) => line.message === '跑方案：开始');
  assert.equal(starts.length, 2, '两条都留了开始那一行');
  assert.deepEqual(starts.map((line) => line.data?.command), ['node --test .pro-tester/plan_default.test.mjs', 'node --import tsx --test test/计划.test.ts']);
});

test('运行方案：失败的用例如实记成 exit≠0（不假装通过）', async () => {
  const repo = makeRepo();
  const store = storeWith({ e2e: [{ id: 'plan_fail', title: '一条会失败的用例', code: FAILING }] }, repo);

  const result = await runPlanItem(store, store.current()!.id, 'plan_fail', planDeps([]));
  assert.equal(result.ok, true);
  assert.notEqual(result.exitCode, 0, '断言不成立 → exit≠0');
  assert.match(result.output ?? '', /故意失败/, '失败输出要留着（照着它能排查）');

  const run = store.current()!;
  assert.equal(planItemOf(run, 'plan_fail')?.run?.exitCode, result.exitCode);
  assert.equal(planStats(run).failing, 1, '面板据此显示"失败 1"');
  assert.equal(run.evidence[0]!.exitCode, result.exitCode);
});

test('超时是一个有名字的结局：exit 124、timedOut 落进日志与证据', async () => {
  const repo = makeRepo();
  const store = storeWith({ unit: [{ id: 'plan_slow', title: '睡很久', code: 'echo slow', command: 'sleep 5' }] }, repo);
  const logs: LogLine[] = [];

  // 生产是 120s；这里用短时限真跑一次超时路径（同一个 `io.run` 的 timeout 语义）。
  const result = await runPlanItem(store, store.current()!.id, 'plan_slow', planDeps(logs, 300));
  assert.equal(result.ok, true);
  assert.equal(result.timedOut, true, '超时要被具名，而不是一个没有名字的失败');
  assert.equal(result.exitCode, 124, 'execFile 的 SIGTERM 映射成 124（timeout(1) 的约定）');
  assert.match(result.output ?? '', /秒超时/);

  const finish = logs.find((line) => line.message === '跑方案：结束');
  assert.equal(finish?.data?.timedOut, true);
  assert.equal(finish?.data?.exitCode, 124);
  assert.equal(finish?.data?.planItem, 'plan_slow');

  const run = store.current()!;
  assert.equal(run.evidence[0]!.exitCode, 124);
  assert.match(run.evidence[0]!.output, /秒超时/, '证据里写明是超时，而不是一个没有原因的 exit 124');
  assert.match(run.events.at(-1)!.message, /超时/);
  assert.equal(planItemOf(run, 'plan_slow')?.run?.exitCode, 124);
});

test('只有描述、没有代码的条目：不跑，也不伪造一条"跑过了"；拒绝也留一行日志', async () => {
  const repo = makeRepo();
  const store = storeWith({ unit: ['断言首轮带交接块'] }, repo);
  const id = store.current()!.plan.unit[0]!.id;
  const logs: LogLine[] = [];

  const result = await runPlanItem(store, store.current()!.id, id, planDeps(logs));
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /没有可执行的代码/);
  assert.equal(store.current()!.evidence.length, 0, '没跑就没有证据');
  assert.equal(planItemOf(store.current()!, id)?.run, undefined);
  assert.ok(logs.some((line) => line.message.startsWith('跑方案：拒绝') && line.data?.planItem === id), '被拒也要留痕');

  // 方案不存在：同样留一行（带 runId / planItem）。
  const missing = await runPlanItem(store, store.current()!.id, 'plan_missing', planDeps(logs));
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, '找不到这条方案：plan_missing');
  assert.ok(logs.some((line) => line.message.startsWith('跑方案：拒绝') && line.data?.planItem === 'plan_missing' && line.data?.runId === store.current()!.id));
});

test('方案里的命令可以显式给（不一定是 node --test）；跑了才知道成不成', async () => {
  const repo = makeRepo();
  const store = storeWith({ unit: [{ id: 'plan_cmd', title: '自定义命令', code: 'echo hi', command: 'cat package.json > /dev/null && echo 自定义命令通过' }] }, repo);
  const result = await runPlanItem(store, store.current()!.id, 'plan_cmd', planDeps([]));
  assert.equal(result.exitCode, 0, result.output ?? '');
  assert.match(result.command ?? '', /自定义命令通过/);
  assert.match(result.output ?? '', /自定义命令通过/);
});

test('归档的复现命令带引号：仓库路径含空格时照着重跑还能跑（真发现 #29）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-space-'));
  const repo = join(root, 'My Project');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"name":"fixture","private":true}\n');
  const store = storeWith({ e2e: [{ id: 'plan_space', title: '带空格的仓库里跑一条', code: PASSING }] }, repo);

  const result = await runPlanItem(store, store.current()!.id, 'plan_space', planDeps([]));
  assert.equal(result.exitCode, 0, result.output ?? '');
  const archived = store.current()!.evidence[0]!.command;
  assert.match(archived, /cd ".*My Project" && node --test/, '归档命令里的路径必须被引号包住（它是给人照着跑的）');

  // 把归档的那条命令原样交给 bash：必须还能跑通（这就是"可复现"的意思）。
  const { execFileSync } = await import('node:child_process');
  // 剥掉 node:test 自己的环境变量再复跑（生产里 `host/plan-io.ts` 也是这么做的）：
  // 否则 node 会以"递归跑测试"为由跳过，看到的就不是这条命令的真实结局。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_TEST/.test(key)));
  const again = execFileSync('bash', ['-lc', `${archived} 2>&1`], { cwd: root, encoding: 'utf8', env });
  assert.match(again, /pass 1/, '照着重跑：同一条命令仍然通过');
});
