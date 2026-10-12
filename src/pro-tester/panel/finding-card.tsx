import type { ReactNode } from 'react';
/**
 * 一条发现的卡片：**等级一眼可见，证据要能展开，复核状态与移除也在这一张上**。
 *
 * 这里是"发现"与"待检查"合并之后的样子：一条问题只有一张卡，卡片上同时回答
 * "它有多确定"（证据等级）、"它现在什么状态"（待检查 / 已修复 / 仍未修复 / 说不清 / 场景已变）、
 * 以及"要不要继续跟踪"（移除 / 恢复）。
 *
 * 改法与"能抓住它的测试"**跟着这条问题走**（展开可见）：它们说的是这条问题怎么收尾，
 * 离开问题单独排一页就会变成"把清单再说一遍"。「方案」页签只放从这批发现推出来的整体测试方案
 * （单测 / 端到端），不在这里重复逐条改法。
 *
 * 类别与严重度的中文名从 `domain/finding.ts` 取（面板不自己抄一份标签表），复核状态名同理
 * （`domain/checklist.ts`）。
 *
 * **正在核验的每一条要自己亮着**（`checking`）：复核是分钟级的后台活，人打开这一页最想知道的
 * 就是"现在在验哪几条、哪几条还没轮到"——去「过程」数几个大任务回答不了这个问题。
 */
import { kindLabel, severityLabel } from '../domain/finding.js';
import { checkStatusLabel } from '../domain/checklist.js';
import { COLORS, severityColor } from './theme.js';
import { chip, Output, Pulse } from './parts.js';
import { caseChip, FindingCaseBlock } from './finding-case.js';
import { EVIDENCE_LEVEL_NOTE, evidenceLevelLabel } from '../domain/evidence.js';
import type { CheckStatus } from '../domain/types.js';
import type { Run } from './types.js';

export function FindingCard({
  finding,
  evidence,
  open,
  onToggle,
  status,
  result,
  checking,
  checkFailed,
  checkError,
  checkTaskId,
  direction,
  dismissed,
  busy,
  onDismiss,
  detailLine,
  onRunCase,
  runningCase,
  caseNote,
  caseNoteBad,
}: {
  finding: Run['findings'][number];
  evidence: Run['evidence'];
  open: boolean;
  onToggle: () => void;
  /** 复核状态（待检查 / 已修复 / 仍未修复 / 说不清 / 场景已变）。 */
  status: CheckStatus | 'open';
  /** 复核说明（复核者留下的那一句）。 */
  result?: { note?: string };
  /** 这一条正在核验（复核任务在跑）：卡片上要看得见 loading。 */
  checking?: boolean;
  /** 最近一次复核没跑成（没拿到新结论；有更早结论时会保留显示）。 */
  checkFailed?: boolean;
  /** 那次没跑成的原因（任务 error）：直接摆在卡片上，不让用户去别处找。 */
  checkError?: string;
  /** 正在跑（或最近跑挂）的那次复核任务 id。 */
  checkTaskId?: string;
  /**
   * 这条是**哪个分析方向**的探针找出来的（`domain/run.ts` 的 `directionOf`）。
   *
   * 为什么要标出来：发现页的筛选按**方向**，而卡片上的「重复代码 / 测试缺口」是**类别**——
   * 两根轴。不同出现的话，人筛了「架构：分层与依赖 5」却看见一屏「重复代码」，就以为筛错了
   * （真反馈："筛选项和结果的 tag 不匹配"）。方向标签跟着卡片走，两边一眼对得上。
   */
  direction?: string;
  /** 已经从清单里移除（只影响清单，不影响发现与证据）。 */
  dismissed?: boolean;
  busy?: boolean;
  /** 从清单里移除（或恢复）：只动清单，不删发现与证据。 */
  onDismiss?: (undo: boolean) => void;
  /**
   * 展开时由宿主详情端点（`pro-tester/detail`）取回的一行（支撑证据条数 / 来源探针）。
   * 面板不推导它：拿不到的（宿主没回、还没回）就是 null。
   */
  detailLine?: ReactNode;
  /**
   * 「跑用例」：把这条发现里的用例代码落盘真跑（执行面在 `dispatch/run-case.ts`，IO 由宿主注入）。
   * 没给 `onRunCase`（静态渲染）就只展示用例，不画按钮。
   */
  onRunCase?: () => void;
  /** 这条的用例正在跑：按钮显示 loading，别让人连点。 */
  runningCase?: boolean;
  /** 上一次「跑用例」的回话（抓住现象 / 通过 各一句）。 */
  caseNote?: string;
  /** 那次回话是坏的（红字）。 */
  caseNoteBad?: boolean;
}) {
  const verified = finding.evidenceLevel === 'verified';
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  const statusText = dismissed ? '已移除' : checkStatusLabel(status);
  const statusTint =
    dismissed
      ? COLORS.muted
      : status === 'fixed'
        ? COLORS.ok
        : status === 'unfixed'
          ? COLORS.bad
          : status === 'unclear'
            ? COLORS.warn
            : status === 'obsolete'
              ? COLORS.accent
              : COLORS.muted;
  const small = { background: 'transparent', border: 0, color: COLORS.muted, cursor: busy ? 'default' : 'pointer', fontSize: 11, padding: 0 } as const;

  return (
    <div
      style={{
        border: `1px solid ${checking ? COLORS.accent + '88' : status === 'fixed' ? COLORS.ok + '55' : verified ? COLORS.ok + '33' : '#ffffff1a'}`,
        borderRadius: 8,
        padding: 10,
        marginBottom: 8,
        background: checking ? `${COLORS.accent}12` : '#ffffff08',
      }}
    >
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          style={{ background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: 0, flex: 1 }}
        >
          {open ? '▾ ' : '▸ '}
          {finding.title}
        </button>
        {checking && chip(<><Pulse />核验中…</>, COLORS.accent, '这条正在核验：复核任务正在执行（按当时的证据重新执行一遍，只回答还在不在）')}
        {checkFailed && chip('核验失败', COLORS.warn, '最近一次复核任务失败，或没有按约定格式返回：这次没有拿到新结论，展开看原因')}
        {chip(
          statusText,
          statusTint,
          status === 'obsolete'
            ? '复核结论：原场景已变——修复/重构之后原来的判据或位置已经不存在，按原样复核已无从谈起（展开看复核说明里的命令与原因）'
            : '复核状态：点上面的「校验完成情况」会按当时的证据重跑一遍',
        )}
        {/* **等级 chip 必须在**（真发现）：它被「用例」chip 挤掉之后，单条发现就看不出有多硬了。 */}
        {chip(evidenceLevelLabel(finding.evidenceLevel), verified ? COLORS.ok : COLORS.warn, EVIDENCE_LEVEL_NOTE[finding.evidenceLevel])}
        {caseChip(finding)}
        {onDismiss && (
          <button type="button" onClick={() => onDismiss(Boolean(dismissed))} disabled={busy} style={small} title="只从清单里移除/恢复，不删发现与证据">
            {dismissed ? '恢复' : '移除'}
          </button>
        )}
      </div>
      <div style={{ marginTop: 4 }}>
        {chip(severityLabel(finding.severity), severityColor(finding.severity))}
        {chip(kindLabel(finding.kind), COLORS.accent)}
        {direction && chip(direction, COLORS.muted, '这条是哪个分析方向的探针找出来的（与"类别"是两根轴：一个方向可以找出任何类别的问题）')}
        {chip(finding.area, COLORS.muted)}
        {finding.where && <code style={{ fontSize: 11, color: COLORS.muted }}>{finding.where}</code>}
      </div>
      {open && (
        <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6 }}>
          {finding.repro.length > 0 && (
            <>
              <div style={{ color: COLORS.muted }}>复现</div>
              <ol style={{ margin: '2px 0 6px', paddingLeft: 18 }}>
                {finding.repro.map((step, index) => (
                  <li key={index}>
                    <code style={{ fontSize: 11 }}>{step}</code>
                  </li>
                ))}
              </ol>
            </>
          )}
          {finding.expected && (
            <div>
              <span style={{ color: COLORS.muted }}>期望：</span>
              {finding.expected}
            </div>
          )}
          {finding.observed && (
            <div>
              <span style={{ color: COLORS.muted }}>实际：</span>
              {finding.observed}
            </div>
          )}
          <div style={{ marginTop: 4 }}>
            <span style={{ color: COLORS.muted }}>根因：</span>
            {finding.cause}
          </div>
          {result?.note && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>复核说明：</span>
              {result.note}
            </div>
          )}
          {own.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <div style={{ color: COLORS.muted }}>证据（{own.length} 条）</div>
              {own.map((entry) => (
                <Output key={entry.id} evidence={entry} />
              ))}
            </div>
          )}
          <FindingCaseBlock finding={finding} busy={busy} runningCase={runningCase} onRunCase={onRunCase} caseNote={caseNote} caseNoteBad={caseNoteBad} />
          {!verified && <div style={{ marginTop: 6, color: COLORS.warn, fontSize: 11 }}>这条还没有跑过的证据：先构造输入跑一遍，再把它拿出去当结论。</div>}
          {checking && (
            <div style={{ marginTop: 6, color: COLORS.accent, fontSize: 11 }}>
              正在核验这条（任务 {checkTaskId || '—'}）：复核任务在按当时的证据重跑一遍，只回答"还在不在"——
              它跑了什么命令去「过程」看，结论落定后会自动写进上面的状态。
            </div>
          )}
          {checkFailed && (
            <div style={{ marginTop: 6, color: COLORS.warn, fontSize: 11, lineHeight: 1.6 }}>
              最近一次核验失败（任务 {checkTaskId || '—'}）：复核子代理异常退出，或没有按约定格式返回，
              {result ? '上面的状态还是更早那次的结论——这一次没验成；' : '这条仍是待检查——一次都没验成；'}
              再点一次「校验完成情况」可以重试。
              {checkError && <div style={{ marginTop: 2, color: COLORS.muted }}>它报的是：{checkError}</div>}
            </div>
          )}
          {detailLine && <div style={{ marginTop: 6, color: COLORS.muted, fontSize: 11 }}>{detailLine}</div>}
          <div style={{ marginTop: 4 }}>
            <span style={{ color: COLORS.muted }}>改法：</span>
            {finding.fix ? finding.fix : <span style={{ color: COLORS.warn }}>还没写（要告诉模型怎么改）</span>}
          </div>
          <div>
            <span style={{ color: COLORS.muted }}>能抓住它的测试：</span>
            {finding.test ? finding.test : <span style={{ color: COLORS.warn }}>还没写——缺这一条，改完还会回来</span>}
          </div>
        </div>
      )}
    </div>
  );
}
