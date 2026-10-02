/**
 * 面板的数据取用：状态轮询、报告、仓库列表。
 *
 * 抽出来的理由：这些是**带时序的**（轮询间隔、卸载后不写状态、切页签才拉报告），而 JSX 里塞
 * 定时器与 live 标志是最容易出错的地方——它们值得被单独读、单独测。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Call, PanelState, RepoScan } from './types.js';

/** 有探针在跑时刷得更快：面板的价值就在于"现在在发生什么"。 */
const RUNNING_POLL_MS = 1500;
const IDLE_POLL_MS = 5000;

export interface RunState {
  state: PanelState | null;
  error: string;
  busy: boolean;
  refresh: () => Promise<void>;
  act: (endpoint: string, payload?: unknown) => Promise<void>;
  setError: (message: string) => void;
}

export function useRunState(call: Call, initial: PanelState | null): RunState {
  const [state, setState] = useState<PanelState | null>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = (await call('pro-tester/state')) as PanelState;
      if (live.current) {
        setState(next);
        setError('');
      }
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    live.current = true;
    void refresh();
    const running = state?.run?.tasks.some((task) => task.state === 'running' || task.state === 'queued');
    const timer = setInterval(() => void refresh(), running ? RUNNING_POLL_MS : IDLE_POLL_MS);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [refresh, state?.run?.tasks]);

  /** 一个动作：调端点 → 立刻刷新（面板要马上反映这次动作的结果）。 */
  const act = useCallback(
    async (endpoint: string, payload?: unknown) => {
      setBusy(true);
      try {
        await call(endpoint, payload);
        await refresh();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setBusy(false);
      }
    },
    [call, refresh],
  );

  return { state, error, busy, refresh, act, setError };
}

/** 报告：切到"报告"页签或 run 更新时重新生成（报告是渲染出来的，不是存下来的静态文本）。 */
export function useReport(call: Call, active: boolean, updatedAt: number | undefined, onError: (message: string) => void, initial = '') {
  const [report, setReport] = useState(initial);
  const load = useCallback(async () => {
    try {
      const value = (await call('pro-tester/report')) as { report: string };
      setReport(value.report);
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call, onError]);

  useEffect(() => {
    if (active) void load();
  }, [active, load, updatedAt]);

  return { report, reload: load };
}

export interface ReposState {
  repos: RepoScan[] | null;
  error: string;
  loading: boolean;
  load: () => Promise<void>;
}

/**
 * 仓库列表：只在"按提交记录"这个模式被打开时才拉（用户不一定用它，不白跑 git）。
 *
 * `initial` 是已知的列表：静态渲染（测试、SSR）不会跑 effect，没有它就只能测到"还没读"。
 */
export function useRepos(call: Call, cwd: string | undefined, enabled: boolean, initial: RepoScan[] | null, onError: (message: string) => void): ReposState {
  const [repos, setRepos] = useState<RepoScan[] | null>(initial);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const scan = (await call('pro-tester/repos', { cwd })) as { repos: RepoScan[] };
      setRepos(scan.repos ?? []);
      setError('');
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError(message);
      onError(message);
    } finally {
      setLoading(false);
    }
  }, [call, cwd, onError]);

  useEffect(() => {
    if (enabled && repos === null && !loading) void load();
  }, [enabled, repos, loading, load]);

  return { repos, error, loading, load };
}
