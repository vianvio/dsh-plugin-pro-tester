/**
 * **报告落在哪**——只在读取与展示的那一侧定，写入的实现在 `host/report-io.ts`。
 *
 * 为什么报告要落成文件（用户拍的口径）：整份报告曾经是 `tester_report` 的**返回值**，于是
 * "诊断出的所有问题"原样进了对话——一份 run 落盘约 82KB，渲染出来三万多个 token，一次就把上下文
 * 吃掉大半，后面的对话直接被截断。报告本来就该持久化在目录里：**进对话的只有路径**，要细节时去读文件。
 *
 * 落点是**项目目录**（不是 home）：
 *
 * ```
 * <范围根>/.pro-tester/reports/<run id>.md
 * ```
 *
 * 三条理由：
 *
 * 1. 与 `governance.json`、用例文件同一个命名空间（`.pro-tester/`）——插件在别人仓库里留下的东西
 *    只有这一处答案（见 `domain/temp-files.ts`）；
 * 2. **按 run id 留历史**：几次测试的报告不会互相覆盖，路径可预期（run id 就在面板与回执上）；
 * 3. 它落在**范围根**而不是会话工作区：报告是这次测试的交付物，跟着被测仓库走——用户能直接打开、
 *    贴进 PR；写进插件自己的 home 就变成了"某台机器上的状态"。
 *
 * 注意：报告**不是**中间文件——收尾清理只认 `*.test.mjs` 与 `results/<run id>/`，一份都不碰它
 * （见 `host/temp-clean.ts`）；只有「清空」这一份 run 彻底不要了的时候才随 `.pro-tester/` 一起清。
 */
import type { Run } from './types.js';

/** 报告所在目录名（相对范围根）。 */
export const REPORT_DIR = '.pro-tester/reports';

/**
 * 这份 run 的报告文件（相对范围根；范围根没记下来就相对当前工作区）。
 *
 * run id 是插件自己生成的 `r_xxxx` 形状，但仍然过一遍白名单：路径是拼出来的，不许由数据决定去哪。
 *
 * **范围根为空、为 `.` 都算"没记下来"**（`'.'` 会按"当前目录"解释，等于没给；从前把它当空串处理，
 * 于是同一个 run 有两条拼法、对 `repo='/'` 还会给出不同答案——真发现）。
 */
export function reportPathOf(scopeRepo: string | undefined, runId: string): string {
  const root = scopeRepo?.trim().replace(/\/+$/, '');
  const file = `${REPORT_DIR}/${runId.replace(/[^A-Za-z0-9._-]/g, '_')}.md`;
  if (!root || root === '.') return file;
  return `${root}/${file}`;
}

/** 报告写完之后的事实（回执、事件与面板都用这一份）。 */
export interface ReportWritten {
  /** 绝对路径（日志与事件里留痕用）。 */
  path: string;
  /** 显示路径：落在工作区里就是相对路径，在外面就是绝对路径（读者不用猜这是哪儿）。 */
  display: string;
  /** 覆盖了上一份（同一份 run 换了一版报告）。 */
  replaced: boolean;
  bytes: number;
  /**
   * 目标文件里已经是一模一样的内容，这次**没有重写**。
   *
   * 面板会反复点「复制报告」，内容没变就不该反复写盘、也不该反复往时间线里塞"生成了报告"
   * （那会让"报告真的更新了"这件事淹没在噪声里）。
   */
  unchanged: boolean;
  /** 这次真的动了一次盘（`!unchanged` 的具体版本：编排据此决定要不要落 run）。 */
  written: boolean;
}

/**
 * 报告文件的**读写面**：`tools` 层不许 import `node:`（架构守卫按层拦），所以工具拿到的是注入进来的
 * 这一份契约；实现是宿主的边缘适配器（`host/report-io.ts`）——与「跑用例」的 `RunCaseIo` 同一个分法。
 */
export interface ReportFileIo {
  /**
   * 把一份报告写到 `<目录>/.pro-tester/reports/<run id>.md`。
   *
   * `cwd` = 这次调用所属会话的工作区（范围根没记下来时用它兜底）。`previous` 是目标文件里已有的
   * 内容（来自 `read`）：**一模一样就不重写**（见 `ReportWritten.unchanged`）。
   * **写不成要抛**（附路径与原因）：那是这次交付的唯一凭据，不能回一句"已生成"而盘上什么都没有。
   */
  write(input: { run: Run; markdown: string; cwd: string; previous?: string }): Promise<ReportWritten>;
  /**
   * 读回目标报告文件里现有的内容（不存在 / 读不动给 undefined）。
   *
   * 交付物是不是**已经在那儿**，只有这一个判据：调用方据此决定要不要真写一遍、要不要往时间线里
   * 记一笔"生成了报告"。
   */
  read(input: { run: Run; cwd: string }): Promise<string | undefined>;
}

/**
 * 一次交付完成之后的事实（回执、面板与测试读的都是这一份）。
 *
 * 形状住在这里而不是某一层里：**两条入口（`tester_report` 与面板「复制报告」）产出的是同一个东西**，
 * 而它们中间的编排只有一份（`dispatch/deliver-report.ts` 的 `deliverReport`）。
 */
export interface ReportDelivered {
  /** 显示路径：落在工作区里就是相对路径，在外面就是绝对路径（读者不用猜这是哪儿）。 */
  display: string;
  bytes: number;
  /** 覆盖了盘上原有的那一版（"原本有没有"取自第一遍写盘，自己覆盖自己不算）。 */
  replaced: boolean;
  /** 盘上那份已经一字不差，这次没有重写。 */
  unchanged: boolean;
  /** 报告正文写出来的时刻（报告抬头那份时间的**唯一来源**）。 */
  writtenAt: number;
}
