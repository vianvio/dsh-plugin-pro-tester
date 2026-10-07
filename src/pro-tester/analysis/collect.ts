/**
 * 事实采集器：把一个策略绑定的事实工具，在本次测试的作用域上跑一遍。
 *
 * 四条纪律：
 *
 * * **采集失败也是事实**——失败原因会作为一条 exit≠0 的事实留下来，探针看得到"这份资料没拿到"，
 *   而不是以为"没有异常"；
 * * **事实不阻塞分派**——一个提供方崩了只损失那一份资料，探针照常出发；
 * * **一次采集共享一份源码读取**——所有提供方走同一个 `SourceAccess`（每个文件只读一次盘，
 *   剥注释/字面量与模块解析结果都复用）。这是纯优化：事实内容不因为共享缓存而改变；
 * * **同一个提供方在同一个作用域上只跑一次**——`size` 同时挂在 architecture / pattern / performance
 *   三个方向下，从前一次默认分派会跑三遍（还各带一次 `wc` 子进程）。`collectProviderFacts`
 *   是"按提供方采集"的入口，`dispatch/pool.ts` 用它跨策略去重。
 */
import { commandBlock } from '../method/text.js';
import { FACT_PROVIDERS } from './registry.js';
import { showPath } from './fs.js';
import { createSourceAccess, type SourceAccess } from './imports.js';
import type { Strategy } from '../domain/strategy.js';
import type { Fact, FactScope } from './types.js';

export interface CollectResult {
  facts: Fact[];
  /** 采集失败的提供方（也已经作为失败事实留在 `facts` 里）。 */
  failed: { provider: string; reason: string }[];
}

/** 同一份事实（命令 + 输出逐字相同）只留一条：多个提供方各自附的"范围里读不了"汇总句会重复。 */
export function dedupeFacts(facts: Fact[]): Fact[] {
  const seen = new Set<string>();
  const out: Fact[] = [];
  for (const fact of facts) {
    const key = `${fact.command}\u0000${fact.output}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fact);
  }
  return out;
}

/**
 * 按**提供方**采集一遍（跨所有作用域）。
 *
 * 这是去重的单位：同一个 `factId` 在一次分派里只跑一次，结果给所有引用它的策略复用。
 * 读不动的文件在这里汇成一条"范围层"的事实——各提供方自己也会说，但这份是范围的清单。
 */
export async function collectProviderFacts(factId: string, scopes: FactScope[], source: SourceAccess = createSourceAccess()): Promise<CollectResult> {
  const facts: Fact[] = [];
  const failed: { provider: string; reason: string }[] = [];
  const provider = FACT_PROVIDERS[factId];
  if (!provider) return { facts, failed: [{ provider: factId, reason: '没有登记这个事实提供方' }] };

  for (const scope of scopes) {
    try {
      facts.push(...(await provider.collect(scope, source)));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failed.push({ provider: factId, reason });
      facts.push({ command: `pro-tester:facts/${factId}`, output: `事实采集失败：${reason}`, exitCode: 1 });
    }
  }

  // 范围里读不动的文件：**单独汇一条事实**。证据链自己漏掉一个文件，必须有人把它说出来
  // （从前 readText 把读不了压成空串，文件就消失了）。
  const scopeFiles = [...new Set(scopes.flatMap((scope) => scope.files))];
  const unreadable = source.unreadableOf(scopeFiles);
  if (unreadable.length) {
    const root = scopes[0]?.root ?? process.cwd();
    facts.push({
      command: 'pro-tester:facts（范围里读不了的源文件：下面每一行的文件都没有进入任何一份事实）',
      output: unreadable.map(({ file, reason }) => `读不了，未计入：${showPath(root, file)}：${reason}`).join('\n'),
      exitCode: 0,
    });
  }
  return { facts, failed };
}

/**
 * 采集一次策略的事实。
 *
 * `source` 可以传（同一次分派里多个策略/作用域共用），不传就为本轮建一个——
 * **读完的文件不许在别的提供方那里"又读不到"**，所以缓存的读失败也会被如实列出来。
 */
export async function collectFacts(strategy: Strategy, scopes: FactScope[], source: SourceAccess = createSourceAccess()): Promise<CollectResult> {
  const facts: Fact[] = [];
  const failed: { provider: string; reason: string }[] = [];
  if (!scopes.length) return { facts, failed };

  for (const ref of strategy.facts) {
    const result = await collectProviderFacts(ref.id, scopes, source);
    facts.push(...result.facts);
    failed.push(...result.failed);
  }
  return { facts: dedupeFacts(facts), failed };
}

/** 把事实渲染成探针提示词里的一块（有上限：提示词不是证据仓库，证据在 run 里）。 */
export function renderFacts(facts: Fact[], limit = 6000): string {
  const blocks: string[] = [];
  let used = 0;
  for (const [index, fact] of facts.entries()) {
    const output = fact.output.length > 1800 ? `${fact.output.slice(0, 1800)}\n…（输出被截断，完整内容在证据里）` : fact.output;
    const block = commandBlock({ index, command: fact.command, output, ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }) });
    if (used + block.length > limit) {
      blocks.push(`…（还有 ${facts.length - index} 条事实未在提示词里展开，完整内容见 run 的证据）`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n\n');
}
