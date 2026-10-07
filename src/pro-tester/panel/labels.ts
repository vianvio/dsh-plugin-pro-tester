/**
 * 面板上的文案表：阶段名与任务状态名。
 *
 * 阶段名**不在这里抄**——它来自 `method/skill.ts` 的 `PHASES`（同一份方法论，模型与面板读的是
 * 同一个定义）。这里只补两件面板独有的东西：`done`（阶段条走到头）与任务状态的中文。
 */
import { isTaskActive } from '../domain/run.js';
import { PHASES } from '../method/skill.js';
import type { Task } from '../domain/types.js';

/** 阶段条的顺序：四个工作流阶段 + 完成。`done` 来自 run 的状态推导，不在 PHASES 里。 */
export const PHASE_ORDER: readonly string[] = [...PHASES.map((phase) => phase.id), 'done'];

const PHASE_LABELS: Record<string, string> = {
  ...Object.fromEntries(PHASES.map((phase) => [phase.id, phase.label])),
  done: '完成',
  note: '备注',
};

export const phaseLabel = (phase: string): string => PHASE_LABELS[phase] ?? phase;

export const TASK_LABELS: Record<'queued' | 'running' | 'ok' | 'failed' | 'aborted', string> = {
  queued: '排队中',
  running: '执行中',
  ok: '已完成',
  failed: '失败',
  aborted: '已中止',
};

/** 任务状态 → 颜色。「在跑」的判据走 domain（`isTaskActive`），这里不再写第三份状态字面量判断。 */
export function taskColor(state: string, colors: { ok: string; bad: string; accent: string; muted: string }): string {
  if (state === 'ok') return colors.ok;
  if (state === 'failed' || state === 'aborted') return colors.bad;
  return isTaskActive({ state } as Task) ? colors.accent : colors.muted;
}
