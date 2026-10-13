/**
 * 报告文件的**读写面**（IO 在这里，判据与契约在 `domain/report-file.ts`）。
 *
 * 为什么单独一个文件：与「跑用例」同一个分法——`tools` 层不许 import `node:`（架构守卫按层拦），
 * 所以工具拿到的是注入进来的 `ReportFileIo`（见 `tools/shared.ts` 的 `ToolDeps.reportFile`），
 * 真正的 `mkdir` / `writeFile` 留在这个边缘适配器里。
 *
 * 三条纪律：
 *
 * 1. **落点必须是真实存在的目录**：`reportDirOf` 是"范围根优先"，而范围根是**外部数据**
 *    （`tester_run` 的参数、面板上送的 `body.cwd`）。不校验就会顺着任意字符串 `mkdir -p` 出一条不存在的
 *    目录链、把报告写到工作区外（`..`、`/etc` 形状全都照收，真发现）——交付物落在用户打不开的地方，
 *    比落不下来更糟。相对路径按**这次调用的工作区**解释（`cwd`），不是宿主进程目录
 *    （真发现：`repo: '.'` 时报告落进了 `~/.dsh/profiles/desktop`）。
 * 2. **写不成就是没落盘**：目录不存在 / 不可写都如实抛（附路径与原因）。绝不"回一句已写好"而盘上
 *    什么都没有——那份报告是**进对话的唯一凭据**，它不在了，模型与用户都以为结论已经交付。
 * 3. **报告目录不是中间文件**：收尾清理只删 `*.test.mjs` 与 `results/<run id>/`，报告一条都不动
 *    （`host/temp-clean.ts`）；「清空」是唯一的例外（那时整份 `.pro-tester/` 一起清）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { REPORT_DIR, reportPathOf, type ReportFileIo, type ReportWritten } from '../domain/report-file.js';
import type { Run } from '../domain/types.js';

/**
 * 报告该写进哪个目录：**范围根优先**（报告跟着被测仓库走），没记下来才退回工作区。
 *
 * `cwd` 用来解释相对路径（会话的工作区）——只 `resolve(repo)` 会按**宿主进程目录**解释，
 * 而 desktop/profile 架构下那是 `~/.dsh/profiles/<profile>`，不是被测仓库（真发现）。
 */
export function reportDirOf(run: Pick<Run, 'scope'>, cwd: string): string {
  const repo = run.scope.repo?.trim();
  const base = resolve(cwd);
  if (!repo || repo === '.') return base;
  return isAbsolute(repo) ? resolve(repo) : resolve(base, repo);
}

/**
 * 回执/工单里给出的路径：**一律绝对路径**。
 *
 * 曾经给"在工作区里就相对、否则绝对"——结果是同一个落点出现两种写法：回执里是
 * `.pro-tester/reports/r.md`，而工单正文（读 `run.reportPath`）是绝对路径，两处对不上（真发现）。
 * 而且消费者（模型、复核、工单）都在**别的 cwd** 下干活：相对路径对它们没有意义，只有绝对路径能打开。
 * "上一级是哪儿"同理——交付物只有一种写法，谁也不许再猜。
 */
export function displayPathOf(file: string, _cwd: string): string {
  return file;
}

/** 报告文件的绝对路径：落点判据（`reportDirOf`）+ 路径规则（`reportPathOf`）**只在这里合一次**。 */
const fileOf = (run: Run, cwd: string): string => join(reportDirOf(run, cwd), reportPathOf(undefined, run.id));

/**
 * 落盘前的闸：目录得真实存在（不许凭空造链）、且是目录。
 *
 * `configured` = 这个目录是**范围根**（`scope.repo` 真写了东西），而不是"没记下来、退回工作区"。
 * 两者的严格度不同，因为出错的形状完全不同：
 *
 * * 范围根写明了却不存在 → **如实拒绝**。从前这里静默回退到会话工作区，于是范围根拼错的 run 会把报告
 *   悄悄写进别处（测试里直接表现为**往被测仓库里丢报告**，真发现）；
 * * 范围根没记下来 → 用工作区，它由会话决定、必须能用（不可写就如实抛，那是环境问题）。
 */
function assertUsableDir(dir: string, configured: boolean): void {
  if (!existsSync(dir)) {
    throw new Error(
      configured
        ? `报告没能落盘：范围根不存在（${dir}）。报告是这次测试的交付物——范围根指错了地方，写进谁的目录都不对：先确认这次测试的范围指向的是真实存在的仓库目录。`
        : `报告没能落盘：会话工作区不可用（${dir} 不存在）。`,
    );
  }
  if (!statSync(dir).isDirectory()) throw new Error(`报告没能落盘：${configured ? '范围根' : '会话工作区'}不是目录（${dir} 是个文件）。`);
}

/** @param previous 目标文件里已有的内容（不存在就给 undefined）：**内容一样就不重写**。 */
async function write(input: { run: Run; markdown: string; cwd: string; previous?: string }): Promise<ReportWritten> {
  const dir = reportDirOf(input.run, input.cwd);
  assertUsableDir(dir, Boolean(input.run.scope.repo?.trim() && input.run.scope.repo.trim() !== '.'));
  const file = fileOf(input.run, input.cwd);
  const display = displayPathOf(file, input.cwd);
  const bytes = Buffer.byteLength(input.markdown, 'utf8');
  const existed = existsSync(file);
  // **内容一样就不写**：面板会反复点「复制报告」，每次都重写会把"报告刚落盘"这个事实冲成一串噪声
  // （时间线里"生成了报告"重复出现，`replaced` 也会永远是 true，看不出它到底变没变）。
  if (input.previous === input.markdown) return { path: file, display, replaced: false, bytes, unchanged: true, written: false };
  try {
    await mkdir(join(dir, REPORT_DIR), { recursive: true });
    await writeFile(file, input.markdown, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`报告没能落盘：写 ${display} 失败（${reason}）。${REPORT_DIR}/ 不可写时先修好它，再出一次报告。`);
  }
  return { path: file, display, replaced: existed, bytes, unchanged: false, written: true };
}

/**
 * 读回现有报告。**"读不动"与"没有"是两件事**：`EACCES` / `EIO` 这类要看得出区别——把盘上明明有一份
 * 读不出来的旧报告当成"还没有"，会让交付把它当成新文件写下去、并把 `replaced` 记成 false（真发现）。
 * 所以除了 `ENOENT`，其余都写一条带路径与 errno 的日志（有日志口时）。
 */
function readWith(log: ((message: string, data?: Record<string, unknown>) => void) | undefined) {
  return async (input: { run: Run; cwd: string }): Promise<string | undefined> => {
    const file = fileOf(input.run, input.cwd);
    try {
      return readFileSync(file, 'utf8');
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'ENOENT') return undefined;
      log?.('盘上那份报告读不动：按"读不出来"处理（交付会覆盖它）', { path: file, code, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  };
}

/** 宿主注入给 `tester_report` 与面板「复制报告」的真实读写面。 */
export const reportFileIo: ReportFileIo = { write, read: readWith(undefined) };

/** 带日志口的读写面（宿主装配用：读不动要留痕，而不是安静地当成"还没有"）。 */
export const reportFileIoWith = (log: (message: string, data?: Record<string, unknown>) => void): ReportFileIo => ({ write, read: readWith(log) });
