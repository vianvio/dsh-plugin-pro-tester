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
import { isFullyParsedLanguage } from './tokenize.js';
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

/** 把作用域里的 `.gitignore` 过滤机制状态转成可观测事实：生效了多少项或为什么降级，绝不静默。 */
export function ignoreFactsOf(scopes: FactScope[]): Fact[] {
  const facts: Fact[] = [];
  for (const scope of scopes) {
    const rep = scope.ignore;
    if (!rep) continue;
    if (rep.mechanism === 'git-check-ignore') {
      facts.push({
        command: 'pro-tester:facts/gitignore（.gitignore 过滤机制：git check-ignore 已生效）',
        output: rep.filteredCount > 0
          ? `依据 git check-ignore（.gitignore）已过滤 ${rep.filteredCount} 个被忽略的路径/目录，未纳入范围与事实采集。`
          : '依据 git check-ignore（.gitignore）检查完毕：本次范围内未发现被忽略的路径。',
        exitCode: 0,
      });
    } else {
      facts.push({
        command: 'pro-tester:facts/gitignore（.gitignore 过滤已降级）',
        output: `git check-ignore 不可用（${rep.reason ?? '未知原因'}），本次仅跳过内建 SKIP_DIRS 与隐藏目录，.gitignore 未生效。`,
        exitCode: 0,
      });
    }
  }
  return dedupeFacts(facts);
}

/**
 * 采集一次策略的事实。
 *
 * `source` 可以传（同一次分派里多个策略/作用域共用），不传就为本轮建一个——
 * **读完的文件不许在别的提供方那里"又读不到"**，所以缓存的读失败也会被如实列出来。
 */
/** 统计本次范围里「未被事实工具完整语法/测试解析的语言」占比，如实告知探针，绝不静默假装全覆盖。 */
export function languageCoverageFactsOf(scopes: FactScope[]): Fact[] {
  const allFiles = [...new Set(scopes.flatMap((scope) => scope.files))];
  if (!allFiles.length) return [];
  const partialByExt = new Map<string, number>();
  let partialTotal = 0;
  for (const file of allFiles) {
    if (isFullyParsedLanguage(file)) continue;
    partialTotal += 1;
    const ext = /\.[A-Za-z0-9]+$/.exec(file)?.[0]?.toLowerCase() ?? '(无后缀)';
    partialByExt.set(ext, (partialByExt.get(ext) ?? 0) + 1);
  }
  if (!partialTotal) return [];
  const pct = Math.round((partialTotal / allFiles.length) * 100);
  const breakdown = [...partialByExt.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([ext, count]) => `${ext}: ${count}`)
    .join('、');
  return [
    {
      command: 'pro-tester:facts/languages（语言解析覆盖说明）',
      output: `本次范围共 ${allFiles.length} 个源文件，其中 ${partialTotal} 个（${pct}%）属于当前事实工具仅做通用扫描、未做完整语法/依赖/测试解析的语言（${breakdown}）；当前完整解析覆盖 JS/TS/Python/Go/Rust，其余语言请探针结合对应生态工具核实。`,
      exitCode: 0,
    },
  ];
}

export async function collectFacts(strategy: Strategy, scopes: FactScope[], source: SourceAccess = createSourceAccess()): Promise<CollectResult> {
  const facts: Fact[] = [...ignoreFactsOf(scopes), ...languageCoverageFactsOf(scopes)];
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
    // 防御性清洗 NUL 字节：避免外部命令或异常输出夹带 `\u0000` 进入子代理提示词，导致下游 argv runner 启动失败。
    const command = fact.command.includes('\u0000') ? fact.command.replaceAll('\u0000', '\uFFFD') : fact.command;
    const rawOutput = fact.output.includes('\u0000') ? fact.output.replaceAll('\u0000', '\uFFFD') : fact.output;
    const output = rawOutput.length > 1800 ? `${rawOutput.slice(0, 1800)}\n…（输出被截断，完整内容在证据里）` : rawOutput;
    const block = commandBlock({ index, command, output, ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }) });
    if (used + block.length > limit) {
      blocks.push(`…（还有 ${facts.length - index} 条事实未在提示词里展开，完整内容见 run 的证据）`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n\n');
}
