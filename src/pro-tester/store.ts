/**
 * 一次测试工程 run 的落盘与查询。
 *
 * 为什么落盘：面板要能"完整展现整个过程"，而**刷新页面不该把过程清空**。同理，模型开了 run 之后
 * 中间隔了几十轮对话再回来问状态，那份状态得还在。所以 run 是一个文件，改一次写一次。
 *
 * 为什么不做成数据库：一个 run 是一棵小树（任务 + 发现 + 证据），最大的字段是被截断过的命令行输出。
 * 用 `writeFileAtomic` 换文件是原子的，读到的永远是完整的一份。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import {
  EMPTY_RUN, MAX_EVENTS, MAX_EVIDENCE, clipOutput, evidenceLevelOf,
  type Evidence, type Finding, type FindingKind, type Phase, type Run, type RunEvent,
  type Severity, type Task,
} from './model.js';

/** run 文件的位置。与会议助手同一个约定：环境变量可覆盖，默认在 home 下一个私有目录里。 */
export function goodTesterHome(): string {
  return process.env.MESH_PRO_TESTER_HOME || join(homedir(), '.agent-mesh', 'pro-tester');
}

export function runPath(): string {
  return join(goodTesterHome(), 'run.json');
}

const newId = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

/** 建一个新的 run（不落盘；由调用方决定什么时候写）。 */
export function createRun(title: string, scope: Run['scope']): Run {
  return EMPTY_RUN(newId('run'), title, scope);
}

export function pushEvent(run: Run, phase: Phase | 'note', message: string, data?: Record<string, unknown>): Run {
  run.events.push({ at: Date.now(), phase, message, ...(data ? { data } : {}) });
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = Date.now();
  return run;
}

export interface RecordFindingInput {
  title: string;
  kind: FindingKind;
  severity: Severity;
  area: string;
  where?: string;
  repro?: string[];
  expected?: string;
  observed?: string;
  cause: string;
  fix?: string;
  test?: string;
  source: string;
  /** 原始证据（会被截断后归档，并回填 evidenceIds）。 */
  evidence?: { command?: string; cwd?: string; exitCode?: number; output?: string };
  /** 已经有归档证据时直接引用。 */
  evidenceIds?: string[];
}

/** 把一条原始证据归档进 run，返回它的 id。 */
export function recordEvidence(run: Run, input: { command: string; cwd?: string; exitCode?: number; output: string; source: string }): Evidence {
  const clipped = clipOutput(input.output);
  const evidence: Evidence = {
    id: newId('ev'),
    command: input.command,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    output: clipped.text,
    ...(clipped.truncated ? { truncated: true } : {}),
    at: Date.now(),
    source: input.source,
  };
  run.evidence.push(evidence);
  if (run.evidence.length > MAX_EVIDENCE) run.evidence.splice(0, run.evidence.length - MAX_EVIDENCE);
  return evidence;
}

export class FindingRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FindingRefused';
  }
}

/**
 * 记一条发现。
 *
 * **这里只做归档与去重，不做"采信"**：证据等级由 `evidenceLevelOf()` 从证据推（见 model.ts）。
 * 唯一被拒的情况是"什么都没写"——一条没有现象、也没有解释的记录对排查没有任何价值。
 *
 * 去重按 `where + title`：同一个位置的同名发现重复记（模型有时会重述一遍）只保留一条，
 * 但把新证据并进去，这样面板上不会出现两行一模一样的卡片。
 */
export function recordFinding(run: Run, input: RecordFindingInput, now = Date.now()): { finding: Finding; duplicate: boolean } {
  const title = input.title.trim();
  if (!title) throw new FindingRefused('发现必须有标题：一句话说清"哪里、什么现象"。');
  if (!input.cause.trim()) throw new FindingRefused('发现必须写根因（具体到 file:line 与那句判断）。只说现象不叫发现。');

  const evidenceIds = [...(input.evidenceIds ?? [])];
  const inline = input.evidence;
  let inlineArchived: Evidence | undefined;
  // 什么都没跑的"证据"不归档：它只会让面板上多一条空盒子。
  if (inline && ((inline.command ?? '').trim().length > 0 || (inline.output ?? '').trim().length > 0)) {
    inlineArchived = recordEvidence(run, {
      command: inline.command ?? '',
      ...(inline.cwd ? { cwd: inline.cwd } : {}),
      ...(inline.exitCode === undefined ? {} : { exitCode: inline.exitCode }),
      output: inline.output ?? '',
      source: input.source,
    });
    evidenceIds.push(inlineArchived.id);
  }
  // **判据只看证据本身**，不看它这次是新带的还是引用的：有命令、有输出，才叫跑过。
  // （引用式证据是并行分派那条路：子代理的命令先归档，发现再指过去。）
  const decisive = [inlineArchived, ...evidenceIds.map((id) => run.evidence.find((item) => item.id === id))]
    .find((item): item is Evidence => item !== undefined && item.command.trim().length > 0 && item.output.trim().length > 0);
  const level = evidenceLevelOf({ executed: decisive !== undefined, command: decisive?.command, output: decisive?.output });

  const existing = run.findings.find((finding) => finding.title === title && finding.where === input.where);
  if (existing) {
    // 重述一遍时把新证据并进去，并**只升级不降级**：先记成"仅静态"、后来真跑过一遍，
    // 那它现在就是已验证的。
    for (const id of evidenceIds) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    if (level === 'verified' && existing.evidenceLevel === 'static') {
      existing.evidenceLevel = 'verified';
      existing.repro = input.repro?.length ? input.repro : existing.repro;
      if (input.observed) existing.observed = input.observed;
      if (input.evidence?.exitCode !== undefined) existing.at = now;
    }
    run.updatedAt = now;
    return { finding: existing, duplicate: true };
  }

  const finding: Finding = {
    id: newId('f'),
    title,
    kind: input.kind,
    severity: input.severity,
    area: input.area.trim() || '未分类',
    ...(input.where ? { where: input.where } : {}),
    evidenceLevel: level,
    repro: (input.repro ?? []).map((step) => step.trim()).filter(Boolean),
    ...(input.expected ? { expected: input.expected } : {}),
    ...(input.observed ? { observed: input.observed } : {}),
    cause: input.cause.trim(),
    ...(input.fix ? { fix: input.fix } : {}),
    ...(input.test ? { test: input.test } : {}),
    evidenceIds,
    source: input.source,
    at: now,
  };
  run.findings.push(finding);
  run.updatedAt = now;
  return { finding, duplicate: false };
}

export function startTask(run: Run, input: { label: string; area: string; prompt: string; provider: string }): Task {
  const task: Task = {
    id: newId('t'),
    label: input.label,
    area: input.area,
    prompt: input.prompt,
    state: 'queued',
    provider: input.provider,
    startedAt: Date.now(),
    findingIds: [],
    evidenceIds: [],
    commandsRun: 0,
  };
  run.tasks.push(task);
  run.updatedAt = Date.now();
  return task;
}

export function settleTask(run: Run, task: Task, patch: Partial<Task> & { state: Task['state'] }): void {
  Object.assign(task, patch, { endedAt: Date.now() });
  run.updatedAt = Date.now();
}

/** 只读快照：面板拿到的是数据，不是活的 run（避免它顺手改状态）。 */
export function snapshot(run: Run | null): Run | null {
  if (!run) return null;
  return JSON.parse(JSON.stringify(run)) as Run;
}

export class RunStore {
  private run: Run | null = null;
  private loaded = false;
  /** 写盘串行化：并发分派时多个子代理会同时改 run。 */
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly path: string = runPath()) {}

  /** 读一次盘（进程内缓存；`reload` 强制重读）。 */
  async load(reload = false): Promise<Run | null> {
    if (this.loaded && !reload) return this.run;
    this.loaded = true;
    try {
      const text = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(text) as Run;
      this.run = normalizeRun(parsed);
    } catch {
      // 文件不存在或坏了：当作"还没有 run"。**不抛**：面板打开时它不该因为一个坏文件整页报错。
      this.run = null;
    }
    return this.run;
  }

  current(): Run | null {
    return this.run;
  }

  set(run: Run | null): void {
    this.run = run;
    this.loaded = true;
  }

  /** 改一次 + 落一次盘。所有变更都要走这里。 */
  async mutate<T>(change: (run: Run) => T): Promise<T> {
    const run = this.run ?? (await this.load());
    if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或用面板上的"新建"）。');
    const result = change(run);
    run.updatedAt = Date.now();
    await this.persist();
    return result;
  }

  async persist(): Promise<void> {
    const run = this.run;
    if (!run) return;
    const text = JSON.stringify(run, null, 2);
    this.writing = this.writing.then(() => writeFileAtomic(this.path, text, { mode: 0o600, dirMode: 0o700 })).catch(() => {});
    await this.writing;
  }

  async clear(): Promise<void> {
    this.run = null;
    this.loaded = true;
    this.writing = this.writing.then(() => writeFileAtomic(this.path, 'null\n', { mode: 0o600, dirMode: 0o700 })).catch(() => {});
    await this.writing;
  }
}

/** 老文件缺字段时补上，别让面板读到 `undefined.findings`。 */
function normalizeRun(run: Run): Run {
  return {
    ...run,
    scope: { ...(run.scope ?? {}), paths: run.scope?.paths ?? [], targets: run.scope?.targets ?? [] },
    tasks: (run.tasks ?? []).map((task) => ({ ...task, findingIds: task.findingIds ?? [], evidenceIds: task.evidenceIds ?? [], commandsRun: task.commandsRun ?? 0 })),
    findings: run.findings ?? [],
    evidence: run.evidence ?? [],
    plan: { unit: run.plan?.unit ?? [], e2e: run.plan?.e2e ?? [] },
    events: run.events ?? [],
  };
}

export type { Run, Task, Finding, Evidence, RunEvent };
