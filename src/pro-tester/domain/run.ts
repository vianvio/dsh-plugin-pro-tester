/**
 * 一次 run 的**生命周期与摘要**：怎么建、范围怎么说、阶段怎么推。
 *
 * 阶段（`run.phase`）不手工写：它从状态**推**出来——有探针在跑就是分派阶段、都回收了就是验证阶段、
 * 出过报告就是完成。这样"推进阶段"不是每个调用点各自记得做的事，而是 `syncPhase()` 一处推出来的事实。
 */
import type { Phase, Run, RunScope, ScopeTarget } from './types.js';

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
 * 范围的一行摘要——面板抬头、报告抬头、`tester_status` 三处共用，免得各写一遍。
 *
 * 提交记录那条路**必须**从这里说：`scope.paths` 对 git 模式通常是空的，逐字读 paths
 * 会显示"（未指定）"——用户明明勾了提交，交付物却说范围没有来源。这正是这条规则存在的理由。
 */
export function describeScope(scope: RunScope): string {
  if (scope.targets?.length) {
    // 展开失败必须说出来——只给一个 label 会让人以为范围很正常（而探针其实拿不到具体文件）。
    const parts = scope.targets.map((target) =>
      target.error ? `${target.label || `仓库 ${target.name}`}（展开失败：${target.error}）` : target.label || `仓库 ${target.name}`,
    );
    return `${parts.join('；')}${scope.paths.length ? ` · 另看 ${scope.paths.join('、')}` : ''}`;
  }
  if (scope.paths.length) return scope.paths.join(' · ');
  if (scope.repo) return `仓库 ${scope.repo}`;
  // 按描述那条路：描述就是范围；留空才是"模型自行判断"。
  if (scope.mode === 'describe') return scope.claim?.trim() || '模型自行判断';
  return '未指定';
}

/**
 * 给探针看的一句话范围描述（`scope.targets` 的展开版）。
 *
 * 这是"测试要有来源"落地的地方：探针看到的必须是**具体的提交与文件**，而不是"随便看看这个目录"。
 * 纯文本渲染，所以留在 domain——不管范围是 git 展开出来的还是别的方式得到的，这里的说法只有一份。
 */
export function describeTargets(targets: ScopeTarget[]): string {
  if (!targets.length) return '';
  return targets
    .map((target) => {
      const where = `仓库 ${target.name}（${target.repo}）`;
      if (target.error) return `${where}：${target.label} —— **展开失败：${target.error}**（先把它修好再看，别猜）`;
      const parts = [`${where}：${target.label}`];
      if (target.base) parts.push(`基线：${target.base}`);
      if (target.commits.length) parts.push(`提交：${target.commits.slice(0, 20).map((commit) => `${commit.sha.slice(0, 8)} ${commit.subject.slice(0, 50)}`).join('；')}`);
      if (target.files.length) parts.push(`改动文件：${target.files.slice(0, 40).join(', ')}${target.files.length > 40 ? ` …（共 ${target.files.length} 个）` : ''}`);
      return parts.join('\n  ');
    })
    .join('\n');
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
  if (run.tasks.some((task) => task.state === 'queued' || task.state === 'running')) return 'dispatch';
  if (run.tasks.length || run.findings.length) return run.reportAt ? 'done' : 'verify';
  return 'scout';
}

/** 把推出来的阶段写回 run。所有改任务的变更都走这里，阶段因此不会落后于事实。 */
export function syncPhase(run: Run): Run {
  run.phase = phaseFor(run);
  return run;
}

export function formatMs(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}
