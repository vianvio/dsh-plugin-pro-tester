/**
 * 「发现」页的动作行：**三个按钮 + 最右侧一颗说明 ⓘ**。
 *
 * 为什么单独一个文件：三个动作各有各的边界（投递并唤醒、分批复核、批量移除），几十行说明与分支
 * 长在页签里，会把"清单怎么筛、怎么显示"淹掉；「发现」页签本身就够满的。
 *
 * **loading 的三种触发**（`working`）= 面板动作在飞 / 复核在跑 / 主对话正在干活：都是"现在别再点了"，
 * 两个主按钮一起转圈并禁用。「移除已修复」是本地清理，只在自己的请求在飞时转圈，不受前两者影响。
 *
 * 判据都不在这个文件里：要处理（修复）的集合是 domain 的 `fixTargets`，要复核的是 `verifyTargets`，
 * 已修复的是 `fixedChecks`——两颗主按钮的目标因此可以不一样（场景已变的只投不复核）。
 */
import { fixLoopLabel } from '../domain/fix-loop.js';
import type { Run } from '../domain/types.js';
import { useState, type ReactNode } from 'react';
import { Spinner } from './parts.js';
import { HelpTip } from './help-tip.js';
import { COLORS } from './theme.js';
import type { PanelEndpoint } from '../domain/panel-endpoints.js';

export interface ChecklistActionsProps {
  /**
   * 「开始修复」投的就是这批：`domain/checklist.ts` 的 `fixTargets`（待检查 + 仍未修复 + **场景已变**）。
   * 场景已变的那几条会带上"场景如何改变"的复核说明与当时的命令一起投出去。
   */
  fixIds: string[];
  /** 「校验完成情况」核的就是这批：`verifyTargets`（待检查 + 仍未修复）。它比上面少最后一类。 */
  verifyIds: string[];
  /** 「移除已修复」的目标。 */
  fixedIds: string[];
  sessionId?: string;
  /** 这份 run（只读它的 `fixLoop`：监督状态那一行由 `domain/fix-loop.ts` 的判据给）。 */
  run?: Run | null;
  act: (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;
  /** 宿主的报错：动作失败时要把"为什么"说清（这是刚拿到的那句原话）。 */
  error?: string;
  /** 现在在干活吗（面板动作在飞 / 核验中 / 主对话在干）：两个主按钮一起转圈并禁用。 */
  working: boolean;
  /** 动作的回话（一句；调用点负责让它过一会儿自己消失）。 */
  say: (text: string, bad?: boolean) => void;
  /** ⓘ 打开的那份说明正文（发现页那份在 `findings-help.tsx`）。 */
  help: ReactNode;
  /** 静态渲染（测试、截图）用：一打开就展开说明（默认收起）。 */
  initialHelp?: boolean;
}

export function ChecklistActions({ fixIds, verifyIds, fixedIds, sessionId, run, act, error, working, say, help, initialHelp }: ChecklistActionsProps) {
  /** 只有"移除已修复"自己的请求在飞：它是本地清理，核验中/主对话在干时照样能用。 */
  const [removing, setRemoving] = useState(false);

  const action = (label: string, onClick: () => void, variant: 'primary' | 'secondary', disabled: boolean, loading = false) => (
    <button
      type="button"
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        background: variant === 'primary' ? COLORS.primary : COLORS.neutral,
        border: 0,
        color: variant === 'primary' ? COLORS.onPrimary : COLORS.color,
        borderRadius: 6,
        padding: '7px 11px',
        fontSize: 11,
        fontWeight: variant === 'primary' ? 600 : 400,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {loading ? <Spinner /> : null}
      {label}
    </button>
  );

  /** 「开始修复」：投递之后**当场说清**投了几条、主对话会不会立刻开始（条数取宿主回话，不自己数）。 */
  const startFix = async () => {
    say('正在投递…');
    const reply = (await act('pro-tester/fix', { sessionId })) as { items?: number; woke?: boolean } | undefined;
    if (!reply) {
      say('没能投进主对话：见下面这条报错。', true);
      return;
    }
    say(
      reply.woke === false
        ? `已投进主对话（${reply.items ?? 0} 条），但这台宿主的投递不唤醒：你下一条消息会带上它。`
        : `已投进主对话（${reply.items ?? 0} 条）：它现在就开始处理。`,
    );
  };

  /**
   * 「校验完成情况」：**把待检查项复核到底**——一次点击就够。分批（每批 6 条）是宿主的资源节奏，
   * 批与批之间**自动接续**：面板只管把"要复核哪些"发过去，再说清先派了几条、还剩几条会自动接着派。
   * 以前面板自己切 6 条就收工，用户以为校验做完了（真事故："只校验了一部分，还剩下很多没做就停下了"）。
   *
   * `sessionId` **必须带上**：复核是子代理干的活，而子代理要挂在这个会话的活 agent 下面；
   * 不带的话宿主拿不到父代理，只会回一句"没有可挂的父代理"（真事故：那句话只出现在顶部横幅里）。
   */
  const startVerify = async () => {
    say(`正在开始校验 ${verifyIds.length} 条…`);
    const reply = (await act('pro-tester/verify', { ids: verifyIds, sessionId })) as { dispatched?: number; remaining?: number; alreadyRunning?: boolean } | undefined;
    if (!reply) {
      // 不猜原因：宿主回了什么就说什么（`error` 是这次动作刚拿到的那句），下面还会原样再显示一遍。
      say(`没能派出去：${error || '宿主没有回话——看一眼下面那条报错。'}`, true);
      return;
    }
    if (reply.alreadyRunning) {
      say(`已经在校验中：还剩 ${reply.remaining ?? 0} 条待派，会自动接着派完——不用再点。`);
      return;
    }
    const rest = reply.remaining ?? 0;
    say(`已派 ${reply.dispatched ?? 0} 条复核任务${rest > 0 ? `；剩下的 ${rest} 条等这批结束自动接着派` : ''}（复核完每条会写回它自己的状态）。`);
  };

  /** 「移除已修复」：一次把复核成「已修复」的条目移出清单——只动清单，不删发现与证据。 */
  const removeFixed = async () => {
    if (removing || !fixedIds.length) return;
    setRemoving(true);
    say(`正在移除 ${fixedIds.length} 条已修复的…`);
    const reply = await act('pro-tester/dismiss', { ids: fixedIds, sessionId });
    setRemoving(false);
    if (!reply) {
      say('没能移除：见下面这条报错。', true);
      return;
    }
    say(`已移除 ${fixedIds.length} 条已修复的（在「已移除」里可以恢复）。`);
  };

  // 修复监督那一行：这套拦截平时看不见（它只在"要结束了"时动手），所以要有一行如实说它现在的状态——
  // 否则用户分不清"没拦"是因为做完了、还是因为根本没生效（判据在 domain/fix-loop.ts）。
  const loopLabel = run ? fixLoopLabel(run) : undefined;
  return (
    <div className="pt-actions" style={{ marginBottom: 6 }}>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      {action('开始修复', () => void startFix(), 'primary', working || fixIds.length === 0, working)}
      {action('校验完成情况', () => void startVerify(), 'secondary', working || verifyIds.length === 0, working)}
      {action('移除已修复', () => void removeFixed(), 'secondary', removing || fixedIds.length === 0, removing)}
      {/* 说明在最右：解释文案都住在这颗 ⓘ 的全局弹窗里，动作行本身只留按钮。 */}
      <span style={{ flex: 1 }} />
      <HelpTip defaultOpen={initialHelp}>{help}</HelpTip>
    </div>
    {loopLabel ? (
      <div style={{ color: run?.fixLoop?.state === 'watching' ? COLORS.warn : COLORS.muted, marginTop: 6 }}>{loopLabel}</div>
    ) : null}
    </div>
  );
}
