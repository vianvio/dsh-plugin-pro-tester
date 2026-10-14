/**
 * 状态条那一段**点开后的面板**：还剩哪几条没结论（用户真正要看的东西）。
 *
 * 容器（`dsh-plugin-status-bar`）会把 `menu` 组件挂在段下面，传 `{ item, bar, host, close, toggle }`。
 * 这里只做一件事：打开时现问一次宿主（`pro-tester/watch` 回的是结构化摘要，含 `items`），把清单列出来。
 * 打开时才问、而不是常驻轮询——面板是低频动作，没必要 5 秒问一次。
 */
import React, { useEffect, useState } from 'react';
import type { Call } from './types.js';
import type { WatchSummary } from './watch-segment.js';

export function FixWatchMenu({ call }: { call: Call }) {
  const [summary, setSummary] = useState<WatchSummary | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        setSummary((await call('pro-tester/watch')) as WatchSummary | null);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
  }, [call]);

  if (error) return <div style={{ padding: 8, fontSize: 12, color: '#e5534b' }}>读不到修复进度：{error}</div>;
  if (!summary) return <div style={{ padding: 8, fontSize: 12, opacity: 0.7 }}>正在读…</div>;

  return (
    <div style={{ padding: '8px 10px', fontSize: 12, minWidth: 320, maxWidth: 460 }}>
      <div style={{ opacity: 0.75, marginBottom: 6 }}>{summary.note ?? ''}</div>
      {summary.state === 'watching' && summary.items.length > 0 ? (
        <>
          <div style={{ marginBottom: 4 }}>
            还没结论的 {summary.pending} 条（要么修掉，要么用 tester_resolve 写回"不修 / 需人工确认"）：
          </div>
          {summary.items.map((item) => (
            <div key={item.id} style={{ padding: '3px 0', borderTop: '1px solid #ffffff14' }}>
              <span style={{ opacity: 0.6, fontFamily: 'ui-monospace, monospace' }}>{item.id}</span> {item.title}
              {item.where ? <span style={{ opacity: 0.6 }}> · {item.where}</span> : null}
            </div>
          ))}
          <div style={{ marginTop: 8, opacity: 0.6 }}>每条都会有结论；做完清单就结束。你在会话里说句话、或按停止，就不再推了。</div>
        </>
      ) : (
        <div style={{ opacity: 0.75 }}>清单里 {summary.total} 条都已经有结论了。</div>
      )}
    </div>
  );
}
