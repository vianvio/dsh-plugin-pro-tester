/**
 * 事实：**日志与排查链路**（可运维性方向用）。
 *
 * 这个方向问的不是"有没有打日志"，而是**出了事能不能靠日志把问题钉住**：
 * 关键节点有没有留痕、错误路径是不是静默、每条日志带不带能复现的证据（参数、id、错误对象）、
 * 级别用得对不对、敏感信息有没有被打出来。
 *
 * 机械能查的四条（每条都是"线索"，结论由探针按证据给）：
 *
 * 1. **日志调用点与级别分布**——每个文件打了多少条、级别怎么分布；
 * 2. **静默的错误路径**——`catch` 块里既没有日志、也没有抛出/上报：出问题时这里什么都不说；
 * 3. **只有固定文案的日志**——纯字符串、不带任何变量或错误对象：它证明不了"当时发生了什么"；
 * 4. **有 IO/网络/子进程却一条日志都没有的文件**——排查链路最常见的断点。
 *
 * 三条被真事故咬过的判据：
 *
 * * 扫描只在 `codeMask`（注释 + 字符串/模板/正则内容都剥掉）上跑：这个插件的文案字符串里就写着
 *   `console.log(` 与中文「catch」，从前它们被当成真的调用点与 catch（还要配上随手配平的花括号）；
 * * `LOG_CALL` 要覆盖这个插件自己用的整条通道（`diag.*`、`deps.log?.(…)`、`logRpc(…)`、`sharedLog`
 *   与 `console/logger/ctx.logger/this.log/log.*`）——从前漏掉 41 个真实调用点；
 * * "固定文案"只在参数**就是一段纯字面量**时成立：模板里带 `${…}`、对象/数组、标识符都是"带了现场"。
 *
 * 事实里的命令是 `pro-tester:facts/logs(...)`：它不是 shell 命令，而是宿主工具的产出
 * （与其他事实一致：`command` 写清"这份数据是怎么来的"，`output` 是真实内容）。
 */
import { showPath } from '../fs.js';
import { argsSpan, createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines, withUnreadable } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 40;

const LEVELS = 'trace|debug|info|warn|error|log';
/**
 * 一条日志调用点。覆盖：
 *
 * * `<日志器>.<级别>(`：`console.error(` / `logger.warn(` / `diag.info(` / `log.debug(` /
 *   `ctx.logger.error(` / `this.logger.warn(` / `this.log(` / `deps.logger?.info(` / `anyLogger.info(`；
 * * 直呼形态：`deps.log?.(…)` / `logRpc(…)` / `sharedLog(…)` / `this.log(…)` / `log(…)`。
 *
 * 每个备选都要求前面不是 `.`/标识符字符，免得把 `Math.log(` 这类同名调用算进来。
 */
const LOG_CALL = new RegExp(
  [
    `(?<![.\\w$])(?:console|diag|logger|log|sharedLog|ctx\\.logger|this\\.logger|this\\.log|deps\\.logger|deps\\.log|[A-Za-z_$][\\w$]*[Ll]ogger)(?:\\s*\\?\\.)?\\s*\\.\\s*(?:${LEVELS})\\s*\\(`,
    `(?<![.\\w$])(?:deps\\.log|deps\\.logWarn|deps\\.logError|deps\\.logInfo|logWarn|logError|logInfo|logRpc|sharedLog|this\\.log|log)(?:\\s*\\?\\.)?\\s*\\(`,
  ].join('|'),
  'g',
);
/** 有副作用的调用：这些路径出问题时最需要日志。 */
const IO_CALL = /\b(readFile|readFileSync|writeFile|writeFileSync|fetch|request|execFile|execFileSync|spawn|connect|listen|query|transaction)\s*\(/;
/** 一个 catch 算"说过话"的判据：有日志/抛出/上报。`diag.*` 是本插件唯一的结构化日志器。 */
const HAS_SIGNAL = /\b(?:console|logger|diag|log|logWarn|logError|logInfo|sharedLog|logRpc)\b|\bthrow\b|\breject\b|\bemit\b|reportError|rethrow/i;

const levelOf = (call: string): string => /(trace|debug|info|warn|error)\b/.exec(call)?.[1] ?? 'log';

/**
 * 一段参数是不是"只有固定文案"：**恰好一个参数，且它就是一段纯字面量**。
 *
 * `'plain'` / `"plain"` / `` `plain` ``（无反引号插值）算固定；模板里带 `${…}`、对象/数组字面量、
 * 标识符、错误对象、多个参数都算"带了现场"。从前先把开头那段引号整体删掉再看有没有变量——
 * 带插值的模板随模板一起被删，于是被判成固定文案（本仓 21 条里 16 条不成立）。
 */
function isFixedText(args: string): boolean {
  const trimmed = args.trim().replace(/,\s*$/, '');
  if (!trimmed) return false;
  // 顶层逗号 = 多个参数 → 带现场。
  let depth = 0;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]!;
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) return false;
  }
  const first = trimmed[0]!;
  const last = trimmed[trimmed.length - 1]!;
  if ((first === "'" || first === '"') && last === first && trimmed.length >= 2) return !trimmed.slice(1, -1).includes(first);
  if (first === '`' && last === '`' && trimmed.length >= 2) return !trimmed.includes('${');
  return false;
}

/** 从一个 `catch` 的位置往后取它那个块（配平花括号；找不到就取一段窗口）。 */
function catchBlock(code: string, start: number): { body: string; open: number; close: number } {
  const open = code.indexOf('{', start);
  if (open === -1) return { body: code.slice(start, start + 400), open: start, close: start };
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    const char = code[index]!;
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return { body: code.slice(open, index + 1), open, close: index };
    }
  }
  return { body: code.slice(open, open + 400), open, close: Math.min(code.length - 1, open + 400) };
}

export const logFacts: FactProvider = {
  id: 'logs',
  label: '日志与排查链路：调用点与级别、静默的 catch、只有固定文案的日志、有 IO 却零日志的文件',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const silent: string[] = [];
    const fixedText: string[] = [];
    const ioWithoutLog: string[] = [];
    const levelCount = new Map<string, number>();
    const fileCounts = new Map<string, number>();
    let total = 0;

    for (const file of scope.files) {
      if (!source.read(file).ok) continue; // 读不了的单独列出来，不当成空文件
      const code = source.code(file);
      if (!code.trim()) continue;
      const raw = source.text(file);
      const name = showPath(scope.root, file);

      // 1) 日志调用点与级别
      let own = 0;
      LOG_CALL.lastIndex = 0;
      for (const match of code.matchAll(LOG_CALL)) {
        const level = levelOf(match[0]);
        levelCount.set(level, (levelCount.get(level) ?? 0) + 1);
        own += 1;
        total += 1;
        // 3) 只有固定文案：看调用后面那段参数的形状——**取原文**（掩码已经把串内容剥掉了，
        //    正是它把带插值的模板误判成固定文案）。括号区间用掩码定位，串里的括号不会干扰配平。
        const span = argsSpan(code, match.index! + match[0].length - 1);
        const args = raw.slice(span.start, span.end);
        if (isFixedText(args)) fixedText.push(`${name}:${source.lineOf(file, match.index!)}: ${match[0].trim()}（只有固定文案）`);
      }
      if (own) fileCounts.set(name, own);

      // 2) 静默的错误路径：catch 块里没有日志、也没有抛出/上报
      for (const match of code.matchAll(/(?<![.\w$])catch\b/g)) {
        const { body, open } = catchBlock(code, match.index! + match[0].length);
        if (HAS_SIGNAL.test(body)) continue;
        silent.push(`${name}:${source.lineOf(file, match.index!)}: catch 里既没有日志也没有抛出（块从第 ${source.lineOf(file, open)} 行开始）`);
      }

      // 4) 有 IO/网络/子进程，却一条日志都没有
      if (!own && IO_CALL.test(code)) ioWithoutLog.push(name);
    }

    const levels = [...levelCount.entries()].sort((left, right) => right[1] - left[1]).map(([level, count]) => `${level}=${count}`);
    const top = [...fileCounts.entries()].sort((left, right) => right[1] - left[1]).map(([file, count]) => `${file}  ${count} 条`);
    const unreadable = unreadableLines(source, scope.files, scope.root);

    const callsOutput = [
      `日志调用点共 ${total} 条`,
      `级别分布：${levels.length ? levels.join(' · ') : '（范围内一条日志都没有）'}`,
      ...(top.length ? ['', `打了日志的文件（共 ${top.length} 个）：`, truncatedList(top, '', MAX_LINES, (rest) => `…（还有 ${rest} 个文件未列出）`)] : []),
    ].join('\n');

    const silentOutput = silent.length
      ? `共 ${silent.length} 条静默 catch\n${truncatedList(silent, '', MAX_LINES)}`
      : '（没有静默的 catch：错误路径要么有日志，要么继续往上抛）';
    const fixedOutput = fixedText.length ? `共 ${fixedText.length} 条只有固定文案\n${truncatedList(fixedText, '', MAX_LINES)}` : '（每条日志都带了变量或错误对象，或没有日志）';
    const ioOutput = ioWithoutLog.length
      ? `共 ${ioWithoutLog.length} 个文件有 IO/网络/子进程却一条日志都没有\n${truncatedList(ioWithoutLog, '', MAX_LINES)}`
      : '（做 IO 的文件都有日志，或范围里没有做 IO 的文件）';

    return [
      {
        command: 'pro-tester:facts/logs（日志调用点：条数与级别分布；文件 → 条数）',
        output: withUnreadable(callsOutput, unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/logs（静默的错误路径：catch 里没有日志也没有抛出）',
        output: silentOutput,
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/logs（只有固定文案的日志：没有变量或错误对象）',
        output: fixedOutput,
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/logs（有 IO / 网络 / 子进程却一条日志都没有的文件）',
        output: withUnreadable(ioOutput, unreadable),
        exitCode: 0,
      },
    ] satisfies Fact[];
  },
};
