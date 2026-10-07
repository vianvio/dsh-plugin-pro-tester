/**
 * 「运行这条方案」：把用例代码**落盘 → 真跑 → 输出按证据归档**。
 *
 * 为什么落盘、为什么真跑：跑出来的 `output` 与 `exitCode` 就是证据——方案从此不是"应该这么测"，
 * 而是"这条跑过、通过/失败、输出在这"。
 *
 * 这是一个**用例**，所以住在 dispatch 层（真发现 f_29ae1256：它从前长在 `host/` 的装配层里，
 * 而装配层"塞什么进去都不会变红"）。真正的 IO 原语由宿主注入（`RunPlanIo`）——dispatch 层
 * 不许 import `node:`，落盘与子进程的边缘适配器在 `host/plan-io.ts`。
 *
 * 三条边界，先说清：
 *
 * 1. **执行的是方案里的代码**（模型写的测试用例）。它落在**被测仓库**里（默认
 *    `<repo>/.pro-tester/<id>.test.mjs`），所以仓库自己的依赖/别名/测试助手都能用；
 *    点「运行」= 你同意在这里跑这段代码。
 * 2. 命令可以在方案里显式给（`command`）；不给就用**按扩展名分流的默认**：
 *    `.mjs`/`.js` → `node --test <target>`；`.ts`/`.tsx` → `node --import tsx --test <target>`。
 *    （默认落点是 `.test.mjs`，所以"不给 target 也不给 command"跑的是 `node --test`——
 *    不依赖被测仓库装没装 tsx。这是**默认规则唯一权威的表述**，别处只许引用这一句。）
 * 3. 跑崩、超时、命令不存在——都**如实**记成 exitCode≠0 的证据，不假装通过；超时（退出码 124）
 *    在日志与证据里都写明是超时，而不是一个没有名字的失败。
 */
import { planItemOf, isRunnable } from '../domain/plan.js';
import { pushEvent, recordEvidence } from '../persistence/mutations.js';
import type { RunStore, StoreLog } from '../persistence/run-store.js';

/** 一次方案运行最多跑多久（长测试也不是无限）：超了按失败记，输出保留到那一刻。 */
export const PLAN_TIMEOUT_MS = 120_000;

/**
 * 「跑方案」要用的那点执行面（**由宿主装配时注入**）。
 *
 * dispatch 层不许 import `node:`，所以这里只有契约；实现是宿主的边缘适配器（`host/plan-io.ts`）。
 */
export interface RunPlanIo {
  /** `node:path` 的那点算术：dispatch 层不许 import `node:`，路径规则由宿主注入。 */
  resolve(repo: string, target: string): string;
  /** 绝对路径 → 相对仓库根的路径（默认命令用相对路径；报告里给人照着跑）。 */
  relative(repo: string, file: string): string;
  /** 文件所在目录（落盘前要建它）。 */
  dirname(file: string): string;
  /** 这条 target 是不是绝对路径。 */
  isAbsolute(target: string): boolean;
  /** 建目录（已存在不报错）。 */
  mkdir(dir: string): Promise<void>;
  /** 把用例代码写到磁盘。 */
  write(file: string, code: string): Promise<void>;
  /**
   * 真跑一条命令。**不抛**：`exitCode` / `output` / `timedOut` 就是结论（跑不起来也是一种结论）。
   * `env` 里已经剥掉 `node:test` 自己的标记（那件事属于适配器，见 `host/plan-io.ts` 的注释）。
   */
  run(command: string, cwd: string, options: { timeoutMs: number }): Promise<{ exitCode: number; output: string; timedOut: boolean }>;
}

export interface RunPlanDeps {
  io: RunPlanIo;
  log?: StoreLog;
  /** 一条命令最多跑多久；测试用小值来真验超时那条路。 */
  timeoutMs?: number;
}

export interface RunPlanResult {
  ok: boolean;
  reason?: string;
  exitCode?: number;
  command?: string;
  file?: string;
  evidenceId?: string;
  output?: string;
  /** 命令是被超时终止的（exit 124 那个约定的具名版）。 */
  timedOut?: boolean;
}

export async function runPlanItem(store: RunStore, runId: string, itemId: string, deps: RunPlanDeps): Promise<RunPlanResult> {
  const { io, log, timeoutMs = PLAN_TIMEOUT_MS } = deps;
  /** 每一条留痕都带上这三个 id：出问题时要能直接对上"哪次测试、哪条方案"。 */
  const line = (message: string, data?: Record<string, unknown>): void => log?.(message, { runId, planItem: itemId, ...data });

  await store.load();
  const run0 = store.current();
  if (!run0 || run0.id !== runId) {
    line('跑方案：拒绝（这次测试已经不在当前那份 run 里了）');
    return { ok: false, reason: '这次测试已经不在当前那份 run 里了（被重开或清空）。' };
  }
  const item = planItemOf(run0, itemId);
  if (!item) {
    line('跑方案：拒绝（找不到这条方案）');
    return { ok: false, reason: `找不到这条方案：${itemId}` };
  }
  if (!isRunnable(item)) {
    line('跑方案：拒绝（这条方案没有可执行代码）');
    return { ok: false, reason: '这条方案还没有可执行的代码（只是描述）——先让它把用例写出来。' };
  }

  const repo = run0.scope.repo ?? process.cwd();
  // 默认落点：**不给 target 就落到 `<repo>/.pro-tester/<id>.test.mjs`**（本文件头部的默认规则）。
  const target = item.target?.trim() || `.pro-tester/${item.id}.test.mjs`;
  const file = io.isAbsolute(target) ? target : io.resolve(repo, target);
  const relativeFile = io.relative(repo, file);
  const command = item.command?.trim() || (/\.[cm]?tsx?$/.test(relativeFile) ? `node --import tsx --test ${relativeFile}` : `node --test ${relativeFile}`);

  line('跑方案：开始', { command, cwd: repo, file: relativeFile });
  try {
    await io.mkdir(io.dirname(file));
    await io.write(file, item.code);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line('跑方案：用例代码没能落盘', { file, error: reason });
    return { ok: false, reason: `用例代码没能落进 ${file}：${reason}` };
  }

  const startedAt = Date.now();
  const runResult = await io.run(command, repo, { timeoutMs });
  const ms = Date.now() - startedAt;
  // 超时是一个**有名字**的结局：退出码 124 + 输出前那句说明，排查时不必再猜。
  const output = runResult.timedOut ? `（${Math.round(timeoutMs / 1000)} 秒超时：命令被终止，下面是终止前的输出）\n${runResult.output}` : runResult.output;
  line('跑方案：结束', { command, exitCode: runResult.exitCode, ms, ...(runResult.timedOut ? { timedOut: true } : {}) });

  const evidenceId = await store.mutate((current) => {
    if (current.id !== runId) return '';
    // 这条命令就是报告证据附录里给人**照着跑**的那一条：路径含空格时必须仍然可执行（真发现 #29）。
    const evidence = recordEvidence(current, { command: `cd ${JSON.stringify(repo)} && ${command}`, output, exitCode: runResult.exitCode, source: `plan:${itemId}`, cwd: repo });
    const live = planItemOf(current, itemId);
    if (live) live.run = { at: Date.now(), exitCode: runResult.exitCode, evidenceId: evidence.id, command };
    pushEvent(current, 'report', `方案「${item.title.slice(0, 40)}」跑了一次：${runResult.timedOut ? `超时（exit ${runResult.exitCode}）` : runResult.exitCode === 0 ? '通过' : `失败（exit ${runResult.exitCode}）`}`, {
      planItem: itemId,
      exitCode: runResult.exitCode,
      ...(runResult.timedOut ? { timedOut: true } : {}),
      evidence: evidence.id,
    });
    return evidence.id;
  });

  return { ok: true, exitCode: runResult.exitCode, command, file, evidenceId, output, ...(runResult.timedOut ? { timedOut: true } : {}) };
}
