/**
 * 「开一次测试」这个**用例**：范围构造 → 建 run → 写开跑事件。只有这一份。
 *
 * 为什么单独成模块：这段 construction 曾经在工具（`tools/run.ts`）与面板（`panel-rpc/handlers.ts`）
 * 各写一份，然后真的分叉了——claim 被面板的 description 盖掉、未知方向一边被参数 schema 拒、
 * 一边静默过滤（真发现的原文："两种入口写出来的形状只有一种"）。现在两边调同一个函数：
 * 同一意图造出来的 scope / 标题 / 开跑事件逐字一致。
 *
 * **不在这里"立刻派探针"**：那是两条入口各自的策略——面板的新建就是"开始"（前面没有人替它决定），
 * 而 `tester_run` 前面站着模型，它可能先看 targets 再收窄方向（见 docs/design.md 第六节）。
 * 派不派由调用方决定，这里只管把 run 造对。
 */
import { buildScope, type RunMode } from '../domain/scope.js';
import { strategyIdOf } from '../domain/strategy.js';
import { createRun, pushEvent } from '../persistence/mutations.js';
import type { RunStore } from '../persistence/run-store.js';
import type { Run, ScopeTarget } from '../domain/types.js';

export interface StartRunInput {
  sessionId?: string;
  /** 工作区根：没给 repo/paths/targets 时，它就是"整个仓库"。 */
  cwd: string;
  /** 测试模式：按提交记录 / 按描述 / 测试套件治理（`.pro-tester/cases/`）。 */
  mode?: RunMode;
  /** 这次测什么，一句话；不给就按 mode / description / targets 推。 */
  title?: string;
  /** 按描述那条路的原文（也会进开跑事件）。 */
  description?: string;
  /** 要验证的声称；不给就用描述（面板没有单独的 claim 入口，描述就是声称）。 */
  claim?: string;
  paths?: string[];
  repo?: string;
  /** 按提交记录那条路：**已经展开好**的目标（展开失败的错误在 `target.error` 里）。 */
  targets?: ScopeTarget[];
  /** 这次要跑的方向（收窄）；不给 = 按模式走默认方向。合法性由调用方先校验过。 */
  strategies?: string[];
}

export interface StartRunResult {
  run: Run;
  /** 开跑那句话：面板/工具的回执与日志都引用它，别再各写一遍。 */
  started: string;
}

export async function startRun(
  deps: { store: RunStore; log?: (message: string, data?: Record<string, unknown>) => void },
  input: StartRunInput,
): Promise<StartRunResult> {
  const targets = input.targets ?? [];
  const description = input.description?.trim() ?? '';
  const scope = buildScope({
    cwd: input.cwd,
    ...(input.mode ? { mode: input.mode } : {}),
    targets,
    paths: input.paths ?? [],
    ...(input.repo ? { repo: input.repo } : {}),
    claim: input.claim?.trim() || description,
    ...(input.strategies?.length ? { strategies: input.strategies } : {}),
  });
  const mode = scope.mode;
  const title =
    input.title?.trim() ||
    description ||
    (mode === 'governance' ? '测试套件治理（.pro-tester/cases/）' : targets.length ? `提交记录：${targets.length} 项` : '未命名的一次测试');
  const run = createRun(title, scope);
  if (input.sessionId?.trim()) run.sessionId = input.sessionId.trim();
  const started =
    mode === 'git'
      ? `从提交记录开始一次测试：${targets.map((target) => target.label || target.name).join('；')}`
      : mode === 'governance'
        ? `开始测试套件治理：盘点并整合 .pro-tester/cases/（范围根：${scope.repo}）`
        : description
          ? `开始一次测试：${description}（范围根：${scope.repo}）`
          : `开始一次测试：没有给范围，由模型自行判断（范围根：${scope.repo}）`;
  pushEvent(run, 'scout', started, {
    mode,
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    ...(targets.length ? { targets: targets.map((target) => ({ repo: target.name, kind: target.kind, ...(target.ref ? { ref: target.ref } : {}), files: target.files.length })) } : {}),
  });
  deps.store.set(run);
  await deps.store.persist();
  deps.log?.('开始一次测试', { runId: run.id, sessionId: run.sessionId, title: run.title, mode, targets: targets.length });
  return { run, started };
}

/** 方向清单的合法性检查**只有这一份**：面板与工具都先过它，未知方向一律拒（不静默丢）。 */
export function splitStrategies(requested: readonly string[], known: readonly string[]): { strategies: string[]; unknown: string[] } {
  const strategies: string[] = [];
  const unknown: string[] = [];
  for (const id of requested) {
    // 旧方向 id 先归一化（`implementation` → `behavior`），再判合法性：**不认识的一律拒**，不静默丢。
    const resolved = strategyIdOf(id) ?? id;
    if (known.includes(resolved)) strategies.push(resolved);
    else unknown.push(id);
  }
  return { strategies, unknown };
}
