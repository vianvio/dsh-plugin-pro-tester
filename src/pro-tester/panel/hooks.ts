/**
 * 面板的数据取用：状态轮询、报告、仓库列表。
 *
 * 抽出来的理由：这些是**带时序的**（轮询间隔、卸载后不写状态、切页签才拉报告），而 JSX 里塞
 * 定时器与 live 标志是最容易出错的地方——它们值得被单独读、单独测。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { hasActiveTasks } from '../domain/run.js';
import { mergePanelState, stateRequestBody } from './merge-state.js';
import type { PanelEndpoint } from '../domain/panel-endpoints.js';
import type { Call, PanelState, RepoScan } from './types.js';
import type { GovernanceSnapshot } from '../domain/governance.js';

/** 有探针在跑时刷得更快：面板的价值就在于"现在在发生什么"。 */
const RUNNING_POLL_MS = 1500;
const IDLE_POLL_MS = 5000;

export interface RunState {
  state: PanelState | null;
  error: string;
  busy: boolean;
  refresh: () => Promise<void>;
  /** 动作的返回值（端点回什么就给什么）：面板要用它显示"这次到底成没成"。 */
  act: (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;
  setError: (message: string) => void;
}

export function useRunState(call: Call, sessionId: string | undefined, initial: PanelState | null): RunState {
  const [state, setState] = useState<PanelState | null>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  /**
   * 手里这份 run 的版本（宿主给的 `rev`）。**用 ref 不用 state**：轮询带的是"我知道的那个版本"，
   * 它一变就重建定时器没有意义（1.5 秒一次的重建比省下的还贵）。动作之后 `refresh()` 会立刻问一次，
   * 那时宿主回的版本自然不一样（run 刚被改过），所以不会因为带了旧版本而漏掉这次改动。
   */
  const rev = useRef<string | undefined>(initial?.rev);

  const refresh = useCallback(async () => {
    try {
      // **每次轮询都带当前会话 id**：状态是按会话隔离的，不带就会读到别的会话那份。
      // 再带上 `rev`（上次那份 run 的版本）：一样的话宿主只回几个轻量字段（"没变，别重发整份"），
      // 面板这边连重渲染都省了（见 `merge-state.ts`）。
      const next = (await call('pro-tester/state', stateRequestBody(sessionId, rev.current))) as PanelState;
      if (live.current) {
        rev.current = next.rev ?? rev.current;
        setState((prev) => mergePanelState(prev, next));
        setError('');
      }
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call, sessionId]);

  useEffect(() => {
    live.current = true;
    void refresh();
    const running = state?.run ? hasActiveTasks(state.run) : false;
    const timer = setInterval(() => void refresh(), running ? RUNNING_POLL_MS : IDLE_POLL_MS);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [refresh, state?.run?.tasks]);

  /**
   * 一个动作：调端点 → 立刻刷新（面板要马上反映这次动作的结果）。
   *
   * **返回值照原样给出**：端点有时会在数据里带上"这件事成没成"（比如新建之后那次自动开跑），
   * 面板要能把它显示出来，而不是只能靠页面上的其它痕迹猜。
   */
  const act = useCallback(
    async (endpoint: PanelEndpoint, payload?: unknown) => {
      setBusy(true);
      try {
        const value = await call(endpoint, payload);
        await refresh();
        return value;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [call, refresh],
  );

  return { state, error, busy, refresh, act, setError };
}

export interface ReposState {
  repos: RepoScan[] | null;
  error: string;
  loading: boolean;
  /**
   * 宿主对"为什么一个仓库都没有"的诊断（`scanRepos` 的 `note`：看的是哪个目录、为什么空、
   * 下一步怎么办）。**必须显示出来**——没有它，"看错目录"和"这里真的没有仓库"长得一模一样。
   */
  note: string;
  load: () => Promise<void>;
}

/**
 * 仓库列表：只在"按提交记录"这个模式被打开时才拉（用户不一定用它，不白跑 git）。
 *
 * `initial` 是已知的列表：静态渲染（测试、SSR）不会跑 effect，没有它就只能测到"还没读"。
 *
 * 请求里**同时带 `cwd` 与 `sessionId`**：cwd 是面板这边读到的会话工作区，sessionId 让宿主能自己
 * 再核一遍（`cwdForPanel`）。只带 cwd 时，一旦客户端读不到会话（DSH 0.2.0 删掉了列表快照上的
 * `current`），宿主就只能回落到进程目录——那正是"读不到 git"那次故障的形状。
 */
export function useRepos(call: Call, cwd: string | undefined, sessionId: string | undefined, enabled: boolean, initial: RepoScan[] | null, onError: (message: string) => void): ReposState {
  const [repos, setRepos] = useState<RepoScan[] | null>(initial);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const scan = (await call('pro-tester/repos', { cwd, sessionId })) as { repos: RepoScan[]; note?: string };
      setRepos(scan.repos ?? []);
      setNote(scan.note ?? '');
      setError('');
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError(message);
      onError(message);
    } finally {
      setLoading(false);
    }
  }, [call, cwd, sessionId, onError]);

  useEffect(() => {
    if (enabled && repos === null && !loading) void load();
  }, [enabled, repos, loading, load]);

  return { repos, error, loading, note, load };
}

/**
 * 治理状态的取用（按仓库）：面板打开治理这一页时拉一次，动作之后由动作自己带回新的一份。
 *
 * `cwd` 是判据的一部分（治理按仓库存）：与探测那一侧同源——面板带的是**当前会话的工作区**，
 * 不是宿主进程目录（见 `panel-rpc/panel-deps.ts` 的 `cwdForPanel`）。
 */
export function useGovernance(call: Call, cwd: string | undefined, sessionId: string | undefined, enabled = true) {
  const [state, setState] = useState<GovernanceSnapshot | null>(null);
  const [error, setError] = useState('');
  const live = useRef(true);

  const reload = useCallback(async () => {
    try {
      const next = (await call('pro-tester/governance', { cwd, sessionId })) as GovernanceSnapshot;
      if (live.current) {
        setState(next);
        setError('');
      }
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call, cwd, sessionId]);

  useEffect(() => {
    live.current = true;
    if (enabled) void reload();
    return () => {
      live.current = false;
    };
  }, [reload, enabled]);

  const act = useCallback(
    async (endpoint: PanelEndpoint, payload?: unknown) => {
      const result = await call(endpoint, payload);
      return result;
    },
    [call],
  );

  return { state, error, reload, act, setState };
}
