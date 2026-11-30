/**
 * 「用例」（`TestCase`）的规则：**什么算一条能跑的用例、它现在跑到哪一步**。
 *
 * 为什么单独成文件：「发现」与「方案」共用同一份形状（`domain/types.ts` 的 `TestCase`），
 * 而"能不能跑、跑过没有、抓住没有"必须只有一个判据——面板（发现卡片 / 方案页签）、报告、
 * 状态（给模型看的 JSON）三处都读这里。各写一份就会分叉，然后出现"面板说能跑、报告说只是描述"。
 *
 * 这里全是纯函数：不读文件、不起进程、不认识 React——所以能被单测直接钉住。
 */
import { TEMP_DIR, tmpRunDirOf } from './temp-files.js';
import type { Finding } from './types.js';

/**
 * 一条**可执行的用例**：代码 + 落点 + 命令 + 最近一次真跑的结果。
 *
 * 「发现」与「方案」共用这一份形状：发现靠它把现象**再跑出来一次**（真反馈："不要只是描述，
 * 用真实的用例证明问题确实存在"），方案靠它做回归。两个出口一份定义，面板才不会对"能不能跑"
 * 给出两种答案。
 */
export interface TestCase {
  /**
   * 测试用例代码本体（`node:test` 风格：import + test(...) + 断言）。
   *
   * 断言写的是**正确行为**：它失败 = 现象被抓住了（那段输出就是证据），它通过 = 这条路径当前没问题。
   * 空字符串 = 还只是描述（面板会标成"无用例"，不会假装它能跑）。
   */
  code: string;
  /** 落到哪个文件（相对仓库根）。不给就落到 `<repo>/.pro-tester/<id>.test.mjs`（默认规则的唯一权威表述在 `dispatch/run-case.ts`）。 */
  target?: string;
  /** 跑它的命令。不给用默认：`.mjs`/`.js` → `node --test <target>`；`.ts`/`.tsx` → `node --import tsx --test <target>`。 */
  command?: string;
  /** 最近一次真跑：结论进 `run.evidence`（`evidenceId` 指过去），面板显示「通过/失败 + 输出」。 */
  run?: CaseRun;
}

/**
 * 跑一次用例的**判词**：这条用例跑出来是什么。
 *
 * 为什么要有它、而不是看 `exitCode` 猜：`exitCode !== 0` 一个布尔装不下四种结局——
 * 「现象被抓住」（断言失败，最硬的证据）、「超时」（命令被宿主自己杀掉的，跑法就不对）、
 * 「没跑起来」（shell 说命令不存在：`node`/文件/权限的问题，跟被测代码没关系）混在一起，
 * 就会把"根本没跑"记成"抓住了现象"。判据只有一份：`domain/case.ts` 的 `outcomeOfRun`。
 */
export type CaseOutcome =
  /** 断言失败：现象被这条用例抓住了（那段输出就是证据）。 */
  | 'caught'
  /** 通过：这条路径当前没问题（可能已经修好了）。 */
  | 'passed'
  /** 超时：宿主把命令连同它拉起来的整组子进程杀了。 */
  | 'timeout'
  /** 没跑起来：命令不存在/不可执行/工作目录不在——这一条**不构成任何证据**。 */
  | 'not-run';

/** 跑一条用例的结论：时间、判词，以及归档成证据的那条命令。 */
export interface CaseRun {
  at: number;
  exitCode: number;
  evidenceId: string;
  command: string;
  /**
   * 这一次的判词（`domain/case.ts` 的 `outcomeOfRun` 判）。
   *
   * 旧数据没有这个字段（那时只有 `exitCode`）：读的时候按同一份判据补推（`caseOutcomeOf`），
   * 所以面板/报告/筛选/回话**都不许再自己看 `exitCode` 判**。
   */
  outcome?: CaseOutcome;
}

/** 默认落点的根目录名（与 `domain/temp-files.ts` 的 `TEMP_DIR` 同源）。 */
export const CASE_DIR = TEMP_DIR;

/** 单条 `node --test` 用例默认超时（毫秒，防测试卡死或未回收句柄造成假绿/永久挂起）。 */
export const DEFAULT_CASE_TIMEOUT_MS = 30_000;

/** 允许仓库 `.pro-tester/config.json` 的 `testRunner` 调用的受控测试运行器白名单（禁止任意 shell 命令）。 */
export const ALLOWED_RUNNER_BINS = new Set([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'vitest', 'jest', 'pytest', 'python', 'python3', 'go', 'cargo',
]);

const SHELL_META_RE = /[;&|$`<>()\r\n\\]/;

/** POSIX 单引号安全转义：避免 `$()`、反引号与变量展开（同时兼容空格与中文路径）。 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** 仅在参数含空白或敏感符号时加单引号，用于拼出可读且可直接复跑的命令串。 */
const quoteArgIfNeeded = (value: string): string => (/^[a-zA-Z0-9._/:=@+-]+$/.test(value) ? value : shellQuote(value));

/** 发现临时用例的唯一默认落点：`.pro-tester/tmp/<runId>/<findingId>.test.mjs`（与正式套件隔离、随批清理）。 */
export function defaultFindingCaseTarget(runId: string, findingId: string): string {
  const safeId = findingId.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'finding';
  return `${tmpRunDirOf(runId)}/${safeId}.test.mjs`;
}

function splitRunnerTokens(template: string): string[] | undefined {
  if (!template.trim() || SHELL_META_RE.test(template)) return undefined;
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ''; }
      continue;
    }
    current += ch;
  }
  if (quote) return undefined;
  if (current) tokens.push(current);
  return tokens.length ? tokens : undefined;
}

export interface ResolvedCaseCommand {
  bin: string;
  args: string[];
  command: string;
  runnerRejected?: string;
}

/**
 * 默认测试命令的**唯一权威构造器**（`dispatch/run-case.ts`、`domain/governance-cases.ts` 与 `suite-scan.ts` 共用）。
 *
 * 1. 返回无 shell 的 `bin + args`（直接 `spawn(..., { shell: false })` 杜绝命令注入）；
 * 2. 返回 POSIX 单引号转义的 `command`（供报告/文件头展示与用户复制重跑）；
 * 3. `testRunner` 必须通过无 shell 元字符与运行器白名单校验，否则拒绝执行并回退默认 `node --test`。
 */
export function resolveDefaultCaseCommand(target: string, testRunner?: string): ResolvedCaseCommand {
  const timeoutArg = `--test-timeout=${DEFAULT_CASE_TIMEOUT_MS}`;
  const fallbackArgs = /\.[cm]?tsx?$/.test(target)
    ? ['--import', 'tsx', '--test', timeoutArg, target]
    : ['--test', timeoutArg, target];
  const fallback: ResolvedCaseCommand = {
    bin: 'node',
    args: fallbackArgs,
    command: `node ${fallbackArgs.slice(0, -1).join(' ')} ${shellQuote(target)}`,
  };
  const trimmed = testRunner?.trim();
  if (!trimmed) return fallback;
  const tokens = splitRunnerTokens(trimmed);
  const bin = tokens?.[0];
  if (!tokens || !bin || !ALLOWED_RUNNER_BINS.has(bin)) {
    return {
      ...fallback,
      runnerRejected: `testRunner ${JSON.stringify(trimmed)} 含不安全语法或不在允许的运行器白名单（${[...ALLOWED_RUNNER_BINS].join('/')}）内，已忽略并回退默认 node --test`,
    };
  }
  let replaced = false;
  const args = tokens.slice(1).map((token) => {
    if (!token.includes('{target}')) return token;
    replaced = true;
    return token.replaceAll('{target}', target);
  });
  if (!replaced) args.push(target);
  return {
    bin,
    args,
    command: [bin, ...args.map((arg, index) => (arg === target && index === args.length - 1 ? shellQuote(arg) : quoteArgIfNeeded(arg)))].join(' '),
  };
}

/** 默认测试命令字符串（唯一纯函数入口）。 */
export function defaultCaseCommand(target: string, testRunner?: string): string {
  return resolveDefaultCaseCommand(target, testRunner).command;
}

/** 判词清单（顺序 = 面板与报告里的显示顺序）。 */
export const CASE_OUTCOMES: readonly CaseOutcome[] = ['caught', 'passed', 'timeout', 'not-run'];

/** 这个值是不是一个判词（读盘时的守卫：认不出来的就当旧数据，按 `exitCode` 推）。 */
export function isCaseOutcome(value: unknown): value is CaseOutcome {
  return typeof value === 'string' && (CASE_OUTCOMES as readonly string[]).includes(value);
}

/** 判词的中文名：面板的 chip、筛选标签、报告、回话文案**都取这一份**。 */
export function caseOutcomeLabel(outcome: CaseOutcome): string {
  switch (outcome) {
    case 'caught':
      return '抓住现象';
    case 'passed':
      return '通过';
    case 'timeout':
      return '超时';
    case 'not-run':
      return '没跑起来';
  }
}

/** 判词的一句话解释（鼠标停着、报告里跟在数字后面的那句）。 */
export function caseOutcomeNote(outcome: CaseOutcome): string {
  switch (outcome) {
    case 'caught':
      return '断言失败：现象被这条用例抓住了，那段输出就是证据。';
    case 'passed':
      return '通过：这条路径当前没问题——可能已经修好了，可以复核一次。';
    case 'timeout':
      return '超时：宿主把它连同整组子进程杀掉了——这条用例没给出结论，要么给它自己的超时、要么缩小范围再跑。';
    case 'not-run':
      return '没跑起来：命令不存在 / 不可执行 / 工作目录不在——这一条不构成任何证据，先把跑法修对。';
  }
}

/**
 * 一次真跑出来的判词：**唯一一份判据**（写进 `CaseRun.outcome` 的就是它）。
 *
 * 三件事按这个顺序判，顺序不能反：命令根本没起来 → 没跑起来；宿主自己杀掉的 → 超时；
 * 剩下的才轮到"断言失败还是通过"。
 */
export function outcomeOfRun(raw: { exitCode: number; timedOut?: boolean; started?: boolean }): CaseOutcome {
  // 126/127 是 shell 自己的约定：不可执行 / 命令不存在（`bash` 没能把命令跑起来）。
  if (raw.started === false || raw.exitCode === 126 || raw.exitCode === 127) return 'not-run';
  if (raw.timedOut === true || raw.exitCode === 124) return 'timeout';
  return raw.exitCode === 0 ? 'passed' : 'caught';
}

/**
 * 一条记录的判词：**读的地方一律走这里**（面板 chip / 筛选 / 报告 / 状态 JSON）。
 *
 * 新数据直接读 `outcome`；旧数据按同一份判据从 `exitCode` 补推——于是"超时/没跑起来被记成失败"
 * 这类老账不会在新代码里重演。
 */
export function caseOutcomeOf(run: Pick<CaseRun, 'exitCode' | 'outcome'> | undefined): CaseOutcome | undefined {
  if (!run) return undefined;
  return run.outcome ?? outcomeOfRun({ exitCode: run.exitCode });
}


/** 老数据里 `case` 可能是半截对象（缺 code）或干脆是别的形状——一律规整成 `TestCase | undefined`。 */
export function normalizeCase(raw: unknown): TestCase | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const item = raw as Partial<TestCase>;
  const code = typeof item.code === 'string' ? item.code : '';
  const target = typeof item.target === 'string' && item.target.trim() ? item.target.trim() : undefined;
  const command = typeof item.command === 'string' && item.command.trim() ? item.command.trim() : undefined;
  const run = normalizeCaseRun(item.run);
  // 什么都没有（空对象）不算"有用例"：否则面板会为一条空气画一个「跑用例」按钮。
  if (!code.trim() && !target && !command && !run) return undefined;
  return { code, ...(target ? { target } : {}), ...(command ? { command } : {}), ...(run ? { run } : {}) };
}

/** 最近一次真跑的结论：缺 evidenceId 的那半截记录一律丢掉（它指不到证据，显示出来就是编的）。 */
export function normalizeCaseRun(raw: unknown): CaseRun | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const run = raw as Partial<CaseRun>;
  if (typeof run.evidenceId !== 'string' || !run.evidenceId) return undefined;
  return {
    at: typeof run.at === 'number' && Number.isFinite(run.at) ? run.at : 0,
    exitCode: typeof run.exitCode === 'number' && Number.isFinite(run.exitCode) ? run.exitCode : 1,
    evidenceId: run.evidenceId,
    command: typeof run.command === 'string' ? run.command : '',
    ...(isCaseOutcome(run.outcome) ? { outcome: run.outcome } : {}),
  };
}

/**
 * 这条能不能点「跑用例」：**有代码才算**。
 *
 * 空代码 = 还只是描述（老数据、或模型只写了 `test` 那句话）——面板要如实标出来，不许给一个
 * 点了什么都不会发生的按钮。
 */
export function isRunnable(item: { code?: string } | undefined | null): boolean {
  return typeof item?.code === 'string' && item.code.trim().length > 0;
}

/** 一条发现的用例（规整过的；没有就是 undefined）。 */
export function caseOf(finding: Pick<Finding, 'case'>): TestCase | undefined {
  return finding.case && isRunnable(finding.case) ? finding.case : undefined;
}

/**
 * 重述一条已有发现时，用例怎么合并：**只补不覆盖**。
 *
 * 三条都是从真发现里来的：
 *
 * 1. **空 `code` 不许擦掉已经记下的代码**。模型第二次提同一条发现时常常只补一句 `target`/`command`
 *    （`{ code: '', target: 'test/x.test.ts' }`），而 `{ ...existing, ...incoming }` 会把 `code`
 *    覆盖成空串——面板与报告从此显示「无用例」，代码其实早就写好了（真发现 f_02a33892）。
 * 2. **已经有跑动结论的用例整个不动**：那条结论是**那次代码**跑出来的，换掉代码会让证据与代码对不上
 *    （报告里"最近一次：抓住现象"配着一段没跑过的代码）。
 * 3. `target` / `command` 缺哪补哪——重述只补一个字段也是常态。
 * 4. **这一次重述自带的跑动结论照旧收下**（`incoming.run`）：两条入口都会走到这里（`tester_finding`
 *    工具的 `case`、并行分派那条"命令先归档、发现再指过去"），把 `run` 丢掉就是"跑过了却显示未跑过"
 *    ——面板的排序/筛选跟着全变（真发现：`panel-finding-filters` 的默认序当场变红）。
 */
export function mergeCase(before: TestCase | undefined, incoming: TestCase): TestCase {
  if (!before) return incoming;
  if (before.run) return before;
  const target = incoming.target ?? before.target;
  const command = incoming.command ?? before.command;
  return {
    code: incoming.code.trim() ? incoming.code : before.code,
    ...(target ? { target } : {}),
    ...(command ? { command } : {}),
    ...(incoming.run ? { run: incoming.run } : {}),
  };
}

export interface CaseStats {
  /** 这批发现一共有几条。 */
  total: number;
  /** 带可执行用例的条数（`code` 非空）。 */
  runnable: number;
  /**
   * **没有可执行用例**的条数：这些发现只有一句话。
   *
   * 它不是"待办"而是"可信度差异"：报告与面板都要把它显示出来，否则"用真实用例证明"这件事
   * 会悄悄退化成"谁写得像谁算数"。
   */
  missing: number;
  /** 跑过至少一次的条数（有用例且有最近一次结论）。 */
  ran: number;
  /** 判词是「抓住现象」的条数：最硬的那一批。 */
  caught: number;
  /** 判词是「通过」的条数 = 这条路径当前没问题（可能已经修好了）。 */
  passing: number;
  /** 判词是「超时」的条数：没给出结论（跑法要改），**不算抓住、也不算通过**。 */
  timeout: number;
  /** 判词是「没跑起来」的条数：同样不构成证据（命令/落点/权限的问题）。 */
  notRun: number;
}

/**
 * 用例这一栏的统计：**判词由 `caseOutcomeOf` 推**（这里不另判一套）。
 *
 * `ran` = caught + passing + timeout + notRun，所以"跑过几条"和后面四个数永远对得上。
 */
export function caseStats(findings: Finding[]): CaseStats {
  let runnable = 0;
  let ran = 0;
  let caught = 0;
  let passing = 0;
  let timeout = 0;
  let notRun = 0;
  for (const finding of findings) {
    if (!isRunnable(finding.case)) continue;
    runnable += 1;
    const outcome = caseOutcomeOf(finding.case?.run);
    if (!outcome) continue;
    ran += 1;
    if (outcome === 'caught') caught += 1;
    else if (outcome === 'passed') passing += 1;
    else if (outcome === 'timeout') timeout += 1;
    else notRun += 1;
  }
  return { total: findings.length, runnable, missing: findings.length - runnable, ran, caught, passing, timeout, notRun };
}
