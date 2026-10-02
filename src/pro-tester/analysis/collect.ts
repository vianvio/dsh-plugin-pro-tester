/**
 * 事实采集器：把一个策略绑定的事实工具，在本次测试的作用域上跑一遍。
 *
 * 两条纪律：
 *
 * * **采集失败也是事实**——失败原因会作为一条 exit≠0 的事实留下来，探针看得到"这份资料没拿到"，
 *   而不是以为"没有异常"；
 * * 事实不阻塞分派——一个提供方崩了只损失那一份资料，探针照常出发。
 */
import { FACT_PROVIDERS } from './registry.js';
import type { Strategy } from '../domain/strategy.js';
import type { Fact, FactScope } from './types.js';

export interface CollectResult {
  facts: Fact[];
  /** 采集失败的提供方（也已经作为失败事实留在 `facts` 里）。 */
  failed: { provider: string; reason: string }[];
}

export async function collectFacts(strategy: Strategy, scopes: FactScope[]): Promise<CollectResult> {
  const facts: Fact[] = [];
  const failed: { provider: string; reason: string }[] = [];
  if (!scopes.length) return { facts, failed };

  for (const ref of strategy.facts) {
    const provider = FACT_PROVIDERS[ref.id];
    if (!provider) {
      failed.push({ provider: ref.id, reason: '没有登记这个事实提供方' });
      continue;
    }
    for (const scope of scopes) {
      try {
        facts.push(...(await provider.collect(scope)));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failed.push({ provider: ref.id, reason });
        facts.push({ command: `pro-tester:facts/${ref.id}`, output: `事实采集失败：${reason}`, exitCode: 1 });
      }
    }
  }
  return { facts, failed };
}

/** 把事实渲染成探针提示词里的一块（有上限：提示词不是证据仓库，证据在 run 里）。 */
export function renderFacts(facts: Fact[], limit = 6000): string {
  const blocks: string[] = [];
  let used = 0;
  for (const [index, fact] of facts.entries()) {
    const output = fact.output.length > 1800 ? `${fact.output.slice(0, 1800)}\n…（输出被截断，完整内容在证据里）` : fact.output;
    const block = `### ${index + 1}. \`${fact.command}\`${fact.exitCode === undefined ? '' : ` → exit ${fact.exitCode}`}\n${fence(output)}`;
    if (used + block.length > limit) {
      blocks.push(`…（还有 ${facts.length - index} 条事实未在提示词里展开，完整内容见 run 的证据）`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n\n');
}

const fence = (text: string): string => {
  const longest = Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1));
  const barrier = '`'.repeat(longest);
  return `${barrier}\n${text}\n${barrier}`;
};
