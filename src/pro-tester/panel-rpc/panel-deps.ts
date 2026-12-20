/**
 * 面板端点共用的三件事，都住在**中立处**（不被任何端点实现反过来依赖）：
 *
 * 1. **端点共用的形状**：`HandlerDeps`（宿主递给端点的依赖）与 `PanelHandler`（端点签名）；
 * 2. 这个会话的分派依赖（`probeDeps`）；
 * 3. 「按提交记录」的选择展开（`expandSelections`）。
 *
 * 为什么形状要挪过来（真发现）：它们原先定义在 `handlers.ts`（端点注册表）里，于是
 * `read-handlers.ts` / `diagnostics.ts` 这两个**被注册表引用**的文件反过来 import 注册表——
 * 读侧依赖写侧的注册表，一眼看不出来，重构时最容易变成循环依赖。现在注册表也只是它们的用户之一。
 */
import { expandSelectionInput } from '../git/targets.js';
import { sessionIdForRun } from '../domain/run-session.js';
import { configFlag } from '../persistence/config.js';
import { isRunnable } from '../domain/case.js';
import type { RunStore } from '../persistence/run-store.js';
import type { RunCaseResult } from '../dispatch/run-case.js';
import type { HostBuildInfo, Run, ScopeTarget } from '../domain/types.js';
import type { ProbeStartDeps } from '../dispatch/start.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { ContractKind } from '../method/contract-check.js';
import type { CleanupReport, CleanupRequest } from '../domain/temp-files.js';
import type { ReportFileIo } from '../domain/report-file.js';

export interface HandlerDeps {
  /**
   * **这个会话**的那份 run（按会话隔离）。面板每次调用都带当前会话 id，宿主据此取 store——
   * 会话之间互不干扰（真事故：全局一个文件时，A 会话的诊断结论会出现在 B 会话的面板上）。
   */
  storeFor: (sessionId?: string) => RunStore;
  subagents: SubagentSeam | undefined;
  /** 面板的"新建 run"要落盘，也要在日志里留一行。 */
  log: (message: string, data?: Record<string, unknown>) => void;
  /** 失败路径的留痕口（宿主接 `diag.warn`；见 `dispatch/seam.ts`）。没注入就退回 `log`。 */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
  /**
   * 「时效性核对」那段正文（探针提示词里"怎么搜"那一节）。**宿主注入**：面板这条路上每次派探针
   * 现取一次，所以进程内改环境变量立刻生效（解析脚本路径要读磁盘，那件事只能发生在 host/analysis 层）。
   */
  webRecipe: () => string;
  /** 「交回之前先自校」那段正文（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.contractRecipe`）。 */
  contractRecipe?: (input: { resultPath: string; kind: ContractKind }) => string;
  /** 读交付文件（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.readResultFile`）。 */
  readResultFile?: import('../dispatch/seam.js').DispatchDeps['readResultFile'];
  /** 收尾清理（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.cleanup`）。 */
  cleanup?: (request: CleanupRequest) => Promise<CleanupReport>;
  /** 复用同一个子代理会话（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.reuse`）。 */
  reuse?: import('../dispatch/seam.js').DispatchDeps['reuse'];
  /** 共享的取消信号 / 子代理登记 / 停止（宿主注入；见 `host/run-control.ts`）。 */
  signalFor?: (sessionId?: string) => AbortSignal;
  trackChild?: (sessionId: string | undefined, child: { dispose(): Promise<void> }) => () => void;
  stopSession?: (sessionId?: string) => Promise<{ children: number; errors: string[] }>;
  /**
   * 「开始修复」的投递口（宿主装配时注入；没有 agents 服务时为 undefined，面板会如实报错）。
   * `woke`: 投进去之后主对话会不会**立刻开始**（见 `host/notify.ts`：`inject` 不唤醒，`followup` 会）。
   */
  notifyMainSession?: (sessionId: string | undefined, text: string) => { ok: boolean; woke?: boolean; reason?: string; messageId?: string };
  /** 空白主会话先开始真实回合，防止 DSH 将其当作可复用的占位会话。 */
  prepareMainSession?: (run: Run) => Promise<void>;
  /**
   * 「派探针」的父代理（宿主装配时注入：会话 id → 活的 Agent）。
   *
   * **必须拿到真的 Agent**：子代理要挂到它的 ctx 上，驱动还会读它的 `options` 与 `session`。
   * 传 `undefined` 会让驱动抛 `Cannot read properties of undefined (reading 'options')`——面板上只能看到
   * 这句天书，这就是"探针全挂了"的那次故障。所以这里宁可如实拒绝，也不把 undefined 递下去。
   */
  resolveParent?: (sessionId?: string) => unknown | undefined;
  /**
   * 会话 id → 那个会话的工作区（宿主装配时注入：活 agent 的 `session.header.cwd`）。
   *
   * 面板这条路上"从哪个目录找"的最后一道保险（见 `cwdForPanel`）：客户端读不到会话时，
   * 靠它才不会掉进 `process.cwd()`（宿主进程目录）。
   */
  sessionCwd?: (sessionId?: string) => string | undefined;
  /** 宿主半的构建信息：面板拿它在界面上说清"宿主是不是旧代码"（客户端有 HMR、宿主半没有）。 */
  hostBuild?: () => HostBuildInfo;
  /**
   * 「跑用例」的执行面（宿主装配时注入，见 `dispatch/run-case.ts`）：把发现里那段用例代码落盘真跑，
   * 输出按证据归档。没注入就如实拒绝——面板不自己伪造一个"跑过了"。
   */
  runCase?: (store: RunStore, runId: string, findingId: string) => Promise<RunCaseResult>;
  /**
   * 报告文件的读写面（宿主装配时注入；契约在 `domain/report-file.ts`，实现是 `host/report-io.ts`）。
   *
   * 「复制报告」靠它把报告**顺带落盘**（交付物要能持久化：进对话的只有路径，用户要能打开那个文件）。
   * 没注入就不落盘，只把 Markdown 交回面板——复制本身照旧可用。
   */
  reportFile?: ReportFileIo;
  /**
   * 诊断报告的**读侧**（宿主装配时注入，见 `utils/diag.ts`）：客户端日志上送（adopt）+ 合并报告导出。
   * 没注入就如实拒绝——面板不自己伪造一份"诊断"。
   */
  diagnostics?: {
    report: (consumerId?: string | null) => string;
    adopt: (entries: unknown[], source?: string) => void;
    consumerId: () => string;
  };
}

/** 端点签名：读侧四件与写侧那些实现都长这样（注册表按 `PanelEndpoint` 逐条打字）。 */
export type PanelHandler = (body: PanelBody, deps: HandlerDeps) => Promise<unknown>;

export type PanelBody = Record<string, unknown>;

/** 端点能拿到的那点宿主面（`HandlerDeps` 里这两段用到的那几项）。 */
export interface PanelSeams {
  prepareMainSession?: (run: Run) => Promise<void>;
  storeFor: (sessionId?: string) => ProbeStartDeps['store'];
  subagents: SubagentSeam | undefined;
  resolveParent?: (sessionId?: string) => unknown | undefined;
  /** 会话 id → 那个会话的工作区（见 `HandlerDeps.sessionCwd` 与 `cwdForPanel`）。 */
  sessionCwd?: (sessionId?: string) => string | undefined;
  /** 「时效性核对」正文的解析口（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.webRecipe`）。 */
  webRecipe: () => string;
  /** 「交回之前先自校」那段正文（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.contractRecipe`）。 */
  contractRecipe?: (input: { resultPath: string; kind: ContractKind }) => string;
  /** 读交付文件（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.readResultFile`）。 */
  readResultFile?: import('../dispatch/seam.js').DispatchDeps['readResultFile'];
  /** 收尾清理（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.cleanup`）。 */
  cleanup?: (request: CleanupRequest) => Promise<CleanupReport>;
  /** 跑单条发现的可执行用例（宿主注入；供 `autoRunCases` 开关自动验证）。 */
  runCase?: (store: RunStore, runId: string, findingId: string) => Promise<RunCaseResult>;
  /** 共享的取消信号（宿主注入；见 `host/run-control.ts`）。 */
  signalFor?: (sessionId?: string) => AbortSignal;
  /** 子代理登记（宿主注入）。 */
  trackChild?: (sessionId: string | undefined, child: { dispose(): Promise<void> }) => () => void;
  /** 「停止」：把所有子代理关掉（宿主注入）。 */
  stopSession?: (sessionId?: string) => Promise<{ children: number; errors: string[] }>;
  /** 复用同一个子代理会话（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.reuse`）。 */
  reuse?: import('../dispatch/seam.js').DispatchDeps['reuse'];
  log: (message: string, data?: Record<string, unknown>) => void;
  /** 失败路径的留痕口（见 `dispatch/seam.ts` 的 `DispatchDeps.logWarn`）。 */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
}

/** 面板这条路上，工作区/会话 id 都从 body 来（面板现读当前会话）。 */
export const textOf = (body: PanelBody, key: string): string | undefined =>
  typeof body[key] === 'string' && (body[key] as string).trim() ? (body[key] as string).trim() : undefined;

/** 「从哪个目录找 / 把范围根记成什么」是怎么定下来的——要能如实报给面板。 */
export interface PanelCwd {
  cwd: string;
  /** `body` = 面板把会话工作区带过来了；`session` = 按会话 id 反查出来的；`process` = 兜底（宿主进程目录）。 */
  source: 'body' | 'session' | 'process';
}

/** `cwdForPanel` 用到的那一点宿主面（单独写出来，这条纯判据才好被直接测）。 */
export interface SessionCwdSeam {
  sessionCwd?: (sessionId?: string) => string | undefined;
}

/**
 * 面板这条路上「从哪个目录找 / 把范围根记成什么」的**唯一**判据：
 * 显式 `body.cwd` → 按会话 id 读取当前工作区 → 客户端快照 → `process.cwd()`。
 *
 * 为什么不能只认 `body.cwd`：客户端半一旦读不到会话（DSH 0.2.0 把列表快照上的 `current` 删了，
 * 见 `client.tsx` / `panel/current-session.ts`），cwd 就是 `undefined`，而兜底 `process.cwd()` 是
 * **宿主进程**的目录——desktop/profile 架构下那是 `~/.dsh/profiles/<profile>`（app 自己的目录，
 * 一个 git 仓库都没有）。症状就是用户报的那两件事：「读不到 git」（仓库列表空得看起来很正常）
 * 与「按描述写入后识别出的路径不对」（run 的范围根成了那个目录）。
 *
 * 按会话 id 反查与工具共用宿主工作区解析器，所以它不依赖
 * 客户端能不能读会话——两道保险合起来才叫"取不到才回落"。
 */
export function cwdForPanel(deps: SessionCwdSeam, body: PanelBody): PanelCwd {
  const asked = textOf(body, 'cwd');
  if (asked) return { cwd: asked, source: 'body' };
  const fromSession = deps.sessionCwd?.(textOf(body, 'sessionId'));
  if (typeof fromSession === 'string' && fromSession.trim()) return { cwd: fromSession.trim(), source: 'session' };
  const snapshot = textOf(body, 'snapshotCwd');
  if (snapshot) return { cwd: snapshot, source: 'body' };
  return { cwd: process.cwd(), source: 'process' };
}

/**
 * 面板递给分派器的依赖：store + 子代理 + **这个会话的活父代理**。
 *
 * 父代理**可能是 `undefined`**，而这不是错——"拿不到"由 `dispatch()` 统一拒绝（判据只有一份：
 * 这台宿主能不能并行、有没有父代理，工具那条路读的是同一个）。特意**不在这里抢先报错**：
 * 面板抢先报，就会出现"面板说 A、工具说 B"。
 */
export const probeDeps = (deps: PanelSeams, body: PanelBody): ProbeStartDeps => {
  const requested = textOf(body, 'sessionId');
  const store = deps.storeFor(requested);
  const run = store.current();
  const sessionId = run ? sessionIdForRun(run, requested) : requested;
  return {
    store, sessionId,
    prepareMainSession: deps.prepareMainSession,
    subagents: deps.subagents,
    parent: deps.resolveParent?.(sessionId),
    // 用这个主会话共享的取消信号，切换界面不会改变子代理归属。
    signal: deps.signalFor?.(sessionId) ?? new AbortController().signal,
    webRecipe: deps.webRecipe,
    contractRecipe: deps.contractRecipe,
    readResultFile: deps.readResultFile,
    cleanup: deps.cleanup,
    ...(deps.runCase && configFlag('DSH_PRO_TESTER_AUTO_RUN_CASES', 'autoRunCases')
      ? {
          autoRunCases: async (runId: string, findingIds: readonly string[]) => {
            const current = store.current();
            if (!current || current.id !== runId) return;
            for (const fid of findingIds) {
              const target = current.findings.find((f) => f.id === fid);
              if (target?.case && isRunnable(target.case)) await deps.runCase!(store, runId, fid);
            }
          },
        }
      : {}),
    trackChild: deps.trackChild,
    ...(deps.reuse ? { reuse: deps.reuse } : {}),
    log: deps.log,
    logWarn: deps.logWarn,
  };
};

/**
 * 主对话（那个会话的活 agent）的原始状态：面板上动作按钮的 loading 读它（判据在 domain 的
 * `agentWorking`，这里只负责把值原样带过去）。
 *
 * **不猜**：`resolveParent` 找不到会话就返回 `undefined`，这里如实给 `null`——"读不到"不等于
 * "它在忙"，面板会当作不在忙（按钮照常可点），而不是永远转着。
 */
export const mainStatus = (deps: PanelSeams, body: PanelBody): { status: string | null } => {
  const parent = deps.resolveParent?.(textOf(body, 'sessionId')) as { status?: unknown } | undefined;
  return { status: typeof parent?.status === 'string' ? parent.status : null };
};

/**
 * 面板的"按提交记录"入口：把选中的东西展开成具体提交与文件。
 *
 * **判据不在这里**：`git/targets.ts` 的 `expandSelectionInput` 是「哪些勾选合法 / 怎么展开」唯一的
 * 一份实现，工具那条路（`tools/run.ts`）调的是同一个函数——两边对同一份 payload 必须给出同一种范围
 * （真发现 f_bebc7cc4：两处谓词各写一遍，空 repo 一边丢、一边接受）。
 */
export async function expandSelections(body: PanelBody, cwd: string): Promise<ScopeTarget[]> {
  return expandSelectionInput(body.targets, cwd);
}
