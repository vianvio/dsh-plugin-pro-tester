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
import type { Call } from './types.js';

export interface FlagRow {
  key: string;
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

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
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

  if (!snapshot) {
    return (
      <div style={{ padding: 16, color: '#9aa0a6', fontSize: 13 }}>
        {error ? `读设置失败：${error}` : '正在读设置…'}
      </div>
    );
  }

  return (
    <div style={{ padding: '4px 2px', fontSize: 13, lineHeight: 1.6 }}>
      <div style={{ color: '#9aa0a6', marginBottom: 14 }}>{snapshot.panelHint.where}</div>

      {snapshot.flags.map((row) => (
        <div key={row.key} style={{ border: '1px solid #ffffff1a', borderRadius: 8, padding: '10px 12px', marginBottom: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: busyKey ? 'progress' : 'pointer' }}>
            <input type="checkbox" checked={row.value} disabled={busyKey === row.key} onChange={() => void toggle(row)} />
            <span style={{ fontWeight: 600 }}>{row.label}</span>
            <span style={{ marginLeft: 'auto', fontSize: 11, color: row.source === 'env' ? '#e8a33d' : '#9aa0a6' }}>
              来源：{SOURCE_TEXT[row.source]}
              {row.source === 'env' ? '（优先于本表单）' : ''}
            </span>
          </label>
          <div style={{ color: '#9aa0a6', marginTop: 6 }}>{row.hint}</div>
          {row.source === 'env' ? (
            <div style={{ color: '#e8a33d', marginTop: 6 }}>
              这个开关被环境变量压着：表单里改了也不生效，要先撤掉 `{envOf(row.key)}`（launchctl unsetenv … 后重启 DSH）。
            </div>
          ) : null}
        </div>
      ))}

      {note ? <div style={{ color: '#4caf7d', marginBottom: 8 }}>{note}</div> : null}
      {error ? <div style={{ color: '#e5534b', marginBottom: 8 }}>{error}</div> : null}

      <div style={{ borderTop: '1px solid #ffffff1a', marginTop: 14, paddingTop: 12, color: '#9aa0a6' }}>
        <div>
          开关文件：<code style={{ fontFamily: MONO }}>{snapshot.paths.configFile}</code>（改完**不用重启**，下一次派发生效）
        </div>
        <div>
          状态目录：<code style={{ fontFamily: MONO }}>{snapshot.paths.home}</code>
        </div>
        <div>
          宿主半：<code style={{ fontFamily: MONO }}>{snapshot.panelHint.hostBuild?.marker ?? '未知'}</code>
          {snapshot.panelHint.hostBuild?.stale ? <span style={{ color: '#e8a33d' }}>（产物比加载时新：重启 DSH 才生效）</span> : null}
        </div>
      </div>
    </div>
  );
}

/** 键 → 环境变量名（表单里要写清"撤哪个"）。 */
function envOf(key: string): string {
  const map: Record<string, string> = {
    reuseChildren: 'DSH_PRO_TESTER_REUSE_CHILDREN',
    keepTemp: 'DSH_PRO_TESTER_KEEP_TEMP',
    keepProbeSessions: 'DSH_PRO_TESTER_KEEP_PROBE_SESSIONS',
  };
  return map[key] ?? `DSH_PRO_TESTER_${key.toUpperCase()}`;
}
