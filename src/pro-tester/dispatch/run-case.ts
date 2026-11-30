/**
 * 「跑这条发现的用例」：把用例代码**落盘 → 真跑 → 输出按证据归档**，结论回填到发现上。
 *
 * 为什么要有这一步：真反馈——"每一个方向都应该尽可能写出测试用例，而不只是描述，用真实的用例
 * 证明问题确实存在"。一句话可以被写得很有说服力，但它跑不出来；跑出来的 `exitCode` 与 `output`
 * 才是证据。跑完这件事就定型了：**断言失败 = 现象被这条用例抓住了**（输出进证据附录），
 * **通过 = 这条路径当前没问题**（可能已经修好了）——两种都如实写在时间线上，不挑好看的说。
 *
 * 三条边界，先说清：
 *
 * 1. **执行的是发现里那段代码**（模型写的测试用例）。它落在**被测仓库**里（默认
 *    `<repo>/.pro-tester/<发现 id>.test.mjs`），所以仓库自己的依赖/别名/测试辅助代码都能用；
 *    点「跑用例」= 你同意在这里跑这段代码。
 * 2. 命令可以在用例里显式给（`command`）；不给就用**按扩展名分流的默认**：
 *    `.mjs`/`.js` → `node --test <target>`；`.ts`/`.tsx` → `node --import tsx --test <target>`。
 *    （默认落点是 `.test.mjs`，所以"不给 target 也不给 command"跑的是 `node --test`——
 *    不依赖被测仓库装没装 tsx。这是**默认规则唯一权威的表述**，别处只许引用这一句。
 *    落点在命令里**带引号**：路径含空格/中文的被测仓库从前会把这条命令拆成两个参数。）
 * 3. 判词只有一个来源：`domain/case.ts` 的 `outcomeOfRun`（`caught`/`passed`/`timeout`/`not-run`）。
 *    跑崩、超时、命令不存在都**如实**记，不假装通过——尤其**不把"没跑起来"记成"抓住现象"**：
 *    那是这个插件最不该犯的错（把方法问题说成被测代码的问题）。
 *
 * 分层：这是**用例**，所以住在 dispatch 层（真发现 f_29ae1256：它从前长在 `host/` 的装配层里，
 * 而装配层"塞什么进去都不会变红"）。真正的 IO 原语由宿主注入（`RunCaseIo`）——dispatch 层
 * 不许 import `node:`，落盘与子进程的边缘适配器在 `host/case-io.ts`。
 */
import {
  CASE_DIR,
  caseOf,
  caseOutcomeLabel,
  caseOutcomeNote,
  defaultFindingCaseTarget,
  isRunnable,
  outcomeOfRun,
  resolveDefaultCaseCommand,
  shellQuote,
} from '../domain/case.js';
import { clipOutput } from '../domain/evidence.js';
import { pushEvent, recordEvidence } from '../persistence/mutations.js';
import type { CaseOutcome, Finding, Run } from '../domain/types.js';
import type { RunStore, StoreLog } from '../persistence/run-store.js';

/** 一条用例最多跑多久（长测试也不是无限）：超了就杀了它，判词记成「超时」。 */
export const CASE_TIMEOUT_MS = 120_000;

/**
 * 真跑一条命令的结果。
 *
 * `started: false` = 命令**根本没起来**（spawn 失败，或 shell 报 126/127）——它与"跑了但失败"
 * 是两件事，`outcomeOfRun` 靠它把这种情况判成 `not-run`。
 */
export interface RunCaseRunResult {
  exitCode: number;
  output: string;
  /** 宿主自己的计时器把它杀了（不是命令自己退出 124/143）。 */
  timedOut: boolean;
  /** 命令起没起来：`false` 时这一条不构成任何证据。 */
  started: boolean;
}

/**
 * 「跑用例」要用的那点执行面（**由宿主装配时注入**）。
 *
 * dispatch 层不许 import `node:`，所以这里只有契约；实现是宿主的边缘适配器（`host/case-io.ts`）。
 */
export interface RunCaseIo {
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
   * 真跑一条显式命令（经由受限环境的 `bash -c`）。**不抛**：`exitCode` / `output` / `timedOut` / `started` 就是结论。
   */
  run(command: string, cwd: string, options: { timeoutMs: number }): Promise<RunCaseRunResult>;
  /** 直接按 argv 数组启动（`shell: false`），杜绝路径引发的命令注入。 */
  runArgv?(bin: string, args: string[], cwd: string, options: { timeoutMs: number }): Promise<RunCaseRunResult>;
  /** 校验落盘路径（含真实目录 realpath）严格位于 `<repo>/<allowedSubdir>/` 内，防符号链接逃逸。 */
  assertInsideDir?(repo: string, file: string, allowedSubdir: string): { ok: true } | { ok: false; reason: string };
}

export interface RunCaseDeps {
  io: RunCaseIo;
  log?: StoreLog;
  logWarn?: StoreLog;
  /** 注入的仓库配置读取口（由宿主注入，避免 dispatch 直接耦合 analysis IO）。 */
  repoConfig?: (repo: string) => { config: { testRunner?: string }; error?: string };
  /** 一条命令最多跑多久；测试用小值来真验超时那条路。 */
  timeoutMs?: number;
}

export interface RunCaseResult {
  ok: boolean;
  reason?: string;
  exitCode?: number;
  command?: string;
  file?: string;
  evidenceId?: string;
  /** 归档进证据的**完整输出**（面板/报告要读原文；回话那行是它截断后的版本）。 */
  output?: string;
  /** 回话用的短输出（上限 `MAX_OUTPUT_CHARS`）：面板不会因为一段日志把整页撑爆。 */
  reply?: string;
  /** 判词：`caught` / `passed` / `timeout` / `not-run`（`domain/case.ts` 的 `outcomeOfRun`）。 */
  outcome?: CaseOutcome;
  /** 命令是被超时终止的（`outcome === 'timeout'` 的具名版）。 */
  timedOut?: boolean;
  /** 现象被抓住了（判词是 `caught`）：这条发现从此有"跑出来的"证据。 */
  reproduced?: boolean;
  /** 这条发现现在算不算"已验证"（只有抓住现象才升级，见下）。 */
  evidenceLevel?: Finding['evidenceLevel'];
}

/** 找 run 里那条**活对象**（要把这次跑的结论写回去，不能写进一份副本）。 */
function findingOf(run: Run, id: string): Finding | undefined {
  return run.findings.find((finding) => finding.id === id);
}

export async function runFindingCase(store: RunStore, runId: string, findingId: string, deps: RunCaseDeps): Promise<RunCaseResult> {
  const { io, log, logWarn, repoConfig, timeoutMs = CASE_TIMEOUT_MS } = deps;
  /** 每一条留痕都带上这几个 id：出问题时要能直接对上"哪次测试、哪条发现"。 */
  const line = (message: string, data?: Record<string, unknown>): void => log?.(message, { runId, finding: findingId, ...data });
  const warn = (message: string, data?: Record<string, unknown>): void => (logWarn ?? log)?.(message, { runId, finding: findingId, ...data });

  await store.load();
  const run0 = store.current();
  if (!run0 || run0.id !== runId) {
    line('跑用例：拒绝（这次测试已经不在当前那份 run 里了）');
    return { ok: false, reason: '这次测试已经不在当前那份 run 里了（被重开或清空）。' };
  }
  const finding = findingOf(run0, findingId);
  if (!finding) {
    line('跑用例：拒绝（找不到这条发现）');
    return { ok: false, reason: `找不到这条发现：${findingId}` };
  }
  const item = caseOf(finding);
  if (!item || !isRunnable(item)) {
    line('跑用例：拒绝（这条发现没有可执行用例）');
    return { ok: false, reason: '这条发现没有可执行的用例（只有一句话的描述）——先让它把用例代码写出来（tester_finding 的 case）。' };
  }

  const repo = run0.scope.repo ?? process.cwd();
  // 默认落点：`.pro-tester/tmp/<runId>/<发现 id>.test.mjs`（隔离在 tmp 下，批尾可整目录收净）。
  const rawTarget = item.target?.trim() || defaultFindingCaseTarget(runId, findingId);
  const normalizedTarget = rawTarget.replaceAll('\\', '/');
  if (/[\x00-\x1f\x7f]/.test(rawTarget) || io.isAbsolute(rawTarget) || /^[a-zA-Z]:/.test(normalizedTarget)) {
    warn('跑用例：拒绝（target 为绝对路径或含控制字符）', { target: rawTarget });
    return { ok: false, reason: `用例落点不安全：禁止绝对路径或控制字符（${rawTarget}），必须落在 ${CASE_DIR}/ 目录内。` };
  }
  const segments = normalizedTarget.split('/');
  if (segments.some((part) => part === '..')) {
    warn('跑用例：拒绝（target 含路径穿越）', { target: rawTarget });
    return { ok: false, reason: `用例落点不安全：禁止路径穿越（${rawTarget}），必须落在 ${CASE_DIR}/ 目录内。` };
  }
  const file = io.resolve(repo, rawTarget);
  const relativeFile = io.relative(repo, file).replaceAll('\\', '/');
  if (!relativeFile || relativeFile === '..' || relativeFile.startsWith('../') || !(relativeFile.startsWith(`${CASE_DIR}/`) && relativeFile.length > CASE_DIR.length + 1)) {
    warn('跑用例：拒绝（target 超出 .pro-tester/ 目录边界）', { target: rawTarget, relativeFile });
    return { ok: false, reason: `用例落点越界：只允许写进 ${CASE_DIR}/ 目录内（实际解析为 ${relativeFile || rawTarget}）。` };
  }
  const boundary = io.assertInsideDir?.(repo, file, CASE_DIR);
  if (boundary && !boundary.ok) {
    warn('跑用例：拒绝（落点真实目录逃逸边界）', { target: rawTarget, reason: boundary.reason });
    return { ok: false, reason: boundary.reason };
  }

  const loadedCfg = repoConfig?.(repo);
  if (loadedCfg?.error) warn('跑用例：仓库 .pro-tester/config.json 解析失败，已忽略 testRunner', { repo, error: loadedCfg.error });
  const resolved = resolveDefaultCaseCommand(relativeFile, loadedCfg?.config.testRunner);
  if (resolved.runnerRejected) warn('跑用例：忽略不安全的 testRunner', { repo, reason: resolved.runnerRejected });
  const explicitCommand = item.command?.trim();
  const command = explicitCommand || resolved.command;

  line('跑用例：开始', { command, cwd: repo, file: relativeFile });
  try {
    await io.mkdir(io.dirname(file));
    await io.write(file, item.code);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warn('跑用例：用例代码没能落盘', { file, error: reason });
    return { ok: false, reason: `用例代码没能落进 ${file}：${reason}` };
  }

  const startedAt = Date.now();
  const runResult = !explicitCommand && io.runArgv
    ? await io.runArgv(resolved.bin, resolved.args, repo, { timeoutMs })
    : await io.run(command, repo, { timeoutMs });
  const ms = Date.now() - startedAt;
  // 判词是**唯一那份判据**判的（`outcomeOfRun`）：超时/没跑起来都不是"抓住现象"。
  const outcome = outcomeOfRun(runResult);
  const reproduced = outcome === 'caught';
  // 超时是一个**有名字**的结局：输出前那句说明让排查不必再猜（判词本身在 `outcome` 里）。
  const output = runResult.timedOut ? `（${Math.round(timeoutMs / 1000)} 秒超时：命令连同整组子进程被终止，下面是终止前的输出）\n${runResult.output}` : runResult.output;
  line('跑用例：结束', { command, exitCode: runResult.exitCode, outcome, ms, reproduced, ...(runResult.timedOut ? { timedOut: true } : {}) });

  const written = await store.mutate((current) => {
    // run 在这中间被换掉（重开/清空）：**如实说没落上**，绝不返回 ok:true + 空 evidenceId
    // ——那会让面板显示"跑完了"，而 run 里什么都没有（真发现：换 run 与跑用例撞在一起时）。
    if (current.id !== runId) return { swapped: true as const };
    // 这条命令就是报告证据附录里给人**照着跑**的那一条：用单引号转义防空格拆分与 `$()` 展开。
    const evidence = recordEvidence(current, { command: `cd ${shellQuote(repo)} && ${command}`, output, exitCode: runResult.exitCode, source: `case:${findingId}`, cwd: repo });
    const live = findingOf(current, findingId);
    let level: Finding['evidenceLevel'] | undefined;
    if (live) {
      live.case = { ...live.case, code: item.code, run: { at: Date.now(), exitCode: runResult.exitCode, evidenceId: evidence.id, command, outcome } };
      // 跑出来的输出挂到这条发现上：展开就能看见它凭什么算"有证据"。
      if (!live.evidenceIds.includes(evidence.id)) live.evidenceIds.push(evidence.id);
      // **只在现象被抓住时升级等级**：用例通过说明这条路径这次是好的，那不是"这条 bug 已被验证"；
      // 超时与"没跑起来"更是连结论都没有。
      if (reproduced && live.evidenceLevel === 'static') live.evidenceLevel = 'verified';
      if (reproduced) live.evidenceStrength = 'reproduced';
      level = live.evidenceLevel;
    }
    pushEvent(
      current,
      'report',
      `发现「${(live?.title ?? finding.title).slice(0, 40)}」的用例跑了一次：${caseOutcomeLabel(outcome)}（exit ${runResult.exitCode}）—— ${caseOutcomeNote(outcome)}`,
      {
        finding: findingId,
        exitCode: runResult.exitCode,
        outcome,
        ...(runResult.timedOut ? { timedOut: true } : {}),
        ...(level ? { evidenceLevel: level } : {}),
        evidence: evidence.id,
      },
    );
    return { evidenceId: evidence.id, evidenceLevel: level };
  });

  if ('swapped' in written) {
    line('跑用例：跑完了，但 run 已经不在了（结论没落上）', { command, exitCode: runResult.exitCode, outcome });
    return { ok: false, reason: '这条用例跑完了，但这次测试已经被重开或清空——结论没能记上（换一份 run 再跑一次）。', exitCode: runResult.exitCode, command, file, outcome };
  }

  return {
    ok: true,
    exitCode: runResult.exitCode,
    command,
    file,
    evidenceId: written.evidenceId,
    output,
    reply: clipOutput(output).text,
    outcome,
    ...(runResult.timedOut ? { timedOut: true } : {}),
    reproduced,
    ...(written.evidenceLevel ? { evidenceLevel: written.evidenceLevel } : {}),
  };
}
