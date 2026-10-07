/**
 * 老 run 文件的兼容：缺字段时补上，别让面板读到 `undefined.findings`。
 *
 * 面板是只读观察面，"打开时因为一个旧文件整页报错"是不可接受的——所以正常化放在读盘之后、
 * 任何消费者之前。
 *
 * 两条纪律（都是真发现）：
 *
 * 1. **合法 JSON 不等于一份 run**。`'"just a string"'` 展开后是字符下标为键的假对象、
 *    `{}` 是 id 缺失的假 run——它们会一路装进内存，面板显示一份不存在的测试。形状不对就抛，
 *    由 `RunStore.load` 走"读不出来"那条路（留痕、不当成 run）。
 * 2. **枚举值要收进合法集合**。老/损坏文件里的 `kind: 'legacy-kind'` 会让 scorecard 的
 *    `byKind[finding.kind] += 1` 从 undefined 变成 NaN（JSON 里就是 null），面板与报告跟着输出脏数据。
 */
import { syncPhase } from '../domain/run.js';
import { normalizePlanItem } from '../domain/plan.js';
import {
  FINDING_KINDS, SEVERITIES,
  type CheckResult, type CheckStatus, type Finding, type FindingKind, type Run, type ScopeTarget, type Severity,
  type Task, type TaskState,
} from '../domain/types.js';

/** 形状不对时抛这个：`RunStore.load` 会把它记成"这个文件读不出来"（附路径与原因）。 */
export class NotARunError extends Error {
  constructor(reason: string) {
    super(`这不是一份 run：${reason}`);
    this.name = 'NotARunError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMissing = (value: unknown): boolean => value === undefined || value === null;

/** 顶层数组：缺了补空，写错了（字符串/对象）说明文件坏了——不能悄悄换成空数组，那会吞掉半份记录。 */
function arrayOf<T>(value: unknown, field: string): T[] {
  if (isMissing(value)) return [];
  if (!Array.isArray(value)) throw new NotARunError(`${field} 不是数组（是 ${typeof value}）`);
  return value as T[];
}

const TASK_STATES: readonly TaskState[] = ['queued', 'running', 'ok', 'failed', 'aborted'];
const CHECK_STATUSES: readonly CheckStatus[] = ['fixed', 'unfixed', 'unclear', 'obsolete'];

function taskOf(raw: unknown, index: number): Task {
  const task = isRecord(raw) ? raw : {};
  const state = task.state as TaskState;
  return {
    ...(task as unknown as Task),
    state: TASK_STATES.includes(state) ? state : 'failed',
    findingIds: arrayOf<string>(task.findingIds, `tasks[${index}].findingIds`),
    evidenceIds: arrayOf<string>(task.evidenceIds, `tasks[${index}].evidenceIds`),
    commandsRun: typeof task.commandsRun === 'number' && Number.isFinite(task.commandsRun) ? task.commandsRun : 0,
  };
}

function findingOf(raw: unknown, index: number): Finding {
  const finding = isRecord(raw) ? raw : {};
  const kind = finding.kind as FindingKind;
  const severity = finding.severity as Severity;
  return {
    ...(finding as unknown as Finding),
    // 未知枚举值归一化：统计与排序都按合法集合走，绝不产生 NaN 键。
    kind: FINDING_KINDS.includes(kind) ? kind : 'risk',
    severity: SEVERITIES.includes(severity) ? severity : 'minor',
    evidenceLevel: finding.evidenceLevel === 'verified' ? 'verified' : 'static',
    evidenceIds: arrayOf<string>(finding.evidenceIds, `findings[${index}].evidenceIds`),
  };
}

function checkResultOf(raw: unknown): CheckResult {
  const result = isRecord(raw) ? raw : {};
  const status = result.status as CheckStatus;
  return {
    ...(result as unknown as CheckResult),
    status: CHECK_STATUSES.includes(status) ? status : 'unclear',
    ...(result.evidenceIds === undefined ? {} : { evidenceIds: arrayOf<string>(result.evidenceIds, 'checklist.results[].evidenceIds') }),
  };
}

export function normalizeRun(input: unknown): Run {
  if (!isRecord(input)) throw new NotARunError(`顶层不是对象（是 ${Array.isArray(input) ? '数组' : typeof input}）`);
  if (typeof input.id !== 'string' || !input.id.trim()) throw new NotARunError('缺少 id');
  if (!isMissing(input.scope) && !isRecord(input.scope)) throw new NotARunError('scope 不是对象');

  const run = input as unknown as Run;
  const scope = isRecord(input.scope) ? input.scope : {};
  const checklist = isRecord(input.checklist) ? input.checklist : undefined;
  const results = checklist && isRecord(checklist.results) ? checklist.results : undefined;

  const normalized: Run = {
    ...run,
    title: typeof run.title === 'string' ? run.title : '(没有标题)',
    scope: { ...(scope as unknown as Run['scope']), paths: arrayOf<string>(scope.paths, 'scope.paths'), targets: arrayOf<ScopeTarget>(scope.targets, 'scope.targets') },
    tasks: arrayOf<unknown>(input.tasks, 'tasks').map(taskOf),
    findings: arrayOf<unknown>(input.findings, 'findings').map(findingOf),
    evidence: arrayOf<Run['evidence'][number]>(input.evidence, 'evidence'),
    // 方案：老 run 里是字符串（一句话）——照常读回来，标成「还只是描述」（code 为空）。
    plan: {
      unit: arrayOf<unknown>(isRecord(input.plan) ? input.plan.unit : undefined, 'plan.unit').map((item, index) => normalizePlanItem(item, `unit_${index}`)),
      e2e: arrayOf<unknown>(isRecord(input.plan) ? input.plan.e2e : undefined, 'plan.e2e').map((item, index) => normalizePlanItem(item, `e2e_${index}`)),
    },
    events: arrayOf<Run['events'][number]>(input.events, 'events'),
    ...(checklist
      ? {
          checklist: {
            ...(checklist as Run['checklist']),
            ...(Array.isArray(checklist.dismissed) ? { dismissed: checklist.dismissed.filter((id): id is string => typeof id === 'string') } : {}),
            ...(results ? { results: Object.fromEntries(Object.entries(results).map(([id, result]) => [id, checkResultOf(result)])) } : {}),
          },
        }
      : {}),
  };
  // 阶段从状态推：老文件里写着的未知 phase 不该成为面板上的一格空白。
  return syncPhase(normalized);
}
