/**
 * 一次 run 的**生命周期与摘要**：怎么建、范围怎么说、阶段怎么推。
 *
 * 阶段（`run.phase`）不手工写：它从状态**推**出来——有探针在跑就是分派阶段、都回收了就是验证阶段、
 * 出过报告就是完成。这样"推进阶段"不是每个调用点各自记得做的事，而是 `syncPhase()` 一处推出来的事实。
 */
import type { Phase, Run, RunMode, RunScope, ScopeTarget, Task } from './types.js';

export const EMPTY_RUN = (id: string, title: string, scope: RunScope): Run => ({
  id,
  title,
  scope,
  phase: 'scout',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  tasks: [],
  findings: [],
  evidence: [],
  plan: { unit: [], e2e: [] },
  events: [],
});

/**
 * 工作流的四个阶段：面板的阶段条、报告里的阶段名、以及给模型看的流程，读的都是这一份。
 *
 * 放在 domain 而不是 `method/skill.ts`：它是**数据**（阶段 id + 显示名 + 一句话提示），
 * 而 `method/` 是给探针读的正文。面板只要显示名，从前却因为它在 method 里而把整段 skill 正文
 * 一起拉进客户端包（真发现）。
 */
export const PHASES = [
  { id: 'scout', label: '侦察', hint: '先看真实入口与真实数据，不猜' },
  { id: 'dispatch', label: '并行分派', hint: '按模块切片，多个子代理同时跑' },
  { id: 'verify', label: '验证', hint: '每条发现都要有跑过的命令与输出' },
  { id: 'report', label: '报告', hint: '可复现 bug 列表 + 方案 + 改进意见' },
] as const;

/**
 * 一条发现/一次派发属于哪个**分析方向**：按它的来源任务取方向名；宿主自己记的算"宿主"。
 *
 * 放在 domain 而不是各自算：报告的方向汇总、面板的发现筛选、状态里的下一步都读同一份——
 * 判据只有一句（来源任务 → 它的 `strategyLabel`），三处各写一遍迟早给出不同答案。
 */
export function directionOf(run: Pick<Run, 'tasks'>, source: string): string {
  const task = run.tasks.find((candidate) => candidate.id === source);
  return task?.strategyLabel ?? (source === 'host' ? HOST_DIRECTION : CUSTOM_DIRECTION);
}

/**
 * 非探针的两个来源名（`directionOf` 的另外两个出口）。
 *
 * 导出它们是因为面板的筛选行要按同一份顺序排方向标签：从前 `panel/finding-filters.ts` 自己抄了
 * '宿主'/'自定义探针' 两个字面串——改名时只改一边，那两个标签就会静默排到末尾。
 */
export const HOST_DIRECTION = '宿主';
export const CUSTOM_DIRECTION = '自定义探针';

/** 任务的**活跃**态：派出去了但还没落定。这两个值合起来只有一个含义——"在跑"。 */
export const ACTIVE_STATES = ['queued', 'running'] as const;

/**
 * 这条任务**在跑吗**（排队或运行中）——全仓库唯一的判据。
 *
 * 为什么要收成一份：这个判断散过 7 处（阶段推导、宿主重启的遗留清理、面板轮询与逐条 loading、
 * 报告的方向覆盖、tester_status 的下一步建议、verify 的名存实亡判据），每处各写一遍 `state === …`。
 * 它们判断的是**同一件事**，却没有任何机制保证一致——加一个状态变体（比如 `paused`）时，七处会各错一遍，
 * 而且错得各不相同。现在只有这一个函数说了算；`test/architecture.test.ts` 会把别处的重复写法拦下来。
 */
export function isTaskActive(task: Pick<Task, 'state'>): boolean {
  return task.state === 'queued' || task.state === 'running';
}

/** run 里有没有在跑的探针/复核（与 `isTaskActive` 同一判据）。 */
export function hasActiveTasks(run: Pick<Run, 'tasks'>): boolean {
  return run.tasks.some(isTaskActive);
}

/**
 * 「那个会话的主对话现在在干活吗」——面板上动作按钮的 loading 读它。
 *
 * 输入是**活代理的 `status`**（DSH 的 `AgentStatus`：`idle | running`），由宿主在 `pro-tester/state`
 * 里原样带给面板。读不到（会话不在内存里、老宿主没有这一项）就是 `false`——不假装它在忙，
 * 按钮照常可点，而不是永远转着。
 */
export function agentWorking(status: unknown): boolean {
  return status === 'running';
}

/**
 * 一条任务**落定之后**的结局：完成 / 失败 / 已中止。
 *
 * 为什么要有这一层：`TaskState` 有四个落定值之外的语义（`queued`/`running` 是在跑），而
 * 「完成 / 失败 / 已中止」是**报告、面板、待检查清单都要用的同一个问题**。从前每处自己判
 * （`task.state === 'ok'` / `=== 'failed'` / `=== 'aborted'` 各写各的），于是同一份 run 在报告抬头
 * 显示"1 完成 / 1 失败"、在面板显示"失败 2"——`aborted` 没有归宿（真发现 f_041f6de4）。
 * 现在结局只有这一个判据，统计口径是 `taskTally`，展示口径由它推。
 */
export type TaskOutcome = 'ok' | 'failed' | 'aborted';

/** 任务结局；还在跑（排队/运行中）返回 `active`——它不是结局，但在统计里也要有归宿。 */
export function taskOutcome(task: Pick<Task, 'state'>): TaskOutcome | 'active' {
  // 判据本身写成显式两个值（不是调 `isTaskActive`）：这里需要 TS 把 `task.state` 收窄成结局，
  // 而跨函数的 `boolean` 判据做不到这一点。
  if (task.state === 'queued' || task.state === 'running') return 'active';
  return task.state;
}

/** 跑成了（唯一判据）。 */
export function taskSucceeded(task: Pick<Task, 'state'>): boolean {
  return taskOutcome(task) === 'ok';
}

/** 落定但没有跑成：`failed` 与 `aborted` 都算（唯一判据）。 */
export function taskFailed(task: Pick<Task, 'state'>): boolean {
  const outcome = taskOutcome(task);
  return outcome === 'failed' || outcome === 'aborted';
}

/** 任务结局统计：每一项都有归宿，`ok + failed + aborted + active === total` 恒成立。 */
export interface TaskTally {
  total: number;
  ok: number;
  failed: number;
  aborted: number;
  active: number;
}

export function taskTally(tasks: Pick<Task, 'state'>[]): TaskTally {
  const tally: TaskTally = { total: tasks.length, ok: 0, failed: 0, aborted: 0, active: 0 };
  for (const task of tasks) {
    const outcome = taskOutcome(task);
    if (outcome === 'active') tally.active += 1;
    else tally[outcome] += 1;
  }
  return tally;
}

/** 结局统计的一行人话（面板抬头与报告抬头共用，省得两处各拼一遍、分项对不上）。 */
export function tallyLine(tally: TaskTally): string {
  const parts: string[] = [];
  if (tally.ok) parts.push(`完成 ${tally.ok}`);
  if (tally.failed) parts.push(`失败 ${tally.failed}`);
  if (tally.aborted) parts.push(`已中止 ${tally.aborted}`);
  if (tally.active) parts.push(`在跑 ${tally.active}`);
  return `探针 ${tally.total} 个${parts.length ? `（${parts.join(' / ')}）` : ''}`;
}

/**
 * 现在处在哪个阶段——**从 run 的状态推**，不是谁记得写的一笔账。
 *
 * * 没有探针、也没有发现 → `scout`（侦察）；
 * * 还有探针在跑 → `dispatch`（并行分派）；
 * * 都回收了、还没出报告 → `verify`（验证）；
 * * 出过报告（`reportAt`）→ `done`（流程走完）。
 */
export function phaseFor(run: Pick<Run, 'tasks' | 'findings' | 'reportAt'>): Phase {
  if (hasActiveTasks(run)) return 'dispatch';
  if (run.tasks.length || run.findings.length) return run.reportAt ? 'done' : 'verify';
  return 'scout';
}

/** 把推出来的阶段写回 run。所有改任务的变更都走这里，阶段因此不会落后于事实。 */
export function syncPhase(run: Run): Run {
  run.phase = phaseFor(run);
  return run;
}

/** 一个方向（或一条自定义探针）的**现状**：最新一次尝试，以及一共派过几次。 */
export interface LatestAttempt {
  task: Task;
  /** 这个方向一共派过几次（含这一次）：列表上要能看出"重跑过"。 */
  attempts: number;
}

/**
 * 每个方向的**最新一次**探针——探针列表是"策略状态"，不是操作记录。
 *
 * `run.tasks` 只追加：重跑过的方向会留下多条。但面板上那块叫「探针（并行）」，读的人问的是
 * "这个方向现在什么状态"；把历史一次一次铺开，就会出现两张「测试缺口」（一张失败、一张在跑），
 * 让人以为同一个方向同时跑了两个探针。历史不丢——它在时间线与报告的「过程」里。
 *
 * 分组键：有方向的按方向；自定义探针没有方向，各算一条（按任务 id），不会被合并。
 */
export function latestAttempts(run: Pick<Run, 'tasks'>): LatestAttempt[] {
  const byKey = new Map<string, LatestAttempt>();
  for (const task of run.tasks) {
    // tasks 只追加（`startTask` 是 push），所以后面遇到的就是更新的那一次。
    const key = task.strategy ? `strategy:${task.strategy}` : `task:${task.id}`;
    const known = byKey.get(key);
    if (known) {
      known.task = task;
      known.attempts += 1;
    } else {
      byKey.set(key, { task, attempts: 1 });
    }
  }
  return [...byKey.values()];
}

export function formatMs(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}
