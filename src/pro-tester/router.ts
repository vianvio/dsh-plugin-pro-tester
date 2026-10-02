/**
 * 面板与宿主半之间的那条通道上有什么。
 *
 * 与 `plugin-agent-mesh` 同一个约定：**端点清单只有这一份**（面板从这里调，宿主半在这里答），
 * 所以两边不可能对"有哪些端点"产生分歧。端点一律返回纯数据；面板不做任何推导。
 */
import { renderReport, renderStatus } from './report.js';
import { scanRepos } from './git.js';
import { expandTargets } from './targets.js';
import type { TargetSelection } from './model.js';
import { parallelism } from './fanout.js';
import { createRun, pushEvent, snapshot, type RunStore } from './store.js';
import { detailOf, type DetailOptions } from './detail.js';
import type { SubagentSeam } from './fanout.js';

export interface PanelReply {
  ok: boolean;
  value?: unknown;
  error?: { code: string; message: string; details: Record<string, unknown> };
}

export interface RouterDeps {
  store: RunStore;
  subagents: SubagentSeam | undefined;
  /** 面板的"新建 run"要能落盘，也要在日志里留一行。 */
  log: (message: string, data?: Record<string, unknown>) => void;
}

const done = (value: unknown): PanelReply => ({ ok: true, value });
const fail = (message: string): PanelReply => ({ ok: false, error: { code: 'pro-tester/error', message, details: {} } });

export async function handlePanelEndpoint(endpoint: string, payload: unknown, deps: RouterDeps): Promise<PanelReply> {
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  try {
    switch (endpoint) {
      case 'pro-tester/state':
        await deps.store.load(Boolean(body.reload));
        return done({ run: snapshot(deps.store.current()), parallelism: parallelism(deps.subagents) });
      case 'pro-tester/detail': {
        await deps.store.load();
        const run = deps.store.current();
        if (!run) return done(null);
        const id = typeof body.id === 'string' ? body.id : '';
        return done(detailOf(run, id, body as DetailOptions));
      }
      case 'pro-tester/report': {
        await deps.store.load();
        const run = deps.store.current();
        return done({ report: run ? renderReport(run) : '', status: run ? renderStatus(run) : renderStatus(null) });
      }
      case 'pro-tester/repos': {
        // 面板第二种入口要用它：把工作区里的仓库、未提交改动、分支、提交列出来让人勾。
        const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
        const scan = await scanRepos({ cwd });
        return done(scan);
      }
      case 'pro-tester/new': {
        // 两种入口，**判据是"有没有选目标"**：
        //   `git`       —— 选了提交记录里的东西（未提交改动 / 某次提交 / 某条分支）；
        //   `describe`  —— 一句话描述；描述为空就是"模型自行判断"，如实记进 scope.mode。
        const selections = Array.isArray(body.targets)
          ? (body.targets as unknown[]).filter((entry): entry is TargetSelection => {
              if (!entry || typeof entry !== 'object') return false;
              const record = entry as Record<string, unknown>;
              return typeof record.repo === 'string' && ['uncommitted', 'commit', 'branch'].includes(String(record.kind));
            })
          : [];
        const description = typeof body.description === 'string' ? body.description.trim() : '';
        const mode = selections.length ? 'git' : 'describe';
        const scope = {
          paths: Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === 'string') : [],
          ...(typeof body.repo === 'string' && body.repo ? { repo: body.repo } : {}),
          mode,
        } as { paths: string[]; repo?: string; mode: 'git' | 'describe'; claim?: string; targets?: unknown[] };
        const title =
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim()
            : description || (selections.length ? `提交记录：${selections.length} 项` : '未命名的一次测试');

        // 选了东西就**先展开**：哪些提交、哪些文件。展开不出范围时如实写进 target.error，
        // 而不是让一次没有范围的测试看起来正常。
        let targets: Awaited<ReturnType<typeof expandTargets>> = [];
        if (selections.length) {
          const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
          const scan = await scanRepos({ cwd });
          targets = await expandTargets(selections, scan);
        }
        if (description) scope.claim = description;
        // 总是给数组（哪怕是空的）：consumers 就不必各写一遍 `?? []`，形状也只有一种。
        scope.targets = targets;
        const run = createRun(title, scope as never);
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
        return done({ run: snapshot(run) });
      }
      case 'pro-tester/clear': {
        await deps.store.clear();
        deps.log('面板清空了 run');
        return done({ cleared: true });
      }
      default:
        return fail(`Unknown Good Tester endpoint: ${endpoint}`);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

export const PANEL_ENDPOINTS = ['pro-tester/state', 'pro-tester/detail', 'pro-tester/report', 'pro-tester/repos', 'pro-tester/new', 'pro-tester/clear'] as const;
