/**
 * **中间文件的判据**（纯数据，不碰磁盘：删东西的实现在 `host/temp-clean.ts`）。
 *
 * 两件事在这里定，因为它们是"什么算临时"的判据、而且报告与收尾都要读同一份：
 *
 * 1. **探针留下的临时文件长什么样**——自校草稿（`.pro-tester/results/<run id>/<名字>.json`）与
 *    跑用例落盘的用例文件（`.pro-tester/<发现 id>.test.mjs`）。它们的使命在结果被吸收的那一刻就结束了；
 *    留在用户仓库里只是垃圾（真事故：四个项目里各留了一个 `.pro-tester/`）。
 * 2. **哪些东西不算临时**——`~/.agent-mesh/pro-tester/` 下的 run、证据旁路、提示词旁路是**产品数据**：
 *    报告与复核都读它，永远不删。删的判据只认 `.pro-tester/` 这一个命名空间。
 *
 * 清理的时机：一批探针跑完、结果吸收进 run 之后（`dispatch/pool.ts` 的收尾），以及核验结束时。
 * 想留痕排查就设 `DSH_PRO_TESTER_KEEP_TEMP=1`（保留中间文件）或
 * `DSH_PRO_TESTER_KEEP_PROBE_SESSIONS=1`（保留探针会话记录）。
 */

/** 探针临时文件的根目录名（在**被测仓库**里，不是插件自己的目录）。 */
export const TEMP_DIR = '.pro-tester';
/** 探针一次性临时脚本的唯一隔离目录：与正式 `.pro-tester/cases/` 彻底分开，按 runId 一锅端清理。 */
export const TEMP_RUNS_SUBDIR = 'tmp';
/** `.pro-tester/` 根下允许存在的受管顶层槽位（唯一权威清单，suite-scan 与 temp-clean 共用）。 */
export const MANAGED_ROOT_ENTRIES = ['config.json', 'governance.json', 'cases', 'reports', 'tmp', 'results'] as const;

/** 一次 run 的临时隔离目录（相对仓库根）：`.pro-tester/tmp/<runId>`。 */
export function tmpRunDirOf(runId: string): string {
  const safe = runId.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'run';
  return `${TEMP_DIR}/${TEMP_RUNS_SUBDIR}/${safe}`;
}

/** 一次清理要处理的东西：删除请求（判据在 domain，IO 在 host）。 */
export interface CleanupRequest {
  /** 范围根（临时文件在它下面）。没给就不动文件。 */
  scopeRepo?: string;
  /** 这次 run 的 id（删 `.pro-tester/results/<id>/`）。 */
  runId: string;
  /** 这个 run 用过的探针会话 id（删掉 `<DSH_HOME>` 会话目录下属于它的那一个）。 */
  probeSessionIds?: string[];
  /** 删 `.pro-tester/results/<id>/`（默认 true；本批存在失败任务时批次收尾传 false 保留排查现场，清空时照旧全清）。 */
  resultFiles?: boolean;
  /** 跑用例落盘的用例文件也一并删（同一个 `.pro-tester/` 命名空间下的 `*.test.mjs`）。 */
  caseFiles?: boolean;
  /**
   * 报告也一并删。**只有「清空」用**（这份 run 彻底不要了）：那时整份 `.pro-tester/` 一起清，
   * 而批次收尾（`caseFiles`）**不许动报告**——报告里的复现命令与结论还指着它。
   *
   * 真发现：清空之后回执说"清掉 1 个中间文件"，而 `.pro-tester/reports/` 原样留在用户仓库里
   * （还挡掉了"空目录一并收掉"那一句），run 已经没了、没有任何东西再引用那份报告。
   */
  reportFiles?: boolean;
}

/** 清理结果：删了什么、多大、哪些没删掉（失败要如实报，不吞）。 */
export interface CleanupReport {
  /** 删掉的文件与目录（相对路径或绝对路径，人看得懂为准）。 */
  removed: string[];
  /** 删掉的探针会话 id。 */
  removedSessions: string[];
  /** 释放的字节数（目录按递归求和）。 */
  bytes: number;
  /** 没删掉的：路径 + 原因（例如 permission denied）。 */
  errors: { path: string; reason: string }[];
  /** 跳过没做的（环境变量让保留、或找不到目录），以及为什么。 */
  skipped: string[];
}

/** 把一次清理结果说成一句话（时间线与报告共用，免得两处各写一遍）。 */
export function describeCleanup(report: CleanupReport): string {
  const parts: string[] = [];
  if (report.removed.length) parts.push(`清掉 ${report.removed.length} 个中间文件（${formatBytes(report.bytes)}）`);
  if (report.removedSessions.length) parts.push(`清掉 ${report.removedSessions.length} 个探针会话记录`);
  if (report.errors.length) parts.push(`${report.errors.length} 个没删掉（${report.errors[0]?.reason ?? ''}）`);
  if (report.skipped.length) parts.push(`跳过：${report.skipped.join('；')}`);
  return parts.length ? parts.join('；') : '没有需要清理的中间文件';
}

/** 字节数说成人话（报告与时间线里用）。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 这条命令是不是**被缩写/转述**过（省略号、占位符、中文夹注）。
 *
 * 为什么值得单独判：证据的硬要求是"照着能复现"，而真实记录里有 18/30 条检索命令写成
 * `bash "…/skills/web-info-search/search.sh" "…"`、`bash <dsh-plugin-pro-tester>/skills/...`、
 * `bash .pro-tester 的 web-info-search/search.sh`——那种命令在报告里给谁都跑不起来。
 * 判据只做**提醒**（报告与面板会标出来），不做拦截：宁可标出来，也别把一条真的证据丢掉。
 */
export function isAbbreviatedCommand(command: string): boolean {
  if (!command) return false;
  return (
    command.includes('…') || // 省略号（报告里那批的主力）
    command.includes('...') || // 三个点
    /<[A-Za-z@][\w./@-]*>/.test(command) || // <dsh-plugin-pro-tester> 这类占位符
    /[\u4e00-\u9fa5]\s+[\w.-]+\//.test(command) || // 中文转述夹在路径里（`bash .pro-tester 的 xxx/search.sh`）
    /\$\{?REPO\}?|\$\{?REPO_ROOT\}?/.test(command) // $REPO / ${REPO_ROOT}
  );
}

/** 报告与面板里给缩写命令配的那句话（只写一遍）。 */
export const ABBREVIATED_COMMAND_NOTE = '命令被缩写过（省略号 / 占位符）：照着跑不起来——重跑一次、把完整命令逐字交回来';
