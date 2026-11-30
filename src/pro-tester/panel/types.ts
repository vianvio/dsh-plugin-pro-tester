/**
 * 面板的视图类型。
 *
 * 这里**不重新定义 run**：面板展示的就是 `domain/types.ts` 里的 `Run`——避免出现第二份视图
 * 类型（域里加了字段、面板看不见）。
 *
 * 类型 import 在客户端产物里会被擦除，所以从 `git/`、`dispatch/` 借类型不会把宿主的运行时代码
 * 带进浏览器。
 */
import type { PanelEndpoint } from '../domain/panel-endpoints.js';
import type { HostBuildInfo, Run, TargetSelection } from '../domain/types.js';
import type { RepoScan } from '../git/parse.js';
import type { Parallelism } from '../dispatch/provider.js';

export type { HostBuildInfo, Run, RepoScan, Parallelism };

/** 面板调用宿主的那条 RPC：端点名只认唯一名单（写错一个字母，测试与类型检查都会红）。 */
export type Call = (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;

/** 一个被勾选的测试目标。 */
export type Selection = TargetSelection;

export interface PanelState {
  /**
   * 这一份 run。
   *
   * 宿主说"没变"时会**省略**它（`unchanged: true`）：那说明客户端手里那份就是最新的，合并时保留
   * 原对象引用即可（`view.tsx` 的 `useMemo(..., [run])` 因此才可能命中）。所以类型上它是可选的
   * ——读的地方一律写 `state?.run ?? null`。
   */
  run?: Run | null;
  /** 这一份 run 是哪个版本（`domain/panel-payload.ts` 的 `panelRevision`）：下次轮询带回去当变更判据。 */
  rev?: string;
  /** 宿主说"你手里那份没变"：`run` 缺席，其余几个轻量字段照旧。 */
  unchanged?: boolean;
  parallelism: Parallelism;
  /** 宿主半的构建/加载信息；老宿主没有这一项（那就是 `undefined`）。 */
  host?: HostBuildInfo | null;
  /**
   * 主对话那个活代理的原始 `status`（`idle | running`，DSH 的 `AgentStatus`）；读不到就是 `null`。
   *
   * 面板靠它把动作按钮切成 loading：主对话正在干活时，再点「开始修复 / 校验完成情况」没有意义。
   * 判据不在面板里重写一份——`domain/run.ts` 的 `agentWorking` 说了算。老宿主没有这一项 →
   * 当作不在忙（按钮照常可点），而不是永远转着。
   */
  main?: { status: string | null } | null;
}

export type PanelTab = 'directions' | 'findings' | 'process';

/** 新建测试的三种统一范围来源：按提交记录 / 按描述 / 治理 .pro-tester/cases/ 测试套件。 */
export type NewRunMode = 'git' | 'describe' | 'governance';

export interface PanelProps {
  call: Call;
  /**
   * 已知的初始状态：先用它画一屏，再去问宿主。
   *
   * 两个用处：一是打开面板时不闪一下空白（上一次的状态通常还在手上），二是**让面板能被静态渲染**
   * ——服务端渲染不会跑 effect，没有这一项就只能测到空状态，而渲染崩掉（`run.findings` 上是
   * undefined 之类）恰恰是这类面板最常见的故障。
   */
  state?: PanelState | null;
  /** 打开时停在哪个页签（默认"分析方向"）；截图与静态渲染用它看别的页签。 */
  initialTab?: PanelTab;
  /** 打开时是否展开顶栏的「场景与套件基线」抽屉（静态渲染/测试用）。 */
  initialBaselineOpen?: boolean;
  /** 新建向导初始范围模式与步骤（静态渲染/测试用）。 */
  initialMode?: NewRunMode;
  initialStep?: 0 | 1;
  /** 所属主会话：入口固定 id / 工作区，不能随界面的当前会话漂移。 */
  session?: () => PanelSession;
  /** 当前会话的工作区：找仓库要按它找，不能按宿主进程的 cwd（那常常是 app 自己的目录）。 */
  cwd?: string;
  /** 当前会话 id：面板上的「开始修复」用它把清单投回这个会话。 */
  sessionId?: string;
  /** 已知的仓库列表（同 `state`：先画一屏，再去问宿主；也让面板能被静态渲染）。 */
  repos?: RepoScan[];
}

/** 当前会话：面板要靠它找仓库（"按提交记录"列谁）。 */
export interface PanelSession {
  id?: string;
  cwd?: string;
}

/** 勾选项的唯一键：同一个仓库的同一类选择只能勾一次。 */
export const selectionKey = (selection: Selection): string => `${selection.repo}\u0000${selection.kind}\u0000${selection.ref ?? ''}`;
