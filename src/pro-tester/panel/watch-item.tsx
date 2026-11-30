/**
 * **状态栏上的修复进度芯片**（`conversation.input.dock` 兜底展示）。
 *
 * 与状态条段共享**唯一一份**展示映射（`panel/watch-segment.ts` 的 `segmentOf`、`WatchSummary`、`WATCH_POLL_MS`），
 * 消除「修复完成 修复完成」重复文案与内部拦次暴露。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { COLORS, THEME_STYLE } from './theme.js';
import { segmentOf, WATCH_POLL_MS, type SegmentTone, type WatchSummary } from './watch-segment.js';
import type { Call } from './types.js';

const TONE_COLOR: Record<SegmentTone, string> = {
  idle: COLORS.muted,
  running: COLORS.warn,
  pass: COLORS.ok,
  warn: COLORS.warn,
  fail: COLORS.bad,
};

/**
 * `initial` 只给**测试与预取**用：SSR 不跑 effect，没它就只能渲染出"还没有状态"那一帧。
 */
export function FixWatchItem({
  call,
  initial,
  initialBroken,
  initialSeenFix,
  initialOpen,
}: {
  call: Call;
  initial?: WatchSummary | null;
  initialBroken?: string;
  initialSeenFix?: boolean;
  initialOpen?: boolean;
}) {
  const [summary, setSummary] = useState<WatchSummary | null>(initial ?? null);
  const [open, setOpen] = useState(Boolean(initialOpen));
  const [broken, setBroken] = useState(initialBroken ?? '');
  const [seenFix, setSeenFix] = useState(initialSeenFix ?? initial != null);

  const refresh = useCallback(async () => {
    try {
      const next = (await call('pro-tester/watch')) as WatchSummary | null;
      setSummary(next);
      if (next) setSeenFix(true);
      setBroken('');
    } catch (failure) {
      setBroken(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), WATCH_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const segment = segmentOf(summary, broken, seenFix);
  if (!segment) return null;

  if (broken && !summary && seenFix) {
    return (
      <div className="pt-theme" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: COLORS.bad }} title={broken}>
        <style>{THEME_STYLE}</style>
        <span style={{ width: 7, height: 7, borderRadius: 99, background: COLORS.bad, display: 'inline-block' }} />
        {segment.label}（宿主半没重启？）
      </div>
    );
  }

  const toneColor = TONE_COLOR[segment.tone];

  return (
    <div className="pt-theme" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', fontSize: 12 }}>
      <style>{THEME_STYLE}</style>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={summary?.note ?? undefined}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px 4px' }}
      >
        <span style={{ width: 7, height: 7, borderRadius: 99, background: toneColor, display: 'inline-block' }} />
        <span style={{ color: toneColor }}>{segment.label}</span>
        {segment.status ? <span style={{ opacity: 0.7 }}>{segment.status}</span> : null}
      </button>

      {open && summary ? (
        <div
          style={{
            position: 'absolute',
            bottom: '100%',
            left: 0,
            marginBottom: 6,
            width: 420,
            maxHeight: 320,
            overflow: 'auto',
            background: COLORS.elevated,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: 10,
            zIndex: 40,
            boxShadow: `0 8px 24px ${COLORS.shadow}`,
          }}
        >
          <div style={{ color: COLORS.muted, marginBottom: 6 }}>{summary.note}</div>
          {summary.pending > 0 ? (
            <>
              <div style={{ marginBottom: 4 }}>
                {summary.state === 'watching'
                  ? `还没归宿的 ${summary.pending} 条（要么修掉，要么写回"不修 / 需人工确认"）：`
                  : `修复监督已暂停，还有 ${summary.pending} 条未写回归宿：`}
              </div>
              {summary.items.map((item) => (
                <div key={item.id} style={{ padding: '2px 0', borderTop: `1px solid ${COLORS.border}` }}>
                  <span style={{ opacity: 0.6, fontFamily: 'ui-monospace, monospace' }}>{item.id}</span> {item.title}
                  {item.where ? <span style={{ opacity: 0.6 }}> · {item.where}</span> : null}
                </div>
              ))}
              <div style={{ marginTop: 8, color: COLORS.muted }}>
                {summary.state === 'watching'
                  ? '每条都会有结论（修掉，或写回"不修/需人工确认"）；你在会话里说句话、或按停止，就不再推了。'
                  : '如需继续推进，可在测试专家面板重新点击「开始修复」。'}
              </div>
            </>
          ) : summary.total > 0 ? (
            <div style={{ color: COLORS.muted }}>清单里 {summary.total} 条都已经有结论了。</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
