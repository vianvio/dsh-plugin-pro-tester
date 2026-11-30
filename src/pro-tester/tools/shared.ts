/**
 * 九个工具共用的东西：依赖、输出契约、前置检查（张数与 `TOOL_NAMES` 一致，改张数时这里也要改）。
 *
 * 每个工具的 `description` 都是**契约的一部分**：模型只看得到它，所以"没跑过的不算发现"
 * 这句纪律必须在 description 里出现一次，而不是只写在 skill 里（skill 可能没被加载）。
 */
import type { Run } from '../domain/types.js';
import type { CleanupReport, CleanupRequest } from '../domain/temp-files.js';
import type { ContractKind } from '../method/contract-check.js';
import type { ReportFileIo } from '../domain/report-file.js';
import type { RunCaseResult } from '../dispatch/run-case.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { RunStore } from '../persistence/run-store.js';

/** 工具的执行上下文里我们用到的那一点：`agent`（会话归属与会话工作区）与 `signal`（取消）。 */
export interface ToolExec {
  agent?: { session?: { id?: unknown; header?: { cwd?: unknown } } };
  /** 取消信号（分派把它传给子代理）。 */
  signal?: AbortSignal;
}

export interface ToolDeps {
  /**
   * **这个会话**的那份 run（按会话隔离：不同会话互不干扰）。
   * 会话 id 从 `exec.agent.session.id` 来——工具总是某个 agent 调起来的；拿不到时落进"无会话"桶。
   */
  storeFor: (sessionId?: string) => RunStore;
  /** 现取：这台宿主可能没有子代理服务，也可能晚于本插件上线。 */
  subagents: () => SubagentSeam | undefined;
  /** 「时效性核对」正文的解析口（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.webRecipe`）。 */
  webRecipe: () => string;
  /** 「交回之前先自校」那段正文（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.contractRecipe`）。 */
  contractRecipe?: (input: { resultPath: string; kind: ContractKind }) => string;
  /** 读交付文件（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.readResultFile`）。 */
  readResultFile?: import('../dispatch/seam.js').DispatchDeps['readResultFile'];
  /** 收尾清理（宿主注入，与面板共用）。 */
  cleanup?: (request: CleanupRequest) => Promise<CleanupReport>;
  /** 跑一条发现的可执行用例（宿主注入，供 `autoRunCases` 开关启用时与面板共用）。 */
  runCase?: (store: RunStore, runId: string, findingId: string) => Promise<RunCaseResult>;
  /**
   * 报告文件的读写面（宿主注入；契约在 `domain/report-file.ts`，实现是 `host/report-io.ts`）。
   *
   * **`tester_report` 靠它把整份报告写进文件**：工具的返回值只有回执 + 路径（一份报告三万多个 token，
   * 贴进对话会把上下文吃干）。tools 层不许 import `node:`，所以 IO 必须从宿主注入——
   * 不注入就等于这个插件交不出报告，所以它是**必需的**（宁可装不上，也不静默退回"把报告贴进对话"）。
   */
  reportFile: ReportFileIo;
  /** 共享的取消信号与子代理登记（宿主注入；见 `host/run-control.ts`）。 */
  signalFor?: (sessionId?: string) => AbortSignal;
  /** 复用同一个子代理会话（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.reuse`）。 */
  reuse?: import('../dispatch/seam.js').DispatchDeps['reuse'];
  /** 按当前调用会话动态构造复用接缝（避免启动时冻结 service/sessionId/开关）。 */
  reuseFor?: (sessionId?: string) => import('../dispatch/seam.js').DispatchDeps['reuse'];
  trackChild?: (sessionId: string | undefined, child: { dispose(): Promise<void> }) => () => void;
  log: (message: string, data?: Record<string, unknown>) => void;
  /** 失败路径的留痕口（宿主接 `diag.warn`；见 `dispatch/seam.ts` 的说明）。没注入就退回 `log`。 */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
}

/** 所有 tester_* 工具的输出都是纯文本内容块——只留这一份，免得七个文件各写一遍。 */
export const text = {
  schema: { type: 'string' as const },
  render: (_args: unknown, body: string) => [{ type: 'text' as const, text: body }],
};

/** 这次调用属于哪个会话：`exec.agent` 的会话 id。工具总是由某个 agent 调的，缺了就是无会话调用。 */
export function sessionOf(exec: ToolExec | undefined): string | undefined {
  const id = exec?.agent?.session?.id;
  return id === undefined ? undefined : String(id);
}

/** 所有写操作共用的前置：拿到 run，没有就让调用方先开一个（错误信息里给出下一步）。 */
export async function requireRun(store: RunStore): Promise<Run> {
  await store.load();
  const run = store.current();
  if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或让用户在右侧面板里新建）。');
  return run;
}

/** 这次调用该在哪个目录里干活，以及这个判断是怎么来的（来源要能如实报给模型）。 */
export interface CallCwd {
  cwd: string;
  /** `args` = 模型显式传的；`session` = 这次调用所属会话的工作区；`process` = 兜底（宿主进程目录）。 */
  source: 'args' | 'session' | 'process';
}

/**
 * 「从哪个目录找」的**唯一**默认值判据：`args.cwd` → 这次调用所属会话的工作区 → 最后才 `process.cwd()`。
 *
 * 为什么必须按会话取，而不是直接用 `process.cwd()`：`process.cwd()` 是**宿主进程**的目录，从来不是
 * 会话工作区的契约。desktop/profile 架构下宿主是长驻单例进程，它的 cwd 是 app 自己的目录
 * （`~/.dsh/profiles/<profile>` 或某个模块目录）——在那里扫仓库只会得到 `repos: []`；而内置工具与面板
 * 走的是另一条路（`agent.session.header.cwd`），于是"只有这个插件掉队"（用户报的真实故障）。
 *
 * 会话工作区是官方契约：`@deepseek-ai/dsh-tool-bash` 的 `resolveWorkdir` 用
 * `exec.agent?.session.header.cwd`，`dsh-tool-fs` 的 `sessionCwd()` 同源（它自己的注释写着"不是服务器的
 * 启动目录"），17 个官方包在读它。我们本来就在同一个 `exec.agent.session` 上取 id（`sessionOf`），
 * 取 cwd 不需要任何新能力。
 *
 * `process.cwd()` 只留作最后兜底（无 agent 的 SDK/PTC 调用、会话头里没有 cwd）——但**来源会跟着返回值
 * 一起报出去**，让"找错目录"变成一句看得见的话，而不是一个看起来正常的空结果。
 */
export function cwdOf(exec: ToolExec | undefined, explicit?: string): CallCwd {
  const asked = explicit?.trim();
  if (asked) return { cwd: asked, source: 'args' };
  const header = exec?.agent?.session?.header?.cwd;
  if (typeof header === 'string' && header.trim()) return { cwd: header, source: 'session' };
  return { cwd: process.cwd(), source: 'process' };
}
