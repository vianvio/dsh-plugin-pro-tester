/**
 * **插件设置表单**（DSH 设置里的「测试专家」只放这个）。
 *
 * 为什么不是面板本体（用户口径，2026-10-14）：设置页是"配置的地方"，把功能页挂进去等于在设置里
 * 让人干活——找不到任何开关，也分不清"面板"与"设置"。现在这里只有开关与只读信息，
 * 干活的界面在**对话区的「测试专家」**（表单顶部直接说清这一点，省得人再找）。
 *
 * 交互上有三条讲究：
 *
 * 1. **点一下就存**（开关不该还要"保存"按钮），存的过程中禁用，存完用回执说清结果；
 * 2. **如实显示来源**：`文件` / `环境变量` / `默认`——环境变量优先，所以"在表单里关了却还开着"这种事
 *    必须一眼看得出（否则就是个没法排查的怪现象）；
 * 3. **失败要说人话**：RPC 挂了就把原因摆出来，不装作已保存。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { WORKSPACE_STYLE } from './workspace-style.js';
import { COLORS } from './theme.js';
import type { Call } from './types.js';

export interface FlagRow {
  key: string;
  env?: string;
  label: string;
  hint: string;
  value: boolean;
  source: 'env' | 'file' | 'default';
}
export interface Snapshot {
  flags: FlagRow[];
  paths: { home: string; configFile: string; runs: string };
  panelHint: { where: string; hostBuild: { marker: string; stale: boolean } | null };
}

const MONO = 'var(--ds-font-family-code, ui-monospace, monospace)';
const SOURCE_TEXT: Record<FlagRow['source'], string> = { env: '环境变量', file: '开关文件', default: '默认' };

/**
 * `initial` 是给**测试与预取**用的：给了它就直接渲染那一份（SSR 渲染不跑 effect，
 * 没有它就只能看到"正在读设置…"那一帧）。生产路径不传，照旧进来现读。
 */
export function SettingsForm({ call, initial }: { call: Call; initial?: Snapshot }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(initial ?? null);
  const [busyKey, setBusyKey] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [diagReport, setDiagReport] = useState('');
  const [loadingDiag, setLoadingDiag] = useState(false);

  const load = useCallback(async () => {
    try {
      setSnapshot((await call('pro-tester/settings')) as Snapshot);
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback(
    async (row: FlagRow) => {
      setBusyKey(row.key);
      setNote('');
      setError('');
      try {
        setSnapshot((await call('pro-tester/settings-save', { key: row.key, value: !row.value })) as Snapshot);
        setNote(`${row.label}：已${!row.value ? '打开' : '关闭'}`);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
      setBusyKey('');
    },
    [call],
  );

  const loadDiagnostics = useCallback(async () => {
    setLoadingDiag(true);
    setError('');
    try {
      const reply = (await call('pro-tester/diagnostics', {})) as { report?: string };
      setDiagReport(reply?.report ?? '（空诊断报告）');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setLoadingDiag(false);
  }, [call]);

  if (!snapshot) {
    return (
      <div style={{ padding: 16, color: COLORS.muted, fontSize: 13 }}>
        {error ? `读设置失败：${error}` : '正在读设置…'}
      </div>
    );
  }

  return (
    <div className="pt-app pt-settings" style={{ height: 'auto', borderRadius: 12, padding: 24 }}>
      <style>{WORKSPACE_STYLE}</style>
      <div className="pt-eyebrow">PREFERENCES</div>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>运行偏好</h1>
      <div style={{ color: COLORS.muted, marginBottom: 14 }}>{snapshot.panelHint.where}</div>

      {snapshot.flags.map((row) => (
        <div key={row.key} className="pt-setting" style={{ border: `1px solid ${COLORS.border}`, background: COLORS.surface, borderRadius: 10, padding: 18, marginBottom: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, cursor: busyKey ? 'progress' : 'pointer' }}>
            <input type="checkbox" role="switch" className="pt-switch" checked={row.value} disabled={Boolean(busyKey)} onChange={() => void toggle(row)} />
            <span style={{ fontWeight: 600 }}>{row.label}</span>
            <span style={{ marginLeft: 'auto', fontSize: 11, color: row.source === 'env' ? COLORS.warn : COLORS.muted }}>
              来源：{SOURCE_TEXT[row.source]}
              {row.source === 'env' ? '（优先于本表单）' : ''}
            </span>
          </label>
          <div style={{ color: COLORS.muted, marginTop: 6 }}>{row.hint}</div>
          {row.source === 'env' ? (
            <div style={{ color: COLORS.warn, marginTop: 6 }}>
              这个开关被环境变量压着：表单里改了也不生效，要先撤掉 `{row.env ?? `DSH_PRO_TESTER_${row.key.toUpperCase()}`}`（launchctl unsetenv … 后重启 DSH）。
            </div>
          ) : null}
        </div>
      ))}

      {note ? <div role="status" style={{ color: COLORS.ok, marginBottom: 8 }}>{note}</div> : null}
      {error ? <div role="alert" style={{ color: COLORS.bad, marginBottom: 8 }}>{error}</div> : null}

      <div style={{ borderTop: `1px solid ${COLORS.border}`, marginTop: 14, paddingTop: 12, color: COLORS.muted }}>
        <div>
          开关文件：<code style={{ fontFamily: MONO }}>{snapshot.paths.configFile}</code>（改完**不用重启**，下一次派发生效）
        </div>
        <div>
          状态目录：<code style={{ fontFamily: MONO }}>{snapshot.paths.home}</code>
        </div>
        <div>
          宿主半：<code style={{ fontFamily: MONO }}>{snapshot.panelHint.hostBuild?.marker ?? '未知'}</code>
          {snapshot.panelHint.hostBuild?.stale ? <span style={{ color: COLORS.warn }}>（产物比加载时新：重启 DSH 才生效）</span> : null}
        </div>
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className="pt-button pt-button-quiet" disabled={loadingDiag} onClick={() => void loadDiagnostics()}>
            {loadingDiag ? '读取诊断日志…' : '查看宿主诊断日志'}
          </button>
          {diagReport ? (
            <button type="button" className="pt-button pt-button-quiet" onClick={() => setDiagReport('')}>
              收起
            </button>
          ) : null}
        </div>
        {diagReport ? (
          <pre style={{ marginTop: 8, padding: 10, maxHeight: 260, overflow: 'auto', fontSize: 11, fontFamily: MONO, background: COLORS.surface, border: `1px solid ${COLORS.border}`, borderRadius: 8, whiteSpace: 'pre-wrap' }}>
            {diagReport}
          </pre>
        ) : null}
      </div>
    </div>
  );
}
