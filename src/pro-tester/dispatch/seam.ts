/**
 * 子代理接缝：本插件只依赖子代理运行时的一小块。
 *
 * 刻意**不 import 它的类型**：这个插件在"没有 subagents 服务"的部署里也要能装上
 * （声明 inject 会把整个插件挡在加载门槛外）。读不到时降级成单机顺序执行并**明说**，
 * 而不是安静地假装并行。
 */
import type { CleanupReport, CleanupRequest } from '../domain/temp-files.js';
import type { Run, Task } from '../domain/types.js';
import type { ContractKind } from '../method/contract-check.js';

export interface SubagentModelOptions {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/** 一次性分派的输入（0.2.0 的 `start`、0.2.1 的嵌套 `startActivation` 与 0.2.2 的拍平 `startActivation` 都归一到这个形状）。 */
export interface SubagentStartRequest {
  label?: string;
  prompt: unknown[];
  parent: unknown;
  signal: AbortSignal;
  outputSchema?: unknown;
  agentOptions?: unknown;
}

export interface ChildSessionError {
  message: string;
  code?: string;
}

/** 一次性子代理的句柄：各平台版本都归一成 `id` + `result` + `dispose`。 */
export interface SubagentChild {
  id: { toString(): string } | string;
  result: Promise<{ output?: unknown; structured?: unknown; diagnostic?: string; stopReason?: string }>;
  dispose(): Promise<void>;
  /** 可选活动观测（宿主侧订阅该子会话的 `session/event`）：用于空闲卡死检测与捕获底层 `turn/end` 错误。 */
  watchActivity?: (onActivity: () => void, onError?: (error: ChildSessionError) => void) => () => void;
}

export interface SubagentSeam {
  list(): string[];
  /** 0.2.2+ 删除 `list()` 改用 `getProvider(name)` 时，用于精确核验显式请求的自定义提供方。 */
  hasProvider?: (name: string) => boolean;
  start(name: string, request: SubagentStartRequest): Promise<SubagentChild>;
  /** 主对话当前选择（可能还没有发过请求），供常驻创建与复用隔离共用。 */
  currentModelOptions?: (parent: unknown) => SubagentModelOptions | undefined;
  /**
   * 平台原对象（可选）。
   *
   * dispatch 只认上面的归一化 `start`；常驻/续话那条腿（`startContinuable` / `startActivation`、
   * `prompt`、`drainContinuableChildren` / `drainChildren` / `activation.dispose`）的形状仍由
   * `host/resident.ts` 处理，它需要拿回平台原对象。平台版本差异只在 `host/services.ts` 与
   * `host/resident.ts` 两处消化。
   */
  readonly platform?: unknown;
}

export interface DispatchTaskInput {
  label: string;
  area: string;
  prompt: string;
  /** 用哪个分析策略（`domain/strategy.ts` 的 id）。带策略的任务会先采集事实、再带 skill 出发。 */
  strategy?: string;
  /** 策略的显示名（报告与面板用；由调用方填，免得再查一次表）。 */
  strategyLabel?: string;
  /** 这是复核任务：结构化回传走 `dispatch/check.ts` 的契约，回收时写进待检查清单，不产生新发现。 */
  checkOf?: string;
  /**
   * 这个任务的自校正文（写哪个文件、跑哪条命令校）。
   *
   * 为什么挂在任务上而不是在 `childPrompt` 里现算：探针与复核**两条提示词构造路径**都要它，
   * 而"结果写哪"取决于任务（并行探针不能共用一个草稿文件）——同一个任务在两条路上必须是同一段话。
   */
  contractCheck?: string;
}

export interface DispatchDeps {
  /**
   * 这次分派属于哪一次测试：**只读快照**（标题、范围、方向意图）。
   *
   * 别把它当成"我改的就是这一份"——`tester_status` 会把 store 里的 run 换成新对象
   * （`store.load(true)`），而探针自己就会调它。写 run 只有一条路：`mutate`，按 id 找。
   */
  run: Run;
  /** 提交记录展开出来的范围描述（`domain/run.ts` 的 `describeTargets`）。 */
  targets?: string;
  subagents: SubagentSeam | undefined;
  parent: unknown;
  signal: AbortSignal;
  /**
   * **写 run 的唯一出口**：宿主把它接到 `store.mutate` 上——改动落到 store **当前**那一份 run 上，
   * 改完立刻落盘。
   *
   * 为什么不是"拿着 run 对象自己改 + persist"：分派是后台跑的（分钟级），这段时间里别人会动同一份
   * run；攥着旧对象改的后果是探针跑完了也没人看得到（真事故见 `dispatch/worker.ts` 顶部）。
   */
  mutate: <T>(change: (run: Run) => T) => Promise<T>;
  /**
   * 「时效性核对」那段正文（`method/freshness.ts` 的 `webCheckRecipe`）。
   *
   * **必须由宿主注入**（`host/install.ts`：`() => webCheckRecipe(resolveWebScripts())`）：
   * dispatch 层不许 import `node:`，而解析脚本路径要读磁盘（`analysis/web-scripts.ts`）。
   * 传函数而不是字符串：宿主每批都重新解析一次，于是进程内改环境变量立刻生效——
   * 同一个 run 里的所有探针仍然看到同一条命令（它们在同一批里取同一次解析结果）。
   */
  webRecipe: () => string;
  /**
   * 收尾清理：一批探针跑完、结果吸收之后，把中间文件与探针会话记录删掉（实现在 `host/temp-clean.ts`）。
   *
   * 为什么也要宿主注入：删东西要读磁盘（`node:fs`），dispatch 层不许 import `node:`。
   * 没给就不清（测试与嵌入式用法照旧跑），清理结果会落成一条时间线。
   */
  cleanup?: (request: CleanupRequest) => Promise<CleanupReport>;
  /**
   * 登记一个活着的子代理，返回"注销"函数（见 `host/run-control.ts`）。
   *
   * 为什么要由 dispatch 层登记：句柄只在 `subagents.start()` 的返回值里，而"停止"要能把它关掉。
   * 没注入就不登记（测试与嵌入式用法照旧跑；这种情形下"停止"只取消信号）。
   */
  trackChild?: (child: { dispose(): Promise<void> }) => () => void;
  /**
   * **复用同一个子代理会话**（用户拍的口径：同 run 同方向重跑 / 同 run 同发现复核可以复用；
   * 跨 run、或发现被改写过（`where` 变）强制新起——判据见 `domain/reuse.ts`）。
   *
   * 宿主注入；`enabled` 为假（默认）时整条复用分支不生效，走原来的一次性分派。
   * 之所以逐项注入而不是"一个函数"：这四件事分别对应平台的四个能力，缺哪个就只缺哪一段。
   */
  reuse?: {
    enabled: boolean;
    take(key: string, parent: unknown): { childId: string } | undefined;
    keep(key: string, childId: string, parent: unknown): void;
    followup(childId: string, text: string): Promise<{ ok: boolean; error?: string }>;
    /** 等结果文件（超时返回 undefined）；`timeoutMs` 由 dispatch 侧给上限，传入 `run` 以锚定 `run.scope.repo`。 */
    awaitDraft(path: string, since: number, timeoutMs: number, run?: Run): Promise<string | undefined>;
    /** 复用失败（追问失败/超时/非契约）时立即摘除名册并 drain 常驻子代理。 */
    evict?: (key: string, parent: unknown) => Promise<void>;
    /** 首轮失败时释放尚未入池的常驻子代理，避免占满并发席位。 */
    drain?: (childId: string, parent: unknown) => Promise<void>;
    /** 起一个**常驻可续话**的孩子（平台不支持时返回 undefined → 回落一次性分派）。 */
    startResident?: (input: { provider: string; label: string; text: string; parent: unknown; signal: AbortSignal }) => Promise<{ childId: string } | undefined>;
  };
  /**
   * 「交回之前先自校」那段正文（宿主注入；见 `analysis/json-contract.ts`）。
   *
   * 传的是**函数**：这次结果写哪个文件、对着哪份 schema 校，都由这一层算好了再交给它渲染
   * （schema 的绝对路径只有宿主解析得出来：插件可能装在 profile 下走产物、也可能在仓库里走源码）。
   * 没注入时提示词仍会给一段"没有校验器、请手检并如实说明"的正文——绝不安静地不提这件事。
   */
  contractRecipe?: (input: { resultPath: string; kind: ContractKind }) => string;
  /**
   * 读**交付文件**（宿主注入；见 `analysis/result-file-io.ts` 与 `dispatch/delivery.ts`）。
   *
   * 为什么是注入而不是 dispatch 自己读：读盘要 `node:fs`，dispatch 层不许 import `node:`。
   * 为什么必须读文件：结果的**权威那一份**是探针写进 `.pro-tester/results/<run>/` 的正文（校验器校的
   * 就是它），`structured_output` 的参数只是退路——真事故（2026-10-14）里交回那次工具调用因为参数
   * 转义坏了而根本没成立，盘上那份却一直是好的。
   *
   * **`run` 是显式参数**（不在宿主侧闭包住）：相对路径的锚就是这次 run 的范围根，而 `run` 每次都在
   * 调用处（`dispatch/delivery.ts` 手里那份才是权威的）；宿主那条装配里闭包住的 run 会是**快照**，
   * 探针自己重读盘之后就对不上了。写法照 `mutate` 那条路：**每次调用把当前那份交进去**。
   *
   * 没注入＝这台宿主没有这条路：回收退回"参数 / 文本"那两处（`dispatch/delivery.ts`）。
   */
  readResultFile?: (run: Run, input: { path: string; since: number }) => Promise<
    { ok: true; path: string; text: string } | { ok: false; path: string; reason: 'missing' | 'stale' | 'unreadable'; detail: string }
  >;
  /** 常规一次性探针的总耗时硬上限（毫秒，默认 30 分钟）；超时先抢救交付文件，再自动 dispose。 */
  probeTimeoutMs?: number;
  /** 探针无进展空闲超时上限（毫秒，默认 10 分钟）；连续无会话事件即判定卡死并终止。 */
  probeIdleTimeoutMs?: number;
  /** 瞬态通道错误（如重启后座席尚未上线 `MESH_SEAT_OFFLINE`）自动重试的基础退避时长（毫秒，默认 2500）。 */
  transientRetryDelayMs?: number;
  /** 探针回收后自动执行其自带可执行用例（由配置开关 `autoRunCases` 控制）。 */
  autoRunCases?: (runId: string, findingIds: readonly string[]) => Promise<void>;
  log?: (message: string, data?: Record<string, unknown>) => void;
  /**
   * **失败路径**的留痕口（宿主注入；见 `host/install.ts`）。
   *
   * 真发现：这一层从前只有一个 `log`（宿主把它接成 `diag.info`），于是"探针失败 / 说明没落进 run /
   * 自动开跑失败"和"开始一次测试"在诊断报告里**同一个级别**——出事时只能靠肉眼在几百行 info 里找。
   * 有它之后，失败用 warn（诊断报告里一眼能看到级别），过程留痕照旧 info。
   *
   * 可选：没注入就退回 `log`（`logWarn ?? log`），不会静默丢；宿主那条路始终会注入。
   */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
}

export interface DispatchResult {
  started: { taskId: string; label: string; area: string; strategy?: string; checkOf?: string }[];
  /** 立刻返回时是空数组；`wait: true` 时是每个任务的结局。 */
  settled: { taskId: string; state: Task['state']; findingIds: string[]; summary?: string; error?: string }[];
  provider: string;
  concurrency: number;
  unavailable?: string;
  /** 按策略一键并行时，没有登记的方向（如实说，而不是静默丢掉）。 */
  unknownStrategies?: string[];
  /** 要复核但找不到的发现 id（同样如实说）。 */
  unknownChecks?: string[];
  /**
   * 这批任务**全部落定**（成功、失败都算）的句柄。`wait: false` 时，宿主就是靠它知道"该接下一批了"
   * ——「校验完成情况」的分批自动接续（`dispatch/verify.ts`）读的就是它。
   *
   * 没有任务、或第一批就派不出去时是 `undefined`。
   */
  background?: Promise<void>;
}
