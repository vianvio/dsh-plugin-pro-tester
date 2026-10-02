/**
 * 面板端点各自的实现。
 *
 * 每个端点只做一件事，返回**纯数据**：面板不做推导，宿主也不画界面。这样"面板说 A、报告说 B"
 * 没有发生的空间——两边读的是同一份 run。
 */
import { createRun, dismissChecks, pushEvent } from '../persistence/mutations.js';
import { snapshot, type RunStore } from '../persistence/run-store.js';
import { dispatch } from '../dispatch/pool.js';
import { checklistOf, fixRequestText, openChecks } from '../domain/checklist.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { renderReport } from '../reporting/markdown.js';
import { renderStatus } from '../reporting/status.js';
import { detailOf } from '../reporting/detail.js';
import { parallelism } from '../dispatch/provider.js';
import { scanRepos } from '../git/scan.js';
import { expandTargets } from '../git/targets.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { RunMode, RunScope, TargetSelection } from '../domain/types.js';

export interface HandlerDeps {
  store: RunStore;
  subagents: SubagentSeam | undefined;
  /** 面板的"新建 run"要落盘，也要在日志里留一行。 */
  log: (message: string, data?: Record<string, unknown>) => void;
  /**
   * 「开始修复」的投递口（宿主装配时注入；没有 agents 服务时为 undefined，面板会如实报错）。
   */
  notifyMainSession?: (sessionId: string | undefined, text: string) => { ok: boolean; reason?: string };
}

export type PanelBody = Record<string, unknown>;

/** 面板的"按提交记录"入口：把选中的东西展开成具体提交与文件。 */
async function expandSelections(body: PanelBody, cwd: string): Promise<Awaited<ReturnType<typeof expandTargets>>> {
  const selections = Array.isArray(body.targets)
    ? (body.targets as unknown[]).filter((entry): entry is TargetSelection => {
        if (!entry || typeof entry !== 'object') return false;
        const record = entry as Record<string, unknown>;
        return typeof record.repo === 'string' && ['uncommitted', 'commit', 'branch'].includes(String(record.kind));
      })
    : [];
  if (!selections.length) return [];
  const scan = await scanRepos({ cwd });
  return expandTargets(selections, scan);
}

/**
 * 六个端点。**判据都是"有没有选目标"**：
 *
 * * 选了提交记录（未提交改动 / 某次提交 / 某条分支）→ `git` 模式，范围先展开；
 * * 否则按描述；描述为空 = "模型自行判断"，如实记进 `scope.mode`。
 */
export const panelHandlers = {
  'pro-tester/state': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load(Boolean(body.reload));
    return { run: snapshot(deps.store.current()), parallelism: parallelism(deps.subagents) };
  },

  'pro-tester/detail': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    if (!run) return null;
    return detailOf(run, typeof body.id === 'string' ? body.id : '');
  },

  'pro-tester/report': async (_body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    return { report: run ? renderReport(run) : '', status: run ? renderStatus(run) : renderStatus(null) };
  },

  'pro-tester/repos': async (body: PanelBody) => {
    // 面板第二种入口要用它：把工作区里的仓库、未提交改动、分支、提交列出来让人勾。
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
    return scanRepos({ cwd });
  },

  'pro-tester/new': async (body: PanelBody, deps: HandlerDeps) => {
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
    const targets = await expandSelections(body, cwd);
    const mode: RunMode = targets.length ? 'git' : 'describe';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    // 面板新建时的方向多选（默认全选）；不传就是不收窄 = 全部方向。
    const strategies = Array.isArray(body.strategies) ? body.strategies.filter((id): id is string => typeof id === 'string' && (STRATEGY_IDS as readonly string[]).includes(id)) : [];
    const scope: RunScope = {
      paths: Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === 'string') : [],
      ...(typeof body.repo === 'string' && body.repo ? { repo: body.repo } : {}),
      ...(description ? { claim: description } : {}),
      mode,
      // 总是给数组（哪怕是空的）：consumers 就不必各写一遍 `?? []`，形状也只有一种。
      targets,
      ...(strategies.length ? { strategies } : {}),
    };
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : description || (targets.length ? `提交记录：${targets.length} 项` : '未命名的一次测试');
    const run = createRun(title, scope);
    pushEvent(
      run,
      'scout',
      mode === 'git'
        ? `从提交记录开始一次测试：${targets.map((target) => target.label || target.name).join('；')}`
        : description
          ? `开始一次测试：${description}`
          : '开始一次测试：没有给范围，由模型自行判断',
      { mode, ...(targets.length ? { targets: targets.map((target) => ({ repo: target.name, kind: target.kind, ref: target.ref, files: target.files.length })) } : {}) },
    );
    deps.store.set(run);
    await deps.store.persist();
    deps.log('新建 run', { runId: run.id, title, mode, targets: targets.length });
    return { run: snapshot(run) };
  },

  /**
   * 面板点「派探针」：按选中的方向分派（默认全选；也可以只补派没跑的方向）。
   *
   * 与 `tester_dispatch` 走同一条 `dispatch()`——面板只是另一个入口，行为与工具一致。
   * 没有子代理服务时**如实报错**，而不是让按钮看起来点成功了。
   */
  'pro-tester/dispatch': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    if (!run) throw new Error('还没有 run：先在面板里新建一次测试（或让模型用 tester_run 开一个）。');
    const requested = Array.isArray(body.strategies) ? body.strategies.filter((id): id is string => typeof id === 'string') : [];
    const result = await dispatch(
      { run, subagents: deps.subagents, parent: undefined, signal: new AbortController().signal, persist: () => deps.store.persist(), log: deps.log },
      requested.length ? { strategies: requested } : {},
    );
    if (result.unavailable) throw new Error(result.unavailable);
    deps.log('面板派探针', { runId: run.id, strategies: requested.length ? requested : '(全部)' });
    return { dispatched: true, provider: result.provider, concurrency: result.concurrency, started: result.started };
  },

  /** 从待检查清单里删除（`undo` 则恢复）：只动清单，不删发现与证据。 */
  'pro-tester/dismiss': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    if (!run) throw new Error('还没有 run。');
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
    if (!ids.length) throw new Error('没有要操作的待检查项。');
    const undo = body.undo === true;
    dismissChecks(run, ids, !undo);
    await deps.store.persist();
    deps.log(undo ? '面板恢复了待检查项' : '面板删除了待检查项', { count: ids.length });
    return { dismissed: run.checklist?.dismissed?.length ?? 0 };
  },

  /**
   * 面板点「校验完成情况」：对选中的（默认全部待检查的）条目派**复核任务**。
   *
   * 复核任务只回答"这条还在不在"，不产生新发现——契约在 `dispatch/check.ts`。
   */
  'pro-tester/verify': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    if (!run) throw new Error('还没有 run。');
    const requested = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
    const ids = requested.length ? requested : openChecks(run).map((item) => item.finding.id);
    if (!ids.length) throw new Error('没有待检查项可复核（清单为空，或全部都复核过了）。');
    const result = await dispatch(
      { run, subagents: deps.subagents, parent: undefined, signal: new AbortController().signal, persist: () => deps.store.persist(), log: deps.log },
      { checks: ids },
    );
    if (result.unavailable) throw new Error(result.unavailable);
    deps.log('面板发起复核', { runId: run.id, items: ids.length });
    return { dispatched: true, provider: result.provider, concurrency: result.concurrency, started: result.started, ...(result.unknownChecks ? { unknownChecks: result.unknownChecks } : {}) };
  },

  /**
   * 面板点「开始修复」：把待检查（含仍未修复）的条目作为一条用户消息投进主对话。
   *
   * 投不出去（没有 agents 服务 / 会话不在内存里）就**如实报错**——面板会显示原因。
   */
  'pro-tester/fix': async (body: PanelBody, deps: HandlerDeps) => {
    await deps.store.load();
    const run = deps.store.current();
    if (!run) throw new Error('还没有 run。');
    const items = checklistOf(run).filter((item) => item.status === 'open' || item.status === 'unfixed');
    if (!items.length) throw new Error('没有待修复的条目：清单为空，或全部都复核成"已修复"了。');
    if (!deps.notifyMainSession) throw new Error('这台宿主没接上主对话通道（agents 服务），无法把清单投进去。');
    const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : undefined;
    const injected = deps.notifyMainSession(sessionId, fixRequestText(run));
    if (!injected.ok) throw new Error(injected.reason ?? '投递失败。');
    deps.log('把待检查清单投进主对话', { runId: run.id, items: items.length });
    return { injected: true, items: items.length };
  },

  'pro-tester/clear': async (_body: PanelBody, deps: HandlerDeps) => {
    await deps.store.clear();
    deps.log('面板清空了 run');
    return { cleared: true };
  },
} as const;

export type PanelEndpoint = keyof typeof panelHandlers;

/** 端点清单（从上面的表推出来，**不可能两处不一致**）。 */
export const PANEL_ENDPOINTS = Object.freeze(Object.keys(panelHandlers) as PanelEndpoint[]);
