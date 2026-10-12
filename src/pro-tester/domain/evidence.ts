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
import { MAX_OUTPUT_CHARS, type Evidence, type EvidenceLevel, type Finding } from './types.js';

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
