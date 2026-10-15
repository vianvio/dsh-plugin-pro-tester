/**
 * **状态栏上的修复进度芯片**（`conversation.input.dock`，与「Codex 未选择」同一条）。
 *
 * 用户口径（2026-10-14）：状态要**结构化**、放到状态栏；而且"**用户只需要知道开始修复了**，
 * 不需要理解在不在监督"——所以这里说的是"修复中 / 修复完成 / 修复已停"，**没有任何"停止监督"按钮**
 * （想让它停：在会话里说句话，或按停止——那两条本来就是解除路径）。
 *
 * 三条设计：
 *
 * 1. **不占地方**：没有修复时**什么都不渲染**（`null`）——状态栏常驻，不在用户不看它的时候占位；
 *    **但"读不到"不等于"没有修复"**：读失败要如实显示（否则"宿主半没重启"会伪装成"一切正常"，
 *    而这正是最难查的一种状态）；
 * 2. **一眼看懂**：`● 修复中 剩 2/9`——颜色即状态（进行中=橙、完成=绿、停了=灰）；
 * 3. **点开是"还剩什么活"**：逐条列出还没归宿的条目（id + 标题 + 位置）——这是用户真正要看的东西。
 *
 * 状态从 `pro-tester/watch` 来（结构化摘要，几百字节），5 秒问一次。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { STOP_REASON_LABEL, type FixLoopStopReason } from '../domain/fix-loop.js';
import type { Call } from './types.js';

/** 与宿主 `domain/fix-loop.ts` 的 `FixWatchSummary` 同形（结构化的，不解析人话）。 */
interface WatchSummary {
  state: 'watching' | 'finished' | 'stopped';
  since: number;
  nudges: number;
  pending: number;
  total: number;
  items: { id: string; title: string; where?: string }[];
  stopReason?: FixLoopStopReason;
  note?: string;
}

const POLL_MS = 5000;
const COLOR: Record<WatchSummary['state'], string> = { watching: '#e8a33d', finished: '#4caf7d', stopped: '#9aa0a6' };
// 口径统一成"修复"：用户只需要知道修复开始了 / 结束了，不需要理解背后有个监督在盯。
const STATE_TEXT: Record<WatchSummary['state'], string> = { watching: '修复中', finished: '修复完成', stopped: '修复已停' };

/**
 * `initial` 只给**测试与预取**用：SSR 不跑 effect，没它就只能渲染出"还没有状态"那一帧（与设置表单同一种做法）。
 */
export function FixWatchItem({ call, initial, initialBroken, initialSeenFix }: { call: Call; initial?: WatchSummary | null; initialBroken?: string; initialSeenFix?: boolean }) {
  const [summary, setSummary] = useState<WatchSummary | null>(initial ?? null);
  const [open, setOpen] = useState(false);
  /** 读不到状态时的原因（**不许静默**：见文件头"读不到要说出来"）。`initial*` 三个只给测试用。 */
  const [broken, setBroken] = useState(initialBroken ?? '');
  /** 见过修复才把"读不到"当故障：还没开始修复时，读不到不是问题（否则会挂一段红字在那儿）。 */
  const [seenFix, setSeenFix] = useState(initialSeenFix ?? initial != null);

  const refresh = useCallback(async () => {
    try {
      const next = (await call('pro-tester/watch')) as WatchSummary | null;
      setSummary(next);
      if (next) setSeenFix(true);
      setBroken('');
    } catch (failure) {
      // **不许静默**（真教训：宿主半没重启时端点不认，芯片什么都不显示——用户以为"没生效"，
      // 而界面看起来一切正常，这是最难查的一种状态）。这里把原因摆出来，并且说清最可能的原因。
      setBroken(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // 读不到状态**且见过修复**：说出来（最常见的原因是宿主半没重启，端点还不认）；
  // 没见过修复（还没点过「开始修复」）就什么都不显示——那不是故障。
  if (broken && !summary && seenFix) {
    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#e5534b' }} title={broken}>
        <span style={{ width: 7, height: 7, borderRadius: 99, background: '#e5534b', display: 'inline-block' }} />
        修复进度读不到（宿主半没重启？）
      </div>
    );
  }

  // 没有修复：不占状态栏。
  if (!summary) return null;

  // 停下来时显示**人话**（`user-message` 这种代码不该出现在状态栏上；标签表只有一份，在 domain 里）。
  const head =
    summary.state === 'watching'
      ? `剩 ${summary.pending}/${summary.total} · 拦 ${summary.nudges}`
      : STOP_REASON_LABEL[summary.stopReason as FixLoopStopReason] ?? summary.note ?? '';

  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', fontSize: 12 }}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={summary.note ?? undefined}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px 4px' }}
      >
        <span style={{ width: 7, height: 7, borderRadius: 99, background: COLOR[summary.state], display: 'inline-block' }} />
        <span style={{ color: COLOR[summary.state] }}>{STATE_TEXT[summary.state]}</span>
        <span style={{ opacity: 0.7 }}>{head}</span>
      </button>

      {open ? (
        <div
          style={{
            position: 'absolute',
            bottom: '100%',
            left: 0,
            marginBottom: 6,
            width: 420,
            maxHeight: 320,
            overflow: 'auto',
            background: '#1b1d21',
            border: '1px solid #ffffff26',
            borderRadius: 8,
            padding: 10,
            zIndex: 40,
            boxShadow: '0 8px 24px #00000066',
          }}
        >
          <div style={{ color: '#9aa0a6', marginBottom: 6 }}>{summary.note}</div>
          {summary.state === 'watching' && summary.items.length > 0 ? (
            <>
              <div style={{ marginBottom: 4 }}>还没归宿的 {summary.pending} 条（要么修掉，要么写回"不修 / 需人工确认"）：</div>
              {summary.items.map((item) => (
                <div key={item.id} style={{ padding: '2px 0', borderTop: '1px solid #ffffff14' }}>
                  <span style={{ opacity: 0.6, fontFamily: 'ui-monospace, monospace' }}>{item.id}</span> {item.title}
                  {item.where ? <span style={{ opacity: 0.6 }}> · {item.where}</span> : null}
                </div>
              ))}
              <div style={{ marginTop: 8, color: '#9aa0a6' }}>
                已推 {summary.nudges} 次下一条。每条都会有结论（修掉，或写回"不修/需人工确认"）；你在会话里说句话、或按停止，就不再推了。
              </div>
            </>
          ) : null}
          {/* 没有"停止"按钮（用户口径：他只需要知道修复开始了）。想让它停：在会话里说句话，或按停止。 */}
        </div>
      ) : null}
    </div>
  );
}
