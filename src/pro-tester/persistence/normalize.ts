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
 * 3. **读盘也要脱敏**。老 run 是在归档那道防线之前存下来的，磁盘上就有明文 token；读回后任何消费者
 *    （面板、报告、复制报告）都会原样转发。所以抹除放在**读进来这一步**，而不是指望每个出口各抹一次。
 */
import { syncPhase } from '../domain/run.js';
import { normalizeFixLoop } from '../domain/fix-loop.js';
import { normalizeCase } from '../domain/case.js';
import { redactSecrets } from '../domain/redact.js';
import { normalizePlanItem } from '../domain/plan.js';
import {
  CHECK_STATUSES, FINDING_KINDS, SEVERITIES, TASK_STATES,
  type CheckResult, type CheckStatus, type Finding, type FindingKind, type Run, type RunEvent, type ScopeTarget, type Severity,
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

/**
 * 认不出来的任务状态 → `failed`：五个状态里只有 `ok` 声称成功、`queued`/`running` 声称在跑
 * （这两个都会让面板去等它），`aborted` 是有名字的中止。**认不出来的那个必须按"没成功"处理**，
 * 所以这一处保留兜底——它的错只是保守，不会把没做完的活报成做完了。
 */
function taskStateOf(raw: unknown): TaskState {
  return (TASK_STATES as readonly unknown[]).includes(raw) ? (raw as TaskState) : 'failed';
}

function taskOf(raw: unknown, index: number): Task {
  const task = isRecord(raw) ? raw : {};
  return {
    ...(task as unknown as Task),
    state: taskStateOf(task.state),
    findingIds: arrayOf<string>(task.findingIds, `tasks[${index}].findingIds`),
    evidenceIds: arrayOf<string>(task.evidenceIds, `tasks[${index}].evidenceIds`),
    commandsRun: typeof task.commandsRun === 'number' && Number.isFinite(task.commandsRun) ? task.commandsRun : 0,
  };
}

function findingOf(raw: unknown, index: number): Finding {
  const finding = isRecord(raw) ? raw : {};
  const kind = finding.kind as FindingKind;
  const severity = finding.severity as Severity;
  // 用例（老 run 里没有这个字段）：半截对象一律规整，缺 code 就是"还只是描述"。
  const item = normalizeCase(finding.case);
  return {
    ...(finding as unknown as Finding),
    // 未知枚举值归一化：统计与排序都按合法集合走，绝不产生 NaN 键。
    kind: FINDING_KINDS.includes(kind) ? kind : 'risk',
    severity: SEVERITIES.includes(severity) ? severity : 'minor',
    evidenceLevel: finding.evidenceLevel === 'verified' ? 'verified' : 'static',
    evidenceIds: arrayOf<string>(finding.evidenceIds, `findings[${index}].evidenceIds`),
    ...(item ? { case: item } : { case: undefined }),
  };
}

/**
 * 一条复核结论：**认不出来的状态直接丢掉这一条**（它回到"待检查"），绝不换成 `unclear`。
 *
 * 为什么这么严：`unclear` 是一句**结论**——"复核者拿不准"。把一个认不出来的值写成它，等于替
 * 复核者说了一句他没说过的话，而面板与报告都会照着显示。丢掉则如实：这条没有可用的复核结论，
 * 回到待检查，可以再核一次（丢掉的痕迹由 `withDroppedVerdicts` 写进时间线）。
 *
 * 为什么不是抛 `NotARunError`：那会让整份 run 被 `RunStore.load` 改名留档——一条枚举值的错
 * 不该让人丢掉整次测试的记录。
 */
function checkResultOf(raw: unknown): CheckResult | undefined {
  const result = isRecord(raw) ? raw : {};
  if (!(CHECK_STATUSES as readonly unknown[]).includes(result.status)) return undefined;
  return {
    ...(result as unknown as CheckResult),
    status: result.status as CheckStatus,
    ...(result.evidenceIds === undefined ? {} : { evidenceIds: arrayOf<string>(result.evidenceIds, 'checklist.results[].evidenceIds') }),
  };
}

/** 丢掉的复核结论在时间线上留一行（同一条不重复记：读盘是反复发生的）。 */
const DROPPED_PREFIX = '待检查清单里有认不出来的复核结论';

function withDroppedVerdicts(events: RunEvent[], dropped: string[]): RunEvent[] {
  if (!dropped.length) return events;
  const message = `${DROPPED_PREFIX}（${dropped.join('、')}）：这些记录已丢弃，对应的发现回到「待检查」——认不出来的结论不能顶替成「说不清」，那是在替复核者说话。`;
  if (events.some((event) => event.message === message)) return events;
  return [...events, { at: Date.now(), phase: 'note', message }];
}

export function normalizeRun(input: unknown): Run {
  if (!isRecord(input)) throw new NotARunError(`顶层不是对象（是 ${Array.isArray(input) ? '数组' : typeof input}）`);
  if (typeof input.id !== 'string' || !input.id.trim()) throw new NotARunError('缺少 id');
  if (!isMissing(input.scope) && !isRecord(input.scope)) throw new NotARunError('scope 不是对象');

  const run = input as unknown as Run;
  const scope = isRecord(input.scope) ? input.scope : {};
  const fixLoop = normalizeFixLoop(input.fixLoop);
  const checklist = isRecord(input.checklist) ? input.checklist : undefined;
  const results = checklist && isRecord(checklist.results) ? checklist.results : undefined;
  // 规整时丢掉的那些（状态认不出来）：键值对留下能认的，丢掉的在时间线上写清是哪几条。
  const kept: [string, CheckResult][] = [];
  const dropped: string[] = [];
  for (const [id, result] of Object.entries(results ?? {})) {
    const item = checkResultOf(result);
    if (item) kept.push([id, item]);
    else dropped.push(`${id}（状态是 ${JSON.stringify((result as { status?: unknown })?.status)}）`);
  }

  const normalized: Run = {
    ...run,
    sessionId: typeof run.sessionId === 'string' && run.sessionId.trim() ? run.sessionId.trim() : undefined,
    title: typeof run.title === 'string' ? run.title : '(没有标题)',
    // 报告落点：形状不对就当"没记下来"（老 run 里根本没有这个字段）——不抛，丢一份报告的路径不该让
    // 整次测试读不出来；没有它时行为退回从前（回执里只说"出过报告"，让人用面板的「复制报告」）。
    reportPath: typeof run.reportPath === 'string' && run.reportPath.trim() ? run.reportPath.trim() : undefined,
    // 报告抬头那份「生成时间」的来源：形状不对就当没有（渲染侧会退回"现在"这一种口径）。
    reportWrittenAt: typeof run.reportWrittenAt === 'number' && Number.isFinite(run.reportWrittenAt) ? run.reportWrittenAt : undefined,
    scope: { ...(scope as unknown as Run['scope']), paths: arrayOf<string>(scope.paths, 'scope.paths'), targets: arrayOf<ScopeTarget>(scope.targets, 'scope.targets') },
    tasks: arrayOf<unknown>(input.tasks, 'tasks').map(taskOf),
    findings: arrayOf<unknown>(input.findings, 'findings').map(findingOf),
    evidence: arrayOf<Run['evidence'][number]>(input.evidence, 'evidence').map((item) => ({ ...item, command: redactSecrets(item.command), output: redactSecrets(item.output), ...(item.cwd === undefined ? {} : { cwd: redactSecrets(item.cwd) }) })),
    // 方案：老 run 里是字符串（一句话）——照常读回来，标成「还只是描述」（code 为空）。
    plan: {
      unit: arrayOf<unknown>(isRecord(input.plan) ? input.plan.unit : undefined, 'plan.unit').map((item, index) => normalizePlanItem(item, `unit_${index}`)),
      e2e: arrayOf<unknown>(isRecord(input.plan) ? input.plan.e2e : undefined, 'plan.e2e').map((item, index) => normalizePlanItem(item, `e2e_${index}`)),
    },
    events: withDroppedVerdicts(arrayOf<RunEvent>(input.events, 'events'), dropped),
    ...(fixLoop ? { fixLoop } : {}),
    ...(checklist
      ? {
          checklist: {
            ...(checklist as Run['checklist']),
            ...(Array.isArray(checklist.dismissed) ? { dismissed: checklist.dismissed.filter((id): id is string => typeof id === 'string') } : {}),
            // **结果表整份重建**（不是"有保留项时才换"）：只在 `kept.length` 时覆盖会漏掉一种情形——
            // 磁盘上**全部**结论都是不认识的值时，上面那句 `...checklist` 会把原始表整个漏下去，
            // 认不出来的状态于是原样回到面板（`checkStatusLabel` 对它给不出标签）。判据仍是同一份：
            // 认不出来的丢掉 + 时间线留痕，不管它是唯一一条还是一堆里的一条。
            ...(results === undefined ? {} : { results: Object.fromEntries(kept) }),
          },
        }
      : {}),
  };
  // 阶段从状态推：老文件里写着的未知 phase 不该成为面板上的一格空白。
  return syncPhase(normalized);
}
