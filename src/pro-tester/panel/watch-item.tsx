/**
 * **状态栏上的修复监督芯片**（`conversation.input.dock`，与「Codex 未选择」同一条）。
 *
 * 用户口径（2026-10-14）：把监督状态**结构化**，交互放到状态栏那个插件里。
 *
 * 三条设计：
 *
 * 1. **不占地方**：没有监督时**什么都不渲染**（`null`）——状态栏是常驻的，别在用户不看它的时候占位；
 * 2. **一眼看懂**：`● 修复监督 剩 2/9 · 拦 3`——颜色即状态（盯着=橙、收尾=绿、停掉=灰）；
 * 3. **点开有细节与动作**：展开后逐条列出"还没归宿的是哪几条"（id + 标题 + 位置），并给一颗
 *    「停止监督」——用户随时能把它关掉，不必回会话里发一句话（那也是一种关法，但不该是唯一一种）。
 *
 * 状态从 `pro-tester/watch` 来（结构化摘要，几百字节），5 秒问一次；动作之后立刻用回执刷新，
 * 不用等下一次轮询。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { STOP_REASON_LABEL, type FixLoopStopReason } from '../domain/fix-loop.js';
import type { Call } from './types.js';

/** 与宿主 `domain/fix-loop.ts` 的 `FixWatchSummary` 同形（结构化的，不解析人话）。 */
interface WatchSummary {
  state: 'watching' | 'finished' | 'stopped';
  since: number;
  nudges: number;
  limit: number;
  pending: number;
  total: number;
  items: { id: string; title: string; where?: string }[];
  stopReason?: FixLoopStopReason;
  note?: string;
}

const POLL_MS = 5000;
const COLOR: Record<WatchSummary['state'], string> = { watching: '#e8a33d', finished: '#4caf7d', stopped: '#9aa0a6' };
const STATE_TEXT: Record<WatchSummary['state'], string> = { watching: '修复监督', finished: '修复监督已收尾', stopped: '修复监督已停止' };

/**
 * `initial` 只给**测试与预取**用：SSR 不跑 effect，没它就只能渲染出"还没有状态"那一帧（与设置表单同一种做法）。
 */
export function FixWatchItem({ call, initial }: { call: Call; initial?: WatchSummary | null }) {
  const [summary, setSummary] = useState<WatchSummary | null>(initial ?? null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setSummary((await call('pro-tester/watch')) as WatchSummary | null);
      setError('');
    } catch {
      // 状态栏的东西不该因为一次 RPC 失败就报错刷屏：保持上一次的样子，静默重试。
    }
  }, [call]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      setSummary((await call('pro-tester/watch-stop')) as WatchSummary | null);
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  }, [call]);

  // 没有监督：不占状态栏。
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
                已经拦了 {summary.nudges}/{summary.limit} 次（每次拦 = 一轮模型调用）；你在会话里再发消息、或按停止，也会关掉它。
              </div>
            </>
          ) : null}
          {error ? <div style={{ color: '#e5534b', marginTop: 6 }}>{error}</div> : null}
          {summary.state === 'watching' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void stop()}
              style={{ marginTop: 8, background: 'none', border: '1px solid #ffffff33', borderRadius: 6, color: '#e5534b', padding: '3px 8px', cursor: 'pointer' }}
            >
              {busy ? '正在停…' : '停止监督'}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
