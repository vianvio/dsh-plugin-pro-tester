/**
 * 收尾清理：把探针留下的**中间文件**与**探针会话记录**删掉（IO 在这里，判据在 `domain/temp-files.ts`）。
 *
 * 只清理临时命名空间（`results/<runId>`、`tmp/<runId>`、旧根下 `*.test.mjs`）与本次探针会话记录；
 * 永不碰 `.pro-tester/cases/`、`.pro-tester/governance.json`、`.pro-tester/config.json` 与插件产品数据。
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MANAGED_ROOT_ENTRIES, TEMP_DIR, TEMP_RUNS_SUBDIR, tmpRunDirOf, type CleanupReport, type CleanupRequest } from '../domain/temp-files.js';
import { configFlag } from '../persistence/config.js';

const MANAGED_ROOT_SET = new Set<string>(MANAGED_ROOT_ENTRIES);
const LEGACY_ROOT_CASE_RE = /\.test\.(?:mjs|ts|mts|js|cjs)$/;

function sizeOf(path: string): number {
  let total = 0;
  try {
    const stat = statSync(path);
    if (!stat.isDirectory()) return stat.size;
    for (const entry of readdirSync(path)) total += sizeOf(join(path, entry));
  } catch {
    return total;
  }
  return total;
}

function sessionsRoot(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(home, 'sessions');
}

function probeSessionDir(id: string): string | undefined {
  const root = sessionsRoot();
  if (!existsSync(root)) return undefined;
  for (const workspace of readdirSync(root)) {
    const candidate = join(root, workspace, id);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function remove(path: string, report: CleanupReport, label = path): boolean {
  let bytes = 0;
  try {
    bytes = sizeOf(path);
    rmSync(path, { recursive: true, force: true });
    report.removed.push(label);
    report.bytes += bytes;
    return true;
  } catch (error) {
    report.errors.push({ path: label, reason: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** 清掉这个 run 在范围根下留下的临时文件（保护 cases/、governance.json、config.json）；目录空了就一并删掉。 */
function cleanTempFiles(request: CleanupRequest, report: CleanupReport): void {
  if (!request.scopeRepo) {
    report.skipped.push('没给范围根，文件没清（不知道往哪儿找）');
    return;
  }
  const root = join(request.scopeRepo, TEMP_DIR);
  if (!existsSync(root)) return;

  const results = join(root, 'results', request.runId);
  if (request.resultFiles !== false && existsSync(results)) remove(results, report, `${TEMP_DIR}/results/${request.runId}`);
  const tmpRun = join(request.scopeRepo, tmpRunDirOf(request.runId));
  if (request.caseFiles !== false) {
    if (existsSync(tmpRun)) remove(tmpRun, report, tmpRunDirOf(request.runId));
    // 兼容清理旧落点（根下 *.test.{mjs,ts,mts,js,cjs}）；不动 .pro-tester/cases/ 正式套件。
    for (const entry of readdirSync(root)) {
      if (!LEGACY_ROOT_CASE_RE.test(entry)) continue;
      remove(join(root, entry), report, `${TEMP_DIR}/${entry}`);
    }
  }
  if (request.reportFiles) {
    const reports = join(root, 'reports');
    if (existsSync(reports)) remove(reports, report, `${TEMP_DIR}/reports/`);
    // 清空模式一并清掉 .pro-tester/ 根下非白名单野生残留（永不动 cases/、governance.json、config.json）。
    for (const entry of readdirSync(root)) {
      if (MANAGED_ROOT_SET.has(entry)) continue;
      remove(join(root, entry), report, `${TEMP_DIR}/${entry}`);
    }
  }
  for (const dir of [join(root, 'results'), join(root, TEMP_RUNS_SUBDIR), root]) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 空目录删不掉不影响"文件已清"这个结论，不记进 errors */
    }
  }
}

function cleanProbeSessions(request: CleanupRequest, report: CleanupReport): void {
  for (const id of request.probeSessionIds ?? []) {
    if (!id) continue;
    const dir = probeSessionDir(id);
    if (!dir) {
      report.skipped.push(`探针会话 ${id}：磁盘上没有记录（可能已经清过）`);
      continue;
    }
    if (remove(dir, report, `sessions/${id}`)) report.removedSessions.push(id);
  }
}

export async function cleanupProbeArtifacts(request: CleanupRequest): Promise<CleanupReport> {
  const report: CleanupReport = { removed: [], removedSessions: [], bytes: 0, errors: [], skipped: [] };
  const keepTemp = configFlag('DSH_PRO_TESTER_KEEP_TEMP', 'keepTemp');
  const keepSessions = configFlag('DSH_PRO_TESTER_KEEP_PROBE_SESSIONS', 'keepProbeSessions');
  if (keepTemp) report.skipped.push('已开启保留中间文件（DSH_PRO_TESTER_KEEP_TEMP / config.keepTemp）：中间文件按设置留着');
  else cleanTempFiles(request, report);
  if (keepSessions) report.skipped.push('已开启保留探针会话（DSH_PRO_TESTER_KEEP_PROBE_SESSIONS / config.keepProbeSessions）：探针会话记录按设置留着');
  else cleanProbeSessions(request, report);
  return report;
}
