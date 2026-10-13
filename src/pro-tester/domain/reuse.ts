/**
 * **什么时候复用同一个子代理会话**（判据只有这一份；纯函数，好在测试里钉住）。
 *
 * 为什么要有它（用户拍的）：复核会反复做、同方向会在改动后重跑，每次都新起一个子代理 = 那份上下文
 * 全价重付一遍。复用同一个 child，下一条请求的前缀就是"上次的完整会话"——缓存命中最高。
 *
 * 但复用的前提是**上下文还有效**，所以"什么时候能复用"直接编码进 key：
 *
 * | 场景 | key | 效果 |
 * | --- | --- | --- |
 * | 探针增量重跑 | `probe\|run:<runId>\|strategy:<方向>` | 同 run 同方向 → 复用；**跨 run 自动新起**（runId 进 key） |
 * | 同一条发现的复核 | `check\|run:<runId>\|finding:<id>\|where:<指纹>` | 同 run 同发现 → 复用；**发现被改写过**（where 变）→ key 变 → **自动新起** |
 *
 * 用 key 表达规则的好处：不需要另写一套"陈旧判断"，`take(key)` 取不到就自然新起，判据不会被绕过。
 *
 * 另一半在这里的是**追问正文**：复用必须逼它面对变化，否则省下的是钱、赔上的是结论
 * （锚定在自己上次的判断上最典型的症状就是"凭记忆点头"）。
 */
import { TEMP_DIR } from './temp-files.js';

export type ReuseKind = 'probe' | 'check';

export interface ReuseKey {
  /** 注册表里的键（同一个键 = 可以复用同一个子代理）。 */
  key: string;
  kind: ReuseKind;
}

/** `where` 的短指纹：位置变了就是另一件事了（改写过的发现必须重新看）。 */
export function fingerprint(text: string | undefined): string {
  const value = (text ?? '').trim();
  if (!value) return 'nowhere';
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) | 0;
  return Math.abs(hash).toString(36).slice(0, 8);
}

/**
 * 这个任务能不能复用子代理；能的话键是什么。
 *
 * * 探针：要 `strategy`（方向），`runId` 进键；
 * * 复核：要 `checkOf`（发现 id）+ `where` 指纹——**发现被改写过就换键**。
 *
 * 两者都没有（自定义探针/一次性任务）→ `undefined`：不复用，照旧新起。
 */
export function reuseKeyOf(input: { runId: string; strategy?: string; checkOf?: string; where?: string }): ReuseKey | undefined {
  if (input.checkOf) return { key: `check|run:${input.runId}|finding:${input.checkOf}|where:${fingerprint(input.where)}`, kind: 'check' };
  if (input.strategy) return { key: `probe|run:${input.runId}|strategy:${input.strategy}`, kind: 'probe' };
  return undefined;
}

/** 这次追问要让它把结果写到哪（每次追问换一个路径：别复用上一次的答案文件）。 */
export function turnDraftPath(runId: string, name: string): string {
  return `${TEMP_DIR}/results/${runId}/${name}.json`;
}

export interface FollowupInput {
  kind: ReuseKind;
  /** 这次的任务名（方向名 / 复核的发现标题）。 */
  taskLabel: string;
  /** 结果写哪（绝对路径由宿主给；这里只用来写进正文）。 */
  draftPath: string;
  /** 自上次以来变了什么（diff / 新事实 / 改动说明）。没有就给"没有采集到具体改动"。 */
  delta?: string;
  /** 复核专用：上一次的结论（逼它显式对比）。 */
  previous?: string;
  /** 探针专用：上一次这个方向报过哪些发现（防止它重复报一遍，也提醒它哪些可能已经变了）。 */
  previousFindings?: string[];
}

/**
 * 复用会话时发给它的那条消息。
 *
 * 三条纪律写死在里面（都是"复用"带来的特有风险）：
 *
 * 1. **只回答变化**——① 哪些旧结论仍成立 ② 哪些改了/被推翻 ③ 新增了什么；
 * 2. **复核必须重新跑一次观察命令**，并且显式对比上次结论（不许凭记忆点头）；
 * 3. **结果写到指定文件**，不要用 `send_message` 回话（父会话里不需要这些噪声）——
 *    续话式的子代理默认会往父会话发消息，我们读的是文件。
 */
export function followupText(input: FollowupInput): string {
  const lines: string[] = [];
  lines.push(`继续这条线：${input.taskLabel}`);
  lines.push('');
  lines.push('## 自你上次分析以来变了什么');
  lines.push(input.delta?.trim() || '（宿主没有采集到具体改动：请自己用 git diff / 重新读文件确认。）');
  lines.push('');
  if (input.kind === 'check') {
    lines.push('## 这次要你回答的');
    lines.push(`上次你的结论是：**${input.previous?.trim() || '（没有记录）'}**。`);
    lines.push('请**重新跑一次观察命令**（不许把上次的输出再贴一遍），然后显式对比：上次 X / 这次 Y / 依据 Z。');
    lines.push('结论仍然只允许那四种（已修复 / 仍未修复 / 说不清 / 场景已变），拿不准就写"说不清"。');
  } else {
    lines.push('## 这次要你回答的');
    if (input.previousFindings?.length) {
      lines.push(`上次你报过这些：${input.previousFindings.map((title) => `《${title}》`).join('、')}。`);
    }
    lines.push('只回答三件事：');
    lines.push('1. **哪些旧结论仍然成立**（带证据：跑过的命令 + 观察到的输出）；');
    lines.push('2. **哪些因此改了或者被推翻**（说清是哪一处改动导致的）；');
    lines.push('3. **新增了什么**（这次新看到的，别重复报旧的那几条）。');
  }
  lines.push('');
  lines.push('## 交回方式');
  lines.push(`把这次的最终 JSON **写到这个文件**：\`${input.draftPath}\`（写完覆盖即可）。`);
  lines.push('**不要用 send_message 向父会话回话**——宿主从那个文件读结果，父会话不需要这些噪声。');
  lines.push('JSON 的字段与上次完全一致（summary / commandsRun / findings，见你最开始的输出契约）。');
  return lines.join('\n');
}
