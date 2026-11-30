import { useState, type ReactNode } from 'react';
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
 * 就是"现在在验哪几条、哪几条还没轮到"——去「时间线」数几个大任务回答不了这个问题。
 */
import { kindLabel, severityLabel } from '../domain/finding.js';
import { CHECK_STATUS_META, checkStatusLabel } from '../domain/checklist.js';
import { COLORS, severityColor, tint } from './theme.js';
import { chip, Output, Pulse } from './parts.js';
import { caseChip, FindingCaseBlock } from './finding-case.js';
import { EVIDENCE_LEVEL_NOTE, evidenceLevelLabel } from '../domain/evidence.js';
import type { PanelResolveStatus } from '../domain/panel-endpoints.js';
import type { CheckStatus } from '../domain/types.js';
import type { Run } from './types.js';

export interface FindingDecision {
  status: PanelResolveStatus;
  note?: string;
}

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
  onResolve,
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
  /** 复核状态（待检查 / 已修复 / 仍未修复 / 说不清 / 场景已变 / 不修 / 需人工确认）。 */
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
  /** 人工裁决单条清单状态（确认要修 / 已解决 / 不修 / 重新打开）；只动清单结论，不删发现与证据。 */
  onResolve?: (decision: FindingDecision) => void;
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
  const [decisionNote, setDecisionNote] = useState('');
  const verified = finding.evidenceLevel === 'verified';
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  const statusMeta = CHECK_STATUS_META[status];
  const TONE_MAP = { muted: COLORS.muted, ok: COLORS.ok, bad: COLORS.bad, warn: COLORS.warn, accent: COLORS.accent } as const;
  const statusText = dismissed ? '已移除' : checkStatusLabel(status);
  const statusTint = dismissed ? COLORS.muted : TONE_MAP[statusMeta.tone];
  const small = { background: 'transparent', border: 0, color: COLORS.muted, cursor: busy ? 'default' : 'pointer', fontSize: 11, padding: 0 } as const;
  const needsManual = !dismissed && status === 'manual';
  const canReopen = !dismissed && Boolean(onResolve) && (status === 'wontfix' || status === 'unclear' || status === 'fixed');
  const decide = (next: PanelResolveStatus, prefix: string, fallback: string) => {
    if (!onResolve) return;
    const trimmed = decisionNote.trim();
    onResolve({ status: next, note: trimmed ? `${prefix}：${trimmed}` : fallback });
    setDecisionNote('');
  };

  return (
    <div
      className="pt-finding"
      style={{
        border: `1px solid ${checking ? tint(COLORS.accent, 53) : needsManual ? tint(COLORS.warn, 45) : status === 'fixed' ? tint(COLORS.ok, 33) : verified ? tint(COLORS.ok, 20) : COLORS.border}`,
        borderRadius: 8,
        padding: 10,
        marginBottom: 8,
        background: checking ? tint(COLORS.accent, 7) : COLORS.surface,
      }}
    >
      <div className="pt-finding-head">
        <button
          type="button"
          onClick={onToggle}
          className="pt-finding-title"
          aria-expanded={open}
          style={{ background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: 0, flex: 1 }}
        >
          {open ? '▾ ' : '▸ '}
          {finding.title}
        </button>
        {checking && chip(<><Pulse />核验中…</>, COLORS.accent, '这条正在核验：复核任务正在执行（按当时的证据重新执行一遍，只回答还在不在）')}
        {checkFailed && chip('核验失败', COLORS.warn, '最近一次复核任务失败，或没有按约定格式返回：这次没有拿到新结论，展开看原因')}
        {chip(statusText, statusTint, statusMeta.hint)}
        {/* **等级 chip 必须在**（真发现）：它被「用例」chip 挤掉之后，单条发现就看不出有多硬了。 */}
        {chip(evidenceLevelLabel(finding.evidenceLevel), verified ? COLORS.ok : COLORS.warn, EVIDENCE_LEVEL_NOTE[finding.evidenceLevel])}
        {caseChip(finding)}
        {onDismiss && (
          <button type="button" onClick={() => onDismiss(Boolean(dismissed))} disabled={busy} style={small} title="只从清单里移除/恢复，不删发现与证据">
            {dismissed ? '恢复' : '移除'}
          </button>
        )}
      </div>
      <div className="pt-finding-tags">
        {chip(severityLabel(finding.severity), severityColor(finding.severity))}
        {chip(kindLabel(finding.kind), COLORS.accent)}
        {direction && chip(direction, COLORS.muted, '这条是哪个分析方向的探针找出来的（与"类别"是两根轴：一个方向可以找出任何类别的问题）')}
        {chip(finding.area, COLORS.muted)}
        {finding.where && <code style={{ fontSize: 11, color: COLORS.muted }}>{finding.where}</code>}
      </div>
      {needsManual && (
        <div
          className="pt-finding-manual"
          style={{
            marginTop: 10,
            padding: '10px 12px',
            borderRadius: 8,
            border: `1px solid ${tint(COLORS.warn, 45)}`,
            background: tint(COLORS.warn, 6),
            fontSize: 12,
            lineHeight: 1.65,
          }}
        >
          <div style={{ color: COLORS.warn, fontWeight: 600, fontSize: 11 }}>待人工确认</div>
          <div style={{ marginTop: 3, color: COLORS.color }}>
            {result?.note || '这条由修复阶段标记为需人工拍板，请查看详情后选择下一步处理方式。'}
          </div>
          {onResolve && (
            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <input
                type="text"
                value={decisionNote}
                disabled={busy}
                onChange={(event) => setDecisionNote(event.target.value)}
                placeholder="补充说明（可选：写明如何修复或不修理由，会记入清单与报告）"
                aria-label="人工确认补充说明"
                className="pt-input"
                style={{ flex: '1 1 220px', padding: '5px 9px', fontSize: 11 }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('unfixed', '人工确认要修', '人工确认：需要修复')}
                style={{
                  background: COLORS.primary,
                  color: COLORS.onPrimary,
                  border: 0,
                  borderRadius: 6,
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: busy ? 'default' : 'pointer',
                }}
                title="退回待修复队列（仍未修复），附带说明并重新启用「开始修复」与「校验完成情况」"
              >
                确认要修
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('fixed', '人工确认已解决', '人工确认：已解决')}
                style={{
                  background: 'transparent',
                  color: COLORS.ok,
                  border: `1px solid ${tint(COLORS.ok, 45)}`,
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: 11,
                  cursor: busy ? 'default' : 'pointer',
                }}
                title="标记为已修复，随后可通过「移除已修复」移出清单"
              >
                已解决
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('wontfix', '人工确认不修', '人工确认：决定不修')}
                style={{
                  background: 'transparent',
                  color: COLORS.muted,
                  border: `1px solid ${COLORS.border}`,
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: 11,
                  cursor: busy ? 'default' : 'pointer',
                }}
                title="标记为不修（保留发现与证据，不再进入修复队列；展开卡片可随时重新打开）"
              >
                不修
              </button>
            </div>
          )}
        </div>
      )}
      {open && (
        <div className="pt-finding-detail" style={{ marginTop: 14, fontSize: 12, lineHeight: 1.8 }}>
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
          {result?.note && !needsManual && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>复核说明：</span>
              {result.note}
            </div>
          )}
          {canReopen && onResolve && (
            <div style={{ marginTop: 6 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onResolve({ status: 'open' })}
                style={{
                  background: 'transparent',
                  color: COLORS.muted,
                  border: `1px solid ${COLORS.border}`,
                  borderRadius: 6,
                  padding: '3px 9px',
                  fontSize: 11,
                  cursor: busy ? 'default' : 'pointer',
                }}
                title="清除当前归宿结论，放回「待检查」队列以重新修复或校验"
              >
                重新打开
              </button>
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
              它跑了什么命令去「时间线」看，结论落定后会自动写进上面的状态。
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
