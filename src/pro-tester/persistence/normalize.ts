/**
 * 老 run 文件的兼容：缺字段时补上，别让面板读到 `undefined.findings`。
 *
 * 面板是只读观察面，"打开时因为一个旧文件整页报错"是不可接受的——所以正常化放在读盘之后、
 * 任何消费者之前。
 */
import type { Run } from '../domain/types.js';

export function normalizeRun(run: Run): Run {
  return {
    ...run,
    scope: { ...(run.scope ?? {}), paths: run.scope?.paths ?? [], targets: run.scope?.targets ?? [] },
    tasks: (run.tasks ?? []).map((task) => ({
      ...task,
      findingIds: task.findingIds ?? [],
      evidenceIds: task.evidenceIds ?? [],
      commandsRun: task.commandsRun ?? 0,
    })),
    findings: run.findings ?? [],
    evidence: run.evidence ?? [],
    plan: { unit: run.plan?.unit ?? [], e2e: run.plan?.e2e ?? [] },
    events: run.events ?? [],
  };
}
