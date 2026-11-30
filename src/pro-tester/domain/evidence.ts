/**
 * 证据纪律：**一条发现算不算"已验证"**。
 *
 * 这是整个插件的宪法。模型很擅长写出一段听起来像 bug 的话——它读了一个函数、觉得边界没处理，
 * 于是写"这里有越界风险"。这是**猜想**，不是发现。它和一条真 bug 的区别只有一个：
 * **有没有真的跑过一次并留下输出。**
 *
 * 所以这里不采信模型自报的"我验证过了"，而是从**证据本身**推：有执行过的命令、有观察到的输出，
 * 才叫 `verified`；只读了代码就是 `static`。报告里两者分区展示——混在一起就等于把猜想当成结论。
 *
 * 整个文件是纯函数：不读文件、不碰运行期的 run，所以能被单测直接钉住。
 */
import { MAX_OUTPUT_CHARS, type Evidence, type EvidenceLevel, type EvidenceStrength, type Finding } from './types.js';

export interface EvidenceInput {
  command?: string;
  cwd?: string;
  exitCode?: number;
  output?: string;
  /** 模型自报"跑过了"。**只用来拒，不用来采信**：它为真但缺命令/输出时仍然只是 static。 */
  executed?: boolean;
}

/**
 * 判据是证据本身，不是主张：**有命令、有非空输出**才算跑过。
 *
 * 模型说"我验证过了"不足采信——`executed` 只在这条判据的**否定方向**上有效
 * （显式说没跑过 → 一定是 static）。
 */
export function evidenceLevelOf(input: EvidenceInput): EvidenceLevel {
  if (input.executed === false) return 'static';
  const command = (input.command ?? '').trim();
  const output = (input.output ?? '').trim();
  return command.length > 0 && output.length > 0 ? 'verified' : 'static';
}

/** 只读检索/查看类命令（不含执行测试/脚本/构建的命令）。 */
const READONLY_BIN = /^(?:grep|egrep|fgrep|rg|ag|ack|cat|head|tail|sed|awk|wc|ls|find|stat|file|tree|cut|sort|uniq|tr|nl|less|more|pwd|which|echo|printf)$/;
const READONLY_GIT_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'rev-parse', 'branch', 'tag', 'check-ignore', 'grep',
]);
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path',
]);
const GIT_GLOBAL_BOOL_FLAGS = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-advice',
]);

/** 按 shell 单双引号与反斜杠转义切分命令串联/管道段（忽略引号内的 `|`、`||`、`&&`、`;`）。 */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escaped = false;
  const flush = (): void => {
    const trimmed = current.trim();
    if (trimmed) segments.push(trimmed);
    current = '';
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) { current += ch; escaped = false; continue; }
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\') { current += ch; escaped = true; continue; }
    if (quote === '"') {
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
    if (ch === ';') { flush(); continue; }
    if (ch === '|') {
      flush();
      if (command[i + 1] === '|') i += 1;
      continue;
    }
    if (ch === '&' && command[i + 1] === '&') {
      flush();
      i += 1;
      continue;
    }
    current += ch;
  }
  flush();
  return segments;
}

/** 按 shell 引号规则切出单个命令段的词元（仅用于解析环境变量前缀、程序名与 git 全局选项）。 */
function splitShellWords(segment: string): string[] {
  const words: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaped) { current += ch; escaped = false; continue; }
    if (quote === "'") { if (ch === "'") quote = null; else current += ch; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (quote === '"') { if (ch === '"') quote = null; else current += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (current) { words.push(current); current = ''; }
      continue;
    }
    current += ch;
  }
  if (current) words.push(current);
  return words;
}

function isReadonlyGit(words: string[]): boolean {
  let i = 1;
  while (i < words.length) {
    const tok = words[i]!;
    if (GIT_GLOBAL_BOOL_FLAGS.has(tok)) { i += 1; continue; }
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) { i += 2; continue; }
    if (/^--(?:git-dir|work-tree|namespace|super-prefix|config-env|exec-path)=/.test(tok)) { i += 1; continue; }
    if (/^-[Cc].+/.test(tok)) { i += 1; continue; }
    break;
  }
  const sub = words[i];
  return Boolean(sub && READONLY_GIT_SUBCOMMANDS.has(sub));
}

/**
 * 判断一条命令属于「动态复现」还是「静态只读核查」：
 * 管道或串联命令里只要有一段是可执行命令（跑测试、跑脚本、构建、请求接口等），就算 `reproduced`；
 * 全部段都是只读查看/检索命令，则归为 `observed`。
 */
export function classifyCommandStrength(command: string): 'reproduced' | 'observed' {
  const segments = splitShellSegments(command);
  if (!segments.length) return 'observed';
  for (const seg of segments) {
    const words = splitShellWords(seg);
    let idx = 0;
    while (idx < words.length && /^[A-Za-z_]\w*=/.test(words[idx]!)) idx += 1;
    const cmdWords = words.slice(idx);
    if (!cmdWords.length) continue;
    const bin = cmdWords[0]!.replace(/^.*\//, '');
    if (bin === 'cd') continue;
    if (bin === 'git') {
      if (isReadonlyGit(cmdWords)) continue;
      return 'reproduced';
    }
    if (bin === 'sed' && cmdWords.slice(1).some((w) => w === '-i' || /^-i/.test(w) || w === '--in-place' || w.startsWith('--in-place='))) {
      return 'reproduced';
    }
    if (!READONLY_BIN.test(bin)) return 'reproduced';
  }
  return 'observed';
}

/** 证据硬度细分：先过 `evidenceLevelOf`，再区分动态复现与只读核查。 */
export function evidenceStrengthOf(input: EvidenceInput): EvidenceStrength {
  if (evidenceLevelOf(input) === 'static') return 'static';
  return classifyCommandStrength(input.command ?? '');
}

export const EVIDENCE_STRENGTH_LABEL: Record<EvidenceStrength, string> = {
  reproduced: '动态复现',
  observed: '静态核查',
  static: '仅静态',
};

/**
 * 一条证据在判据上算不算"决定性"的：有命令、有输出。
 *
 * 记录发现时同时看两处证据——这次新带的、和此前归档后引用的（并行分派那条路）。
 * **就是 `evidenceLevelOf` 那一条判据**，这里只是按"挑支撑证据"的语气给它一个名字：
 * 从前两处各写一遍（一行三元 vs 一行 `&&`），靠注释维持一致——今天等价，但改单边就会分叉，
 * 而且 `isDecisive` 那版遇到缺字段会直接抛。现在两者是同一份实现，`test/domain.test.ts` 逐例对拍。
 */
export function isDecisive(evidence: { command?: string; output?: string }): boolean {
  return evidenceLevelOf(evidence) === 'verified';
}

/**
 * 一条发现有资格进"可复现 bug 列表"吗。
 *
 * 判据是**已验证 + 有归档证据**：证据里那条命令本身就是复现路径（照着重跑就能再看见一次）。
 * 不再额外要求 `repro` 步骤——那会把"跑了命令、记了输出"的发现误判成怀疑，与事实正好相反。
 */
export function isReproducible(finding: Finding): boolean {
  return finding.evidenceLevel === 'verified' && finding.evidenceIds.length > 0;
}

/**
 * 证据等级的两句文案：**面板卡片 / 筛选标签 / 报告都取这一份**。
 *
 * 真发现：发现卡片上那颗「已验证 / 仅静态」的 chip 被后来加的「用例」chip 挤掉之后，单条发现
 * 再也看不出证据等级（与 README、架构文档说的正好相反）；而这两个词在别处还各写了一遍
 * （报告里一行三元、筛选里一张表）。文案放这里，改一处三处一起对。
 */
export const EVIDENCE_LEVEL_LABEL: Record<EvidenceLevel, string> = { verified: '已验证', static: '仅静态' };

/** 这一条有多硬（一句话，鼠标停着 / 报告里跟在后面）。 */
export const EVIDENCE_LEVEL_NOTE: Record<EvidenceLevel, string> = {
  verified: '有真跑过的命令和它的输出：照着重跑就能再看见一次，这是可复现的问题。',
  static: '只做过静态分析（读代码推出来的怀疑），不是可复现的问题——拿去改之前先实际执行一遍。',
};

/** 等级的中文名（取 `EVIDENCE_LEVEL_LABEL`）。 */
export function evidenceLevelLabel(level: EvidenceLevel): string {
  return EVIDENCE_LEVEL_LABEL[level];
}

/** 输出截断：头尾都留——失败现场常在最后几行（栈、退出原因），而"跑了什么"在前面。 */
export function clipOutput(text: string, limit = MAX_OUTPUT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const head = Math.ceil(limit * 0.6);
  const tail = limit - head;
  return { text: `${text.slice(0, head)}\n…（中间省略 ${text.length - limit} 字符）…\n${text.slice(-tail)}`, truncated: true };
}
