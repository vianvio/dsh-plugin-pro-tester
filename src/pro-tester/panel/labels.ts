/**
 * 面板上的文案表：阶段名与任务状态名。
 *
 * 阶段名**不在这里抄**——它来自 `method/skill.ts` 的 `PHASES`（同一份方法论，模型与面板读的是
 * 同一个定义）。这里只补两件面板独有的东西：`done`（阶段条走到头）与任务状态的中文。
 */
import { PHASES } from '../method/skill.js';

/** 阶段条的顺序：四个工作流阶段 + 完成。`done` 来自 run 的状态推导，不在 PHASES 里。 */
export const PHASE_ORDER: readonly string[] = [...PHASES.map((phase) => phase.id), 'done'];

const PHASE_LABELS: Record<string, string> = {
  ...Object.fromEntries(PHASES.map((phase) => [phase.id, phase.label])),
  done: '完成',
  note: '备注',
};

export const phaseLabel = (phase: string): string => PHASE_LABELS[phase] ?? phase;

export const TASK_LABELS: Record<'queued' | 'running' | 'ok' | 'failed' | 'aborted', string> = {
  queued: '排队',
  running: '跑着',
  ok: '完成',
  failed: '失败',
  aborted: '中止',
};

/** 任务状态 → 颜色。 */
export const taskColor = (state: string, colors: { ok: string; bad: string; accent: string; muted: string }): string =>
  state === 'ok' ? colors.ok : state === 'failed' ? colors.bad : state === 'running' ? colors.accent : colors.muted;
