/**
 * 一条发现的**展示与统计**：标签、排序、记分卡。
 *
 * 放这里的理由：面板（浏览器）、报告（Markdown）、状态（给模型看的 JSON）三处都要说
 * "这条是什么类别、多严重、先看哪条"。集中在一处，三处引用同一份定义——各自抄一份就会分叉。
 */
import { FINDING_KINDS, SEVERITIES, type Finding, type FindingKind, type Run, type Severity } from './types.js';

const KIND_LABEL: Record<FindingKind, string> = {
  bug: '实现错误',
  architecture: '架构：抽象分层',
  implementation: '实现缺陷',
  duplication: '重复代码',
  'test-gap': '测试缺口',
  risk: '风险',
  'dead-code': '可删减：死代码 / 空转闭环',
};

const SEVERITY_LABEL: Record<Severity, string> = { blocker: '阻塞', major: '重要', minor: '次要', nit: '细节' };

export function kindLabel(kind: FindingKind): string {
  return KIND_LABEL[kind] ?? kind;
}

export function severityLabel(severity: Severity): string {
  return SEVERITY_LABEL[severity] ?? severity;
}

export interface Scorecard {
  total: number;
  verified: number;
  static: number;
  blockers: number;
  /** 已验证占比，0–1（没有发现时是 1——空 run 不该被算成低分）。 */
  verifiedShare: number;
  byKind: Record<FindingKind, number>;
  bySeverity: Record<Severity, number>;
}

export function scorecard(run: Pick<Run, 'findings'>): Scorecard {
  const byKind = Object.fromEntries(FINDING_KINDS.map((kind) => [kind, 0])) as Record<FindingKind, number>;
  const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as Record<Severity, number>;
  let verified = 0;
  for (const finding of run.findings) {
    byKind[finding.kind] += 1;
    bySeverity[finding.severity] += 1;
    if (finding.evidenceLevel === 'verified') verified += 1;
  }
  const total = run.findings.length;
  return {
    total,
    verified,
    static: total - verified,
    blockers: bySeverity.blocker,
    verifiedShare: total === 0 ? 1 : verified / total,
    byKind,
    bySeverity,
  };
}

/** 面板与报告共用的排序：阻塞在前，然后已验证在前——**能复现的先说**。 */
export function compareFindings(left: Finding, right: Finding): number {
  const severity = SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity);
  if (severity !== 0) return severity;
  const level = (left.evidenceLevel === 'verified' ? 0 : 1) - (right.evidenceLevel === 'verified' ? 0 : 1);
  if (level !== 0) return level;
  return left.at - right.at;
}

/**
 * 发现位置 `where`（如 `src/foo.ts:42`、`src/foo.ts:10-20`、`src/foo.ts:10:4`、`C:\app\a.ts:8`）
 * 的**唯一权威解析器**：拆出规范化文件路径与起始正行号（mutations、cluster、gitignore、location-gate 共用）。
 */
export function parseWhereLocation(where: string | undefined): { file: string; line?: number } | undefined {
  const raw = (where ?? '').trim();
  if (!raw) return undefined;
  const match = /^(.*?)(?::(\d+)(?:[-:,]\d+)*)?$/.exec(raw);
  const file = match?.[1]?.trim();
  if (!file) return undefined;
  const line = match?.[2] ? Number(match[2]) : undefined;
  return Number.isFinite(line) && line! > 0 ? { file, line: line! } : { file };
}
