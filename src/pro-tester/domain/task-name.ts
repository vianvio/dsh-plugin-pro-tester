/**
 * **派出去的子代理叫什么名字**（唯一的判据）。
 *
 * 起因（用户看到的现象）：子代理列表里一排「未命名的一次测试 · 测试缺口」——run 没写标题时
 * `start-run.ts` 落的默认标题是"未命名的一次测试"，于是**每个子代理的名字都不携带任何信息**：
 * 分不清是哪份仓库、哪次测试、哪个方向。用户问"能不能根据具体问题定义名称"，就是这件事。
 *
 * 名字的构成（三段，用 `｜` 与 `·` 分开，一眼能读）：
 *
 * ```
 * pro-tester｜agent-mesh · 重复代码（含已分叉）
 * pro-tester｜agent-mesh · 复核：/health 路由没有鉴权
 * ```
 *
 * * **前缀**：`pro-tester`——一眼知道这是谁派出来的（同一台机器上还跑着别的插件）；
 * * **范围**：run 标题**是默认占位符时不用它**，改用范围（仓库名 / 第一条路径 / 声称 / 提交记录条目）；
 * * **这件事**：任务自己的 label（方向名，或复核那条的"复核：<发现标题>"）。
 *
 * 两条纪律：**不发明信息**（拿不到范围就退回 run 标题，不编）、**长度收口**（子代理列表一行放得下，
 * 超出裁在"这件事"那一侧——范围比方向更能帮人认出来是哪个仓库）。
 */
import type { Run, Task } from './types.js';

/** `start-run.ts` 在没有标题时落的占位符：名字里不该出现它。 */
const PLACEHOLDER_TITLES = ['未命名的一次测试'];

const basename = (path: string): string => path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || path;

/** run 的"这是哪份范围"摘要：仓库名 → 第一条路径 → 声称 → 提交记录条数。拿不到就空。 */
export function scopeToken(run: Run): string {
  if (run.scope.repo) return basename(run.scope.repo);
  if (run.scope.paths?.length) return basename(run.scope.paths[0]!);
  const claim = run.scope.claim?.trim();
  if (claim) return claim.slice(0, 24);
  if (run.scope.targets?.length) return `提交记录 ${run.scope.targets.length} 项`;
  return '';
}

/**
 * 这次派出去的子代理的显示名。
 *
 * `run.title` 不是占位符时优先用它（人写的标题比自动摘要更准）；是占位符时用范围；
 * 两者都没有就只剩"这件事"（宁可短，也不要"未命名"这种噪声）。
 */
export function taskDisplayName(run: Run, task: Pick<Task, 'label'>): string {
  const title = run.title?.trim() ?? '';
  const meaningful = title && !PLACEHOLDER_TITLES.includes(title);
  const scope = meaningful ? title : scopeToken(run);
  const head = scope ? `pro-tester｜${scope}` : 'pro-tester';
  return `${head} · ${task.label}`.slice(0, 80);
}
