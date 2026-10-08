/**
 * 「发现」页签 = **发现 + 待检查合起来的那一份**。
 *
 * 从前是两个页签：一个列"发现了什么"，一个列"还剩几条没修"——同一份数据、同一个序、同一条问题，
 * 只会让人来回切着看，然后发现"同一条卡在两边的说法不一样"。现在一条问题只有一张卡：等级、复核
 * 状态、证据、移除全在这一张上，顶上是这份清单的**三个动作**（开始修复 / 校验完成情况 / 移除已修复）。
 *
 * 动作行是用户拍过的样子：**按钮 + 最右侧一颗 ⓘ**。解释文案都收进那颗 ⓘ 的**全局弹窗**
 * （正文在 `findings-help.tsx`，弹窗本体在 `../help-tip.tsx`），页面上只留**当前状态**：抬头那行统计、
 * 按钮上的 loading、卡片上的 chip。loading 的三种触发（`busy` / `stats.checking` / `mainWorking`）
 * 见 `../checklist-actions.tsx`。
 *
 * **移除 = 真的从清单里去掉**（真反馈："不是只打个标签，界面上还是一大堆"）：移除的卡片当场消失，
 * 它们被收进「已移除 N」那支单独的清单——默认不占版面，点开才能逐条恢复。报告与证据照旧完整。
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
import { ChecklistActions } from '../checklist-actions.js';
import { FindingsHelp } from '../findings-help.js';
import { useFindingDetail } from '../use-detail.js';
import { section } from '../parts.js';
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
  /** 静态渲染（测试、截图）用：一打开就停在「已移除」那支清单上（默认停在正常清单）。 */
  initialRemoved?: boolean;
}

export function FindingsTab({ run, sessionId, busy, mainWorking, error, act, openFinding, onToggle, initialDirection, initialHelp, initialRemoved }: FindingsTabProps) {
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
  const live = all.filter((item) => !item.dismissed);
  const removed = all.filter((item) => item.dismissed);
  /** 「已移除」是一支单独的清单：默认不看它（移除就是真的从清单里消失），想看/想恢复再调出来。 */
  const [showRemoved, setShowRemoved] = useState(Boolean(initialRemoved));
  /** 这次画的是哪一批：默认是"还在清单上的"；「已移除」打开时换成被移除的那批。 */
  const scoped = showRemoved ? removed : live;
  /** 轴 → 计数（按当前这批清单；顺序按 domain 的定义走，不在这里另排一套）。 */
  const counts = (list: typeof all, pick: (item: (typeof all)[number]) => string, order: readonly string[]) => {
    const buckets = new Map<string, number>();
    for (const item of list) buckets.set(pick(item), (buckets.get(pick(item)) ?? 0) + 1);
    return [...buckets.entries()].sort((left, right) => {
      const at = order.indexOf(left[0]);
      const bt = order.indexOf(right[0]);
      return (at === -1 ? 99 : at) - (bt === -1 ? 99 : bt);
    });
  };
  const kindCounts = counts(scoped, (item) => item.kind, FINDING_KINDS);
  const directionCounts = counts(scoped, (item) => item.direction, [...STRATEGY_TEXT_LIST.map((strategy) => strategy.label), '宿主', '自定义探针']);
  const picked = (list: typeof all) => list.filter((item) => (!direction || item.direction === direction) && (!kind || item.kind === kind));
  const items = picked(scoped);
  const stats = checklistStats(run);
  const cards = scorecard(run);
  /** 要动手的集合：**只认 domain 的 `verifyTargets`**——面板不再写第四份判据（真发现 #2/#4）；两个动作共同的目标就是它。 */
  const targets = new Set(verifyTargets(run).map((item) => item.finding.id));
  /** 动作的目标只算**还在清单上**的那些（与"正在翻已移除"无关）：回头看历史不该把动作也停掉。 */
  const todo = picked(live).filter((item) => targets.has(item.finding.id));
  const verifyIds = todo.map((item) => item.finding.id);
  /** 「移除已修复」的目标：domain 的 `fixedChecks`（已移除的不在其中），再按当前筛选收窄——所见即所得。 */
  const fixed = new Set(fixedChecks(run).map((item) => item.finding.id));
  const fixedIds = picked(live).filter((item) => fixed.has(item.finding.id)).map((item) => item.finding.id);
  /**
   * 上一次动作的回话。三个动作都是**异步**的（清单进的是主对话的下一回合；复核要派子代理跑几分钟），
   * 点完必须当场有个回话——否则就是"点了没反应"（真事故：失败信息只出现在面板最顶上的横幅里，
   * 而清单有 33 条、人正滚在底部）。说明文案已经搬进 ⓘ，回话只留一句、10 秒后自己消失。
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
  /** 三个按钮共用的"现在在干活"：面板动作在飞、复核在跑、主对话在干（见 checklist-actions.tsx）。 */
  const working = busy || stats.checking > 0 || Boolean(mainWorking);
  const emptyText = showRemoved
    ? '没有已移除的条目。'
    : live.length === 0 && cards.total > 0
      ? `清单空了：${removed.length} 条都在「已移除」里，点上面那颗按钮可以调出来恢复。`
      : '还没有记录发现（或当前筛选下没有条目）。';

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
        <FilterRow axis="按类别" entries={kindCounts.map(([value, count]) => ({ value, label: kindLabel(value as Finding['kind']), count }))} active={kind} total={scoped.length} onPick={setKind} showAll />
      )}
      {directionCounts.length > 1 && (
        <FilterRow axis="按方向" entries={directionCounts.map(([label, count]) => ({ value: label, label, count }))} active={direction} total={scoped.length} onPick={setDirection} />
      )}
      {removed.length > 0 && (
        <div style={{ marginBottom: 4 }}>
          {/* 已移除的不在清单上：这支清单是它们唯一的落脚点，恢复也只能从这里点。 */}
          <button
            type="button"
            aria-pressed={showRemoved}
            onClick={() => setShowRemoved((value) => !value)}
            style={{
              background: showRemoved ? `${COLORS.accent}22` : 'transparent',
              border: `1px solid ${showRemoved ? COLORS.accent : '#ffffff33'}`,
              color: showRemoved ? COLORS.accent : COLORS.muted,
              borderRadius: 999,
              padding: '1px 8px',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {showRemoved ? `回到清单（${live.length}）` : `已移除 ${removed.length}（点开可恢复）`}
          </button>
        </div>
      )}
      <ChecklistActions
        verifyIds={verifyIds}
        fixedIds={fixedIds}
        sessionId={sessionId}
        act={act}
        error={error}
        working={working}
        say={say}
        help={<FindingsHelp stats={stats} staticCount={cards.static} todo={todo.length} />}
        initialHelp={initialHelp}
      />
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

      {items.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>{emptyText}</div>}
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
          onDismiss={(undo) => {
            // 卡片会当场消失：回话说清它去哪了，别让人以为"点丢了"。
            say(undo ? '已放回清单。' : '已移除 1 条：在「已移除」里可以恢复。');
            void act('pro-tester/dismiss', { ids: [item.finding.id], undo, sessionId });
          }}
          detailLine={openFinding === item.finding.id ? detail : null}
        />
      ))}
    </>
  );
}
