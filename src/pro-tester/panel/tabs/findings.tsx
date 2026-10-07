/**
 * 「发现」页签 = **发现 + 待检查合起来的那一份**。
 *
 * 从前是两个页签：一个列"发现了什么"，一个列"还剩几条没修"——同一份数据、同一个序、同一条问题，
 * 只会让人来回切着看，然后发现"同一条卡在两边的说法不一样"。现在一条问题只有一张卡：等级、复核
 * 状态、证据、移除全在这一张上，顶上是这份清单的**三个动作**（开始修复 / 校验完成情况 / 移除已修复）。
 *
 * 动作行是用户拍过的样子：**按钮 + 最右侧一颗 ⓘ**。解释文案（每个动作干什么、"仅静态"什么意思、
 * 两行筛选是两根轴…）都收进那颗 ⓘ 的弹窗（正文在同目录的 `findings-help.tsx`），页面上只留**当前
 * 状态**：抬头那行统计、按钮上的 loading、卡片上的 chip。loading 的三种触发——面板动作在飞
 * （`busy`）、复核在跑（`stats.checking`）、主对话在干活（`mainWorking`）——都是"现在别再点了"。
 *
 * 排序用 domain 的 `compareFindings`（与报告同一份规则）：第一条就是最该先修的；每条问题的改法与
 * "能抓住它的测试"跟着卡片走（展开可见），「方案」页签不重复逐条改法。
 */
import { useEffect, useRef, useState } from 'react';
import { directionOf } from '../../domain/run.js';
import { STRATEGY_TEXT_LIST } from '../../method/strategies.js';
import { FilterRow } from '../filter-row.js';
import { compareFindings, kindLabel, scorecard } from '../../domain/finding.js';
import { FINDING_KINDS, type Finding } from '../../domain/types.js';
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../../domain/checklist.js';
import { FindingCard } from '../finding-card.js';
import { HelpTip } from '../help-tip.js';
import { FindingsHelp } from '../findings-help.js';
import { useFindingDetail } from '../use-detail.js';
import { Spinner, section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { PanelEndpoint } from '../../domain/panel-endpoints.js';
import type { Run } from '../types.js';

/** 一次「校验完成情况」的批次上限由宿主定（`dispatch/verify.ts` 的 `CHECK_BATCH`）：面板只发"要复核哪些"。 */

export interface FindingsTabProps {
  run: Run;
  /** 当前会话 id：两个动作都要它（投递清单要用它，派复核任务要用它取这个会话的活父代理）。 */
  sessionId?: string;
  busy: boolean;
  /** 主对话（那个会话的活 agent）现在在干活吗：`state.main.status` 经 `agentWorking` 判出来的。 */
  mainWorking?: boolean;
  /** 面板当前的报错：显示在按钮**旁边**——清单几十条时，顶部的横幅早被滚出视野了。 */
  error?: string;
  act: (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;
  openFinding: string;
  onToggle: (id: string) => void;
  /** 静态渲染（测试、截图）用的初始筛选方向；`null`/不给 = 全部。 */
  initialDirection?: string | null;
  /** 静态渲染（测试、截图）用：一打开就展开那颗 ⓘ 的说明（默认收起）。 */
  initialHelp?: boolean;
}

export function FindingsTab({ run, sessionId, busy, mainWorking, error, act, openFinding, onToggle, initialDirection, initialHelp }: FindingsTabProps) {
  const dismissed = new Set(run.checklist?.dismissed ?? []);
  /**
   * 两行筛选，**两种轴分开**：
   *
   * * **类别**（`finding.kind`）——与卡片上那个 chip 逐字相同（重复代码 / 测试缺口…），筛出来的每张卡都有这个标签；
   * * **方向**（`directionOf`，哪个探针找出来的）——与报告的方向汇总同一份判据。
   *
   * 为什么必须有类别这一行：真反馈"筛选项和结果的 tag 不匹配"——人按「架构：分层与依赖」筛，看到一屏
   * 「重复代码」。那是两根轴（方向 vs 类别），只给方向那行时，卡片上就没有同名标签可对。两行都给，
   * 各自标清轴名，还能叠加（例如：方向=架构 且 类别=重复代码）。
   */
  const [direction, setDirection] = useState<string | null>(initialDirection ?? null);
  const [kind, setKind] = useState<string | null>(null);
  const all = [...run.findings]
    .sort(compareFindings)
    .map((finding) => ({ ...checkItemOf(run, finding), dismissed: dismissed.has(finding.id), direction: directionOf(run, finding.source), kind: finding.kind }));
  /** 轴 → 计数（按当前清单数；顺序按 domain 的定义走，不在这里另排一套）。 */
  const counts = (pick: (item: (typeof all)[number]) => string, order: readonly string[]) => {
    const buckets = new Map<string, number>();
    for (const item of all) buckets.set(pick(item), (buckets.get(pick(item)) ?? 0) + 1);
    return [...buckets.entries()].sort((left, right) => {
      const at = order.indexOf(left[0]);
      const bt = order.indexOf(right[0]);
      return (at === -1 ? 99 : at) - (bt === -1 ? 99 : bt);
    });
  };
  const kindCounts = counts((item) => item.kind, FINDING_KINDS);
  const directionCounts = counts((item) => item.direction, [...STRATEGY_TEXT_LIST.map((strategy) => strategy.label), '宿主', '自定义探针']);
  const items = all.filter((item) => (!direction || item.direction === direction) && (!kind || item.kind === kind));
  const stats = checklistStats(run);
  const cards = scorecard(run);
  /** 要动手的集合：**只认 domain 的 `verifyTargets`**——面板不再写第四份判据（真发现 #2/#4）；两个动作共同的目标就是它。 */
  const targets = new Set(verifyTargets(run).map((item) => item.finding.id));
  const todo = items.filter((item) => targets.has(item.finding.id));
  const verifyIds = todo.map((item) => item.finding.id);
  /** 「移除已修复」的目标：domain 的 `fixedChecks`（已移除的不在其中），再按当前筛选收窄——所见即所得。 */
  const fixed = new Set(fixedChecks(run).map((item) => item.finding.id));
  const fixedIds = items.filter((item) => fixed.has(item.finding.id)).map((item) => item.finding.id);
  /**
   * 上一次动作的回话。两个动作都是**异步**的（清单进的是主对话的下一回合；复核要派子代理跑几分钟），
   * 点完必须当场有个回话——否则就是"点了没反应"（真事故：失败信息只出现在面板最顶上的横幅里，
   * 而清单有 33 条、人正滚在底部）。但说明文案已经搬进 ⓘ，回话只留一句、10 秒后自己消失：
   * 常驻的"上一条结果"只会变成新的文字墙。
   */
  const [note, setNote] = useState('');
  const [noteBad, setNoteBad] = useState(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = (text: string, bad = false) => {
    setNote(text);
    setNoteBad(bad);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), 10_000);
  };
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  /** 展开一条发现时向宿主取详情（`pro-tester/detail`）；带时序的部分在 use-detail.ts。 */
  const detail = useFindingDetail(act, sessionId, openFinding);
  /**
   * 三个按钮共用的"现在在干活"：面板动作在飞、复核在跑、主对话在干。任何一个成立，两个动作按钮
   * 就一起转圈并禁用——它们干的是同一件事的两半（派活 / 验活），一边在跑时另一边点了也没意义。
   */
  const working = busy || stats.checking > 0 || Boolean(mainWorking);

  const action = (label: string, onClick: () => void, variant: 'primary' | 'secondary', disabled: boolean, loading = false) => (
    <button
      type="button"
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        background: variant === 'primary' ? COLORS.accent : COLORS.neutral,
        border: 0,
        color: variant === 'primary' ? '#0b1220' : COLORS.color,
        borderRadius: 6,
        padding: '4px 10px',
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

  /** 「开始修复」：投递之后**当场说清**投了几条、主对话会不会立刻开始。 */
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
    if (!fixedIds.length) return;
    say(`正在移除 ${fixedIds.length} 条已修复的…`);
    const reply = await act('pro-tester/dismiss', { ids: fixedIds, sessionId });
    if (!reply) {
      say('没能移除：见下面这条报错。', true);
      return;
    }
    say(`已移除 ${fixedIds.length} 条已修复的（可逐条「恢复」）。`);
  };

  return (
    <>
      {section(
        `发现（${cards.total}）`,
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          已验证 {cards.verified} · 仅静态 {cards.static} · 待检查 {stats.open}
          {stats.checking ? ` · 核验中 ${stats.checking}` : ''} · 已修复 {stats.fixed} · 仍未修复 {stats.unfixed} · 说不清 {stats.unclear}
          {stats.obsolete ? ` · 场景已变 ${stats.obsolete}` : ''}
          {stats.dismissed ? ` · 已移除 ${stats.dismissed}` : ''}
        </span>,
      )}

      {kindCounts.length > 1 && (
        <FilterRow axis="按类别" entries={kindCounts.map(([value, count]) => ({ value, label: kindLabel(value as Finding['kind']), count }))} active={kind} total={all.length} onPick={setKind} showAll />
      )}
      {directionCounts.length > 1 && (
        <FilterRow axis="按方向" entries={directionCounts.map(([label, count]) => ({ value: label, label, count }))} active={direction} total={all.length} onPick={setDirection} />
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
        {action('开始修复', () => void startFix(), 'primary', working || todo.length === 0, working)}
        {action('校验完成情况', () => void startVerify(), 'secondary', working || verifyIds.length === 0, working)}
        {action('移除已修复', () => void removeFixed(), 'secondary', busy || fixedIds.length === 0)}
        {/* 说明在最右：解释文案都住在这颗 ⓘ 里（点开才看），动作行本身只留按钮。 */}
        <span style={{ flex: 1 }} />
        <HelpTip defaultOpen={initialHelp}>
          <FindingsHelp stats={stats} staticCount={cards.static} todo={todo.length} />
        </HelpTip>
      </div>
      {note && <div style={{ fontSize: 11, color: noteBad ? COLORS.bad : COLORS.ok, marginBottom: 6 }}>{note}</div>}
      {(direction || kind) && (
        <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 6 }}>
          筛选中：{direction && <strong>{direction}</strong>}
          {direction && kind ? ' · ' : ''}
          {kind && <strong>{kindLabel(kind as Finding['kind'])}</strong>}
          （{items.length} 条）——计数与下面的清单都只算这一批；再点一次标签回到全部（两根轴怎么区分见右边的说明）。
        </div>
      )}
      {/* 宿主的报错只要在，就原样显示（刷新成功后 `error` 会被清掉，不会积着）。 */}
      {error && (
        <div style={{ fontSize: 11, color: COLORS.bad, marginBottom: 6, padding: '4px 6px', border: `1px solid ${COLORS.bad}66`, borderRadius: 6 }}>
          宿主说：{error}
        </div>
      )}

      {items.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>还没有记录发现。</div>}
      {items.map((item) => (
        <FindingCard
          key={item.finding.id}
          finding={item.finding}
          evidence={run.evidence}
          open={openFinding === item.finding.id}
          onToggle={() => onToggle(item.finding.id)}
          status={item.status}
          {...(item.result ? { result: item.result } : {})}
          {...(item.checking ? { checking: true } : {})}
          {...(item.checkFailed ? { checkFailed: true } : {})}
          {...(item.checkError ? { checkError: item.checkError } : {})}
          {...(item.checkTaskId ? { checkTaskId: item.checkTaskId } : {})}
          direction={item.direction}
          dismissed={item.dismissed}
          busy={busy}
          onDismiss={(undo) => void act('pro-tester/dismiss', { ids: [item.finding.id], undo, sessionId })}
          detailLine={openFinding === item.finding.id ? detail : null}
        />
      ))}
    </>
  );
}
