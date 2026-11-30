/**
 * run 的**增量表示**：只记"这次改了什么"（真发现 f_e2971854 的根治件）。
 *
 * 背景：run 是一个大对象（任务带提示词、发现带全文、事件最多 300 条），而 `mutate` 每改一处就整份
 * 落盘一次——104 个任务/69 条发现的真实形态下，一次改任务状态要重写 1MB 多。这里把"改了什么"
 * 算出来：标量字段按字段、keyed 数组（tasks/findings/evidence）按 id 增删改、事件按"从队首丢几条 +
 * 追加几条"，于是**落盘字节与这次改动成正比**；run 主体只在增量攒到阈值时写一次完整快照（见
 * `run-journal.ts`）。
 *
 * 两个旁路文件让增量保持小：
 *
 * * 证据输出 → `evidence-file.ts`（append-only）；
 * * 探针提示词 → `prompt-file.ts`（append-only；任务重试要用它，所以不能丢）。
 *
 * 增量是**绝对值补丁**（put 里是改后的完整条目），不是相对 diff——重放同一份增量不会把状态改回去。
 */
import type { Evidence, Finding, Run, Task } from '../domain/types.js';

/** 落盘用的瘦身条目：输出与提示词走旁路文件，主体只留元数据。 */
export const slimTask = (task: Task): Task => ({ ...task, prompt: '' });
export const slimEvidence = (item: Evidence): Evidence => ({ ...item, output: '' });
export const slimRun = (run: Run): Run => ({ ...run, tasks: run.tasks.map(slimTask), evidence: run.evidence.map(slimEvidence) });

/**
 * 标量字段：整段比对，只把变了的塞进 `set`（`updatedAt` 每次 mutate 都变，所以增量从不空转）。
 *
 * `reportPath` / `reportWrittenAt` 在里面：出报告时会新出现或变一次，读盘重放要能把它们带回来
 * （否则面板与 `tester_status` 只知道"出过报告"，不知道报告在哪、也不知道它是哪一刻写出来的）。
 */
const SCALAR_KEYS = ['id', 'sessionId', 'title', 'scope', 'phase', 'createdAt', 'updatedAt', 'reportAt', 'reportPath', 'reportWrittenAt'] as const;

type KeyedPatch<T> = { put?: T[]; del?: string[] };

export interface RunDelta {
  /** 这份增量的基线是哪个 run（同名文件被复用/换 run 时，别把上一份的增量重放到新 run 上）。 */
  runId: string;
  /** 单调递增的版本号：快照里带 `__rev`，只重放比它大的增量。 */
  rev: number;
  /** 变了的标量字段。 */
  set?: Record<string, unknown>;
  plan?: Run['plan'];
  checklist?: Run['checklist'] | null;
  tasks?: KeyedPatch<Task>;
  findings?: KeyedPatch<Finding>;
  evidence?: KeyedPatch<Evidence>;
  /** 事件：`drop` 从队首丢几条再追加；整体换掉时用 `replace`。 */
  events?: { drop?: number; append?: Run['events']; replace?: Run['events'] };
}

export interface RunCaches {
  scalars: string;
  plan: string;
  checklist: string;
  tasks: Map<string, string>;
  findings: Map<string, string>;
  evidence: Map<string, string>;
  events: string[];
}

const scalarsOf = (run: Run): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of SCALAR_KEYS) {
    const value = (run as unknown as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
};

export const emptyCaches = (): RunCaches => ({ scalars: '{}', plan: 'null', checklist: 'null', tasks: new Map(), findings: new Map(), evidence: new Map(), events: [] });

/** 从一份 run 建缓存（读盘/快照之后用：下一次 diff 才知道哪些没变）。 */
export function cacheRun(run: Run): RunCaches {
  return {
    scalars: JSON.stringify(scalarsOf(run)),
    plan: JSON.stringify(run.plan ?? null),
    checklist: JSON.stringify(run.checklist ?? null),
    tasks: new Map(run.tasks.map((item) => [item.id, JSON.stringify(slimTask(item))])),
    findings: new Map(run.findings.map((item) => [item.id, JSON.stringify(item)])),
    evidence: new Map(run.evidence.map((item) => [item.id, JSON.stringify(slimEvidence(item))])),
    events: run.events.map((event) => JSON.stringify(event)),
  };
}

/** keyed 数组的逐条比对：变了/新增的进 put，消失的进 del。 */
function keyedDiff<T extends { id: string }>(cache: Map<string, string>, current: T[], slim: (item: T) => T): { put: T[]; del: string[]; next: Map<string, string>; changed: boolean } {
  const next = new Map<string, string>();
  const put: T[] = [];
  for (const item of current) {
    const sl = slim(item);
    const text = JSON.stringify(sl);
    next.set(item.id, text);
    if (cache.get(item.id) !== text) put.push(sl);
  }
  const del = [...cache.keys()].filter((id) => !next.has(id));
  return { put, del, next, changed: put.length > 0 || del.length > 0 };
}

/** 事件比对：纯追加只带新条目；环形缓冲从头丢时带"丢几条 + 追加几条"；都不匹配才整段换。 */
function eventsDiff(cache: string[], next: string[], raw: Run['events']): RunDelta['events'] | null {
  if (!cache.length && !next.length) return null;
  if (next.length >= cache.length && cache.every((text, index) => next[index] === text)) {
    const appended = raw.slice(cache.length);
    return appended.length ? { append: appended } : null;
  }
  for (let drop = 1; drop <= cache.length; drop += 1) {
    const kept = cache.length - drop;
    if (kept > next.length) continue;
    if (cache.slice(drop).every((text, index) => next[index] === text)) {
      return { drop, append: raw.slice(kept) };
    }
  }
  return { replace: raw };
}

/** 算出"这次改了什么"；没变返回 null（一个字都不写盘）。 */
export function diffRun(caches: RunCaches, run: Run, rev: number): { delta: RunDelta | null; next: RunCaches } {
  const tasks = keyedDiff(caches.tasks, run.tasks, slimTask);
  const findings = keyedDiff(caches.findings, run.findings, (item) => item);
  const evidence = keyedDiff(caches.evidence, run.evidence, slimEvidence);
  const events = eventsDiff(caches.events, run.events.map((event) => JSON.stringify(event)), run.events);
  const plan = JSON.stringify(run.plan ?? null);
  // checklist 可能是 undefined（从来没复核过）：用 null 占位，别让 JSON 把字段丢掉（那样删不掉旧值）。
  const checklist = JSON.stringify(run.checklist ?? null);
  const scalars = scalarsOf(run);
  const scalarText = JSON.stringify(scalars);

  const set: Record<string, unknown> = {};
  if (scalarText !== caches.scalars) {
    const before = JSON.parse(caches.scalars) as Record<string, unknown>;
    for (const [key, value] of Object.entries(scalars)) {
      if (JSON.stringify(before[key]) !== JSON.stringify(value)) set[key] = value;
    }
  }

  const delta: RunDelta = {
    runId: run.id,
    rev,
    ...(Object.keys(set).length ? { set } : {}),
    ...(plan !== caches.plan ? { plan: run.plan } : {}),
    ...(checklist !== caches.checklist ? { checklist: run.checklist ?? null } : {}),
    ...(tasks.changed ? { tasks: { put: tasks.put, del: tasks.del } } : {}),
    ...(findings.changed ? { findings: { put: findings.put, del: findings.del } } : {}),
    ...(evidence.changed ? { evidence: { put: evidence.put, del: evidence.del } } : {}),
    ...(events ? { events } : {}),
  };
  const changed = Object.keys(delta).length > 2; // runId + rev 之外还有内容
  const next: RunCaches = {
    scalars: scalarText,
    plan,
    checklist,
    tasks: tasks.next,
    findings: findings.next,
    evidence: evidence.next,
    events: run.events.map((event) => JSON.stringify(event)),
  };
  return { delta: changed ? delta : null, next };
}

/** keyed 数组应用补丁：del 先删，put 有则原位替换、没有则按 put 顺序追加。 */
function applyKeyed<T extends { id: string }>(list: T[], patch?: KeyedPatch<T>): void {
  if (!patch) return;
  if (patch.del?.length) {
    const gone = new Set(patch.del);
    const kept = list.filter((item) => !gone.has(item.id));
    list.length = 0;
    list.push(...kept);
  }
  const index = new Map(list.map((item, at) => [item.id, at]));
  for (const item of patch.put ?? []) {
    const at = index.get(item.id);
    if (at === undefined) {
      index.set(item.id, list.length);
      list.push(item);
    } else {
      list[at] = item;
    }
  }
}

/** 把增量重放到一份 run 上（绝对值补丁，重复重放不会把状态改回旧值）。 */
export function applyDelta(base: Run, delta: RunDelta): Run {
  if (delta.set) Object.assign(base as unknown as Record<string, unknown>, delta.set);
  if (delta.plan !== undefined) base.plan = delta.plan;
  if (delta.checklist !== undefined) base.checklist = delta.checklist === null ? undefined : delta.checklist;
  applyKeyed(base.tasks, delta.tasks);
  applyKeyed(base.findings, delta.findings);
  applyKeyed(base.evidence, delta.evidence);
  if (delta.events) {
    if (delta.events.replace) base.events = delta.events.replace;
    else {
      const drop = delta.events.drop ?? 0;
      base.events = (drop ? base.events.slice(drop) : base.events).concat(delta.events.append ?? []);
    }
  }
  return base;
}
