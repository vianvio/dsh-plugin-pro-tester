/**
 * 「发现」页签 = **发现 + 待检查合起来的那一份**。
 *
 * 从前是两个页签：一个列"发现了什么"，一个列"还剩几条没修"——同一份数据、同一个序、同一条问题，
 * 只会让人来回切着看，然后发现"同一条卡在两边的说法不一样"。现在一条问题只有一张卡：等级、复核
 * 状态、证据、移除全在这一张上，顶上是这份清单的**三个动作**（开始修复 / 校验完成情况 / 移除已修复）。
 *
 * **抬头不再有标题与统计文字**（真反馈："开头的发现(52)就不需要了…直接做成筛选标签即可"）：页签本身
 * 就写着「发现」，而原来那行 `已验证 0 · 仅静态 52 · 待检查 0 · 已移除 52` 里的每个数现在都是一颗
 * **能点的筛选标签**——数字与"只看这一批"合成一件事。被移除的那支清单从前是顶部一颗独立的切换按钮
 * （点开一支单独清单、再点「回到清单」切回来），现在它就是状态轴上的一个取值：看它们点「已移除」，
 * 回来点「清单」。四根轴与判据在 `../finding-filters.ts`。
 *
 * 动作行是用户拍过的样子：**按钮 + 最右侧一颗 ⓘ**。解释文案都收进那颗 ⓘ 的**全局弹窗**
 * （正文在 `findings-help.tsx`，弹窗本体在 `../help-tip.tsx`），页面上只留**当前状态**：标签上的数、
 * 按钮上的 loading、卡片上的 chip。loading 的三种触发（`busy` / `stats.checking` / `mainWorking`）
 * 见 `../checklist-actions.tsx`。
 *
 * **移除 = 真的从清单里去掉**（真反馈："不是只打个标签，界面上还是一大堆"）：移除的卡片当场消失，
 * 要看/要恢复就去点那颗「已移除 N」。报告与证据照旧完整。
 *
 * 排序用 domain 的 `compareFindings`（与报告同一份规则）：第一条就是最该先修的；每条问题的改法与
 * "能抓住它的测试"跟着卡片走（展开可见），「方案」页签不重复逐条改法。
 */
import { useEffect, useRef, useState } from 'react';
import { directionOf } from '../../domain/run.js';
import { FilterRow } from '../filter-row.js';
import { compareFindings, scorecard } from '../../domain/finding.js';
import { checkItemOf, checklistStats, fixedChecks, fixTargets, verifyTargets } from '../../domain/checklist.js';
import {
  activeLabels,
  directionEntries,
  evidenceEntries,
  kindEntries,
  poolSize,
  stateEntries,
  visible,
  type EvidenceValue,
  type FilterItem,
  type FilterPicks,
  type StateValue,
} from '../finding-filters.js';
import { FindingCard } from '../finding-card.js';
import { ChecklistActions } from '../checklist-actions.js';
import { FindingsHelp } from '../findings-help.js';
import { useFindingDetail } from '../use-detail.js';
import { COLORS, tint } from '../theme.js';
import { caseReplyNote, resolveCheckRequest, runCaseRequest, type PanelEndpoint, type PanelResolveStatus, type RunCaseReply } from '../../domain/panel-endpoints.js';
import type { Finding, FindingKind } from '../../domain/types.js';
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
  /** 静态渲染（测试、截图）用：一打开就停在某颗状态标签上（`'dismissed'` = 已移除）。 */
  initialStatus?: StateValue;
  /** 静态渲染（测试、截图）用：一打开就停在某颗证据标签上（`'case'` = 有用例）。 */
  initialEvidence?: EvidenceValue;
}

export function FindingsTab({ run, sessionId, busy, mainWorking, error, act, openFinding, onToggle, initialDirection, initialHelp, initialStatus, initialEvidence }: FindingsTabProps) {
  const dismissed = new Set(run.checklist?.dismissed ?? []);
  /** 这份清单的材料：发现 + 它的复核状态 + 在不在清单上 + 哪个探针找的（四根轴的原料，判据都在 domain）。 */
  const items: FilterItem[] = [...run.findings]
    .sort(compareFindings)
    .map((finding) => ({ ...checkItemOf(run, finding), dismissed: dismissed.has(finding.id), direction: directionOf(run, finding.source) }));
  /**
   * 四根轴的当前取值：**状态 / 证据 / 类别 / 方向**（轴怎么分、计数怎么算都在 `../finding-filters.ts`）。
   *
   * 状态轴的默认值就是「清单」——被移除的不占版面（移除就是真的从清单里去掉）。
   */
  const [state, setState] = useState<StateValue>(initialStatus ?? 'checklist');
  const [evidence, setEvidence] = useState<EvidenceValue | null>(initialEvidence ?? null);
  const [kind, setKind] = useState<FindingKind | null>(null);
  const [direction, setDirection] = useState<string | null>(initialDirection ?? null);
  const picks: FilterPicks = { state, evidence, kind, direction };
  const shown = visible(items, picks);
  const labels = activeLabels(picks);
  const stats = checklistStats(run);
  const cards = scorecard(run);
  const removed = items.filter((item) => item.dismissed).length;
  /**
   * 两个动作各自的集合，都**只认 domain**——面板不再写第四份判据（真发现 #2/#4）：
   * 「校验完成情况」核 `verifyTargets`（待检查 + 仍未修复），「开始修复」投 `fixTargets`
   * （再多一类**场景已变**：它带着复核说明与当时的命令一起投，见 `domain/checklist.ts`）。
   */
  const targets = new Set(verifyTargets(run).map((item) => item.finding.id));
  const fixables = new Set(fixTargets(run).map((item) => item.finding.id));
  /**
   * 动作的目标只算**还在清单上**的那些：状态那根轴按「清单」算，别处的筛选照跟——
   * 于是"回头翻已移除"不会把动作停掉，而按类别/方向筛着看时，动作就是所见即所得。
   */
  const actionScope = visible(items, { ...picks, state: 'checklist' });
  const verifyIds = actionScope.filter((item) => targets.has(item.finding.id)).map((item) => item.finding.id);
  /** 「开始修复」的目标：`fixTargets` 那一份（比复核多"场景已变"），同样跟着当前筛选走。 */
  const fixIds = actionScope.filter((item) => fixables.has(item.finding.id)).map((item) => item.finding.id);
  /** 「移除已修复」的目标：domain 的 `fixedChecks`（已移除的不在其中），再按当前筛选收窄——所见即所得。 */
  const fixed = new Set(fixedChecks(run).map((item) => item.finding.id));
  const fixedIds = actionScope.filter((item) => fixed.has(item.finding.id)).map((item) => item.finding.id);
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
  /**
   * 「跑用例」：把这条发现带的用例落盘真跑（宿主执行面在 `dispatch/run-case.ts`）。
   *
   * 与其它动作一样是异步的（真起子进程、真等测试跑完），所以点完当场要有回话：跑失败说的不是
   * "出错了"，而是**现象被抓住了**——那是这条发现最硬的证据。回话只放在这张卡上（`caseNote`），
   * 因为一次只跑一条，全局那行会被别处的动作盖掉。
   */
  const [caseRunning, setCaseRunning] = useState('');
  const [caseNotes, setCaseNotes] = useState<Record<string, { text: string; bad: boolean }>>({});
  const runCase = async (finding: Finding) => {
    const label = finding.title.slice(0, 24);
    setCaseRunning(finding.id);
    setCaseNotes((current) => ({ ...current, [finding.id]: { text: `正在执行「${label}」的用例…`, bad: false } }));
    // 请求体与回话键名都取 domain 的那一份（`RUN_CASE_KEYS`）：两边各写一个字面串，改一边就是"点了没反应"。
    const reply = (await act('pro-tester/run-case', runCaseRequest(sessionId, finding.id))) as RunCaseReply | undefined;
    setCaseRunning('');
    if (!reply) {
      setCaseNotes((current) => ({ ...current, [finding.id]: { text: `这条用例没跑成：${error || '宿主没有回话——看顶上那条报错。'}`, bad: true } }));
      return;
    }
    // 文案由判词决定（`caseReplyNote`，纯函数、单测钉着）：抓住现象 / 通过 / 超时 / 没跑起来各有各的说法。
    setCaseNotes((current) => ({ ...current, [finding.id]: caseReplyNote(reply, label) }));
  };
  const resolveItem = async (findingId: string, status: PanelResolveStatus, noteText?: string) => {
    const reply = await act('pro-tester/resolve', resolveCheckRequest(sessionId, findingId, status, noteText));
    if (!reply) {
      say('没能保存这条裁决：见下面这条报错。', true);
      return;
    }
    const messages: Record<PanelResolveStatus, string> = {
      unfixed: '已确认要修（已放回待修复清单）：可点上方「开始修复」交给模型处理，或点「校验完成情况」。',
      fixed: '已标为「已修复」：可点上方「移除已修复」移出清单。',
      wontfix: '已标为「不修」：不再进入修复队列（展开卡片可随时「重新打开」）。',
      open: '已重新打开（待检查）：已放回修复与校验队列。',
    };
    say(messages[status]);
  };
  /** 三个按钮共用的"现在在干活"：面板动作在飞、复核在跑、主对话在干（见 checklist-actions.tsx）。 */
  const working = busy || stats.checking > 0 || Boolean(mainWorking);
  /** 一条都没有时说的话：清单空但有已移除的，要说清它们在哪、怎么调出来。 */
  const emptyText =
    cards.total === 0
      ? '还没有记录发现。'
      : state === 'dismissed'
        ? '「已移除」里没有条目。'
        : labels.length === 0 && removed > 0
          ? `清单空了：${removed} 条都在「已移除」里——点上面那颗「已移除 ${removed}」看它们（在那里能逐条恢复）。`
          : '当前筛选下没有条目——再点一次那颗标签（或它那行的「全部」）回到不筛。';

  return (
    <>
      {/* 抬头就是这四行标签：数字与"只看这一批"是同一件事（从前它是一行只读的统计文字）。 */}
      {cards.total > 0 && (
        <FilterRow
          axis="按状态"
          entries={stateEntries(items, picks)}
          active={state}
          total={items.length}
          // 「清单」是默认那一支，也是这一行的复位：点它（或点当前的标签）就回到不筛状态。
          onPick={(value) => setState(value ?? 'checklist')}
        />
      )}
      {cards.total > 0 && (
        <FilterRow axis="按证据" entries={evidenceEntries(items, picks)} active={evidence} total={poolSize(items, picks, 'evidence')} onPick={setEvidence} showAll />
      )}
      {kindEntries(items, picks).length > 1 && (
        <FilterRow axis="按类别" entries={kindEntries(items, picks)} active={kind} total={poolSize(items, picks, 'kind')} onPick={setKind} showAll />
      )}
      {directionEntries(items, picks).length > 1 && (
        <FilterRow axis="按方向" entries={directionEntries(items, picks)} active={direction} total={poolSize(items, picks, 'direction')} onPick={setDirection} showAll />
      )}
      <ChecklistActions
        fixIds={fixIds}
        verifyIds={verifyIds}
        fixedIds={fixedIds}
        run={run}
        sessionId={sessionId}
        act={act}
        error={error}
        working={working}
        say={say}
        help={<FindingsHelp stats={stats} staticCount={cards.static} fixable={fixIds.length} />}
        initialHelp={initialHelp}
      />
      {note && <div style={{ fontSize: 11, color: noteBad ? COLORS.bad : COLORS.ok, marginBottom: 6 }}>{note}</div>}
      {/* 复核是分钟级的后台活：抬头那行统计没了之后，这句就是"现在有几条在验"的落脚点（逐条的 loading 在卡片上）。 */}
      {stats.checking > 0 && <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 6 }}>核验中 {stats.checking} 条——卡片上带「核验中…」的那几张正在跑，每跑完一条就把结论写回它自己。</div>}
      {labels.length > 0 && (
        <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 6 }}>
          筛选中：{labels.join(' · ')}（{shown.length} 条）——再点一次那颗标签（或它那行的「全部」）回到不筛；四根轴各筛各的，可以叠加（怎么分见右边那颗 ⓘ）。
        </div>
      )}
      {/* 宿主的报错只要在，就原样显示（刷新成功后 `error` 会被清掉，不会积着）。 */}
      {error && (
        <div style={{ fontSize: 11, color: COLORS.bad, marginBottom: 6, padding: '4px 6px', border: `1px solid ${tint(COLORS.bad, 40)}`, borderRadius: 6 }}>
          宿主说：{error}
        </div>
      )}

      {shown.length === 0 && <div className="pt-empty">{emptyText}</div>}
      {shown.map((item) => (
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
            say(undo ? '已放回清单。' : '已移除 1 条：点上面那颗「已移除」能调出来恢复。');
            void act('pro-tester/dismiss', { ids: [item.finding.id], undo, sessionId });
          }}
          onResolve={({ status: nextStatus, note: nextNote }) => void resolveItem(item.finding.id, nextStatus, nextNote)}
          detailLine={openFinding === item.finding.id ? detail : null}
          onRunCase={() => void runCase(item.finding)}
          {...(caseRunning === item.finding.id ? { runningCase: true } : {})}
          {...(caseNotes[item.finding.id]
            ? { caseNote: caseNotes[item.finding.id]?.text, caseNoteBad: caseNotes[item.finding.id]?.bad }
            : {})}
        />
      ))}
    </>
  );
}
