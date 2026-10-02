/**
 * 面板的视图类型。
 *
 * 这里**不重新定义 run**：面板展示的就是 `domain/types.ts` 里的 `Run`——避免出现第二份视图
 * 类型（域里加了字段、面板看不见）。
 *
 * 类型 import 在客户端产物里会被擦除，所以从 `git/`、`dispatch/` 借类型不会把宿主的运行时代码
 * 带进浏览器。
 */
import type { Run, TargetSelection } from '../domain/types.js';
import type { RepoScan } from '../git/parse.js';
import type { Parallelism } from '../dispatch/provider.js';

export type { Run, RepoScan, Parallelism };

/** 面板调用宿主的那条 RPC。 */
export type Call = (endpoint: string, payload?: unknown) => Promise<any>;

/** 一个被勾选的测试目标。 */
export type Selection = TargetSelection;

export interface PanelState {
  run: Run | null;
  parallelism: Parallelism;
}

export type PanelTab = 'process' | 'findings' | 'checks' | 'plan' | 'report';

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
  /** 打开时停在哪个页签（默认"过程"）；截图与静态渲染用它看别的页签。 */
  initialTab?: PanelTab;
  /** 已知的报告文本（同 `state`：先画一屏；静态渲染不跑 effect）。 */
  initialReport?: string;
  /** **活读取**当前会话：面板每次渲染现取，所以切会话时它跟着切（`cwd`/`sessionId` 是静态回退）。 */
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
