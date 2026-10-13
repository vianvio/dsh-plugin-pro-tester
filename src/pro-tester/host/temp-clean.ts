/**
 * 收尾清理：把探针留下的**中间文件**与**探针会话记录**删掉（IO 在这里，判据在 `domain/temp-files.ts`）。
 *
 * 为什么要有这一件事（真发现）：一次分派会在用户仓库里留下 `.pro-tester/`（自校草稿 + 跑用例的
 * 用例文件），并在 DSH 的会话目录下留下一份探针会话记录。它们要产出的东西——证据、发现、用例代码——
 * 已经落进 run 了（run/证据旁路/提示词旁路都是**产品数据**，本文件永不碰），留下的是纯占用。
 * 实测：四个被测项目里各留了一个 `.pro-tester/`（合计约 1.4 MB），159 个探针会话目录约 30 MB。
 *
 * 三条纪律：
 *
 * 1. **只删我们的命名空间**：文件只认 `<范围根>/.pro-tester/`，会话只认 `<DSH_HOME>` 会话目录下、
 *    id 属于本次探针的那一个（id 来自 `task.childId`）。
 *    插件自己的 run 与证据在 `~/.agent-mesh/pro-tester/`，**一条都不动**。
 * 2. **失败如实说**：删不掉（权限、被占用）就写进 `errors`，绝不 `catch {}` 咽掉——"清了"与"没清"
 *    必须分得清，否则下次磁盘满的时候没人知道是没删还是删了又长出来。
 * 3. **可以留痕排查**：`DSH_PRO_TESTER_KEEP_TEMP=1` / `DSH_PRO_TESTER_KEEP_PROBE_SESSIONS=1`
 *    让这次清理跳过；跳过原因写进 `skipped`，时间线上看得见。
 *
 * **探针会话能不能删**（说清边界，免得以后有人以为这里是"越权动宿主存储"）：DSH 0.2.0 的
 * `sessionPersistence` 只有读/写/关闭，没有删除接口；会话目录是 DSH 自己的存储，删掉之后
 * DSH 的会话索引会在下次同步时把这一条清掉（`dsh-session-query-sqlite` 是按"persistence 里没有
 * 就算没了"来对账的）。所以这里的删除只针对**本插件自己创建的那些子会话**，而且给得出 id
 * （`task.childId`）——不是拿目录去猜。
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TEMP_DIR, type CleanupReport, type CleanupRequest } from '../domain/temp-files.js';

/** 目录（含子目录）的总字节数；读不动就算 0（体积只是给人看的数字，不该让清理失败）。 */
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

/** 会话根目录：DSH 的 `sessions/`（`DSH_HOME` 优先，其次 `~/.dsh`）。 */
function sessionsRoot(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(home, 'sessions');
}

/** 探针会话目录：会话根下按 id 找（工作区目录名是路径转义出来的，不能反推）。 */
function probeSessionDir(id: string): string | undefined {
  const root = sessionsRoot();
  if (!existsSync(root)) return undefined;
  for (const workspace of readdirSync(root)) {
    const candidate = join(root, workspace, id);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** 删一个文件或目录；失败如实返回原因（不抛）。 */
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

/** 清掉这个 run 在范围根下留下的临时文件；目录空了就一并删掉。 */
function cleanTempFiles(request: CleanupRequest, report: CleanupReport): void {
  if (!request.scopeRepo) {
    report.skipped.push('没给范围根，文件没清（不知道往哪儿找）');
    return;
  }
  const root = join(request.scopeRepo, TEMP_DIR);
  if (!existsSync(root)) return;

  const results = join(root, 'results', request.runId);
  if (existsSync(results)) remove(results, report, `${TEMP_DIR}/results/${request.runId}`);
  if (request.caseFiles !== false) {
    // 跑用例落盘的用例文件：同一个命名空间下的 *.test.mjs（用例代码本身在发现里，删了还能重新落盘）。
    for (const entry of readdirSync(root)) {
      if (!entry.endsWith('.test.mjs')) continue;
      remove(join(root, entry), report, `${TEMP_DIR}/${entry}`);
    }
  }
  // 报告：**只有「清空」才删**（`reportFiles`）。批次收尾绝不能碰它——报告里的复现命令与结论还指着它，
  // 而"证据要能照着跑"是硬要求（`docs/design.md` 的收尾清理那一节）。
  if (request.reportFiles) {
    const reports = join(root, 'reports');
    if (existsSync(reports)) remove(reports, report, `${TEMP_DIR}/reports/`);
  }
  // 空目录一并收掉（自内向外）：`results/` 空了、`.pro-tester/` 也空了，就没有存在意义了——
  // 留一个空目录同样是在别人仓库里留东西（真发现：删完文件后 .pro-tester/results/ 还杵在那儿）。
  for (const dir of [join(root, 'results'), root]) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 空目录删不掉不影响"文件已清"这个结论，不记进 errors */
    }
  }
}

/** 清掉这次派出去的探针会话记录（只删本插件自己创建的那些 id）。 */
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

/**
 * 收尾清理（一批探针跑完、结果已吸收之后调用）。
 *
 * 顺序与失败口径见文件头；任何一步失败都不会抛给调用方——收尾失败不该把一次已经跑完的测试变成失败。
 */
export async function cleanupProbeArtifacts(request: CleanupRequest): Promise<CleanupReport> {
  const report: CleanupReport = { removed: [], removedSessions: [], bytes: 0, errors: [], skipped: [] };
  const keepTemp = process.env.DSH_PRO_TESTER_KEEP_TEMP === '1';
  const keepSessions = process.env.DSH_PRO_TESTER_KEEP_PROBE_SESSIONS === '1';
  if (keepTemp) report.skipped.push('DSH_PRO_TESTER_KEEP_TEMP=1：中间文件按你说的留着');
  else cleanTempFiles(request, report);
  if (keepSessions) report.skipped.push('DSH_PRO_TESTER_KEEP_PROBE_SESSIONS=1：探针会话记录按你说的留着');
  else cleanProbeSessions(request, report);
  return report;
}
