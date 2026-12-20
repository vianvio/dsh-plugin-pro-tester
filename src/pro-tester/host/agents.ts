/** 活代理的查找与工作区解析由宿主适配层统一负责。 */
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { diag } from './diagnostics.js';
import { readService } from './services.js';

export interface AgentSeam {
  inject(message: unknown): void;
  session?: {
    id?: unknown;
    header?: { cwd?: unknown; origin?: unknown };
  };
}

export interface WorkingDirectorySeam {
  get?(session: unknown): string;
  defaultDirectory?: string;
}

interface DirectoryProjection {
  getProjections?(session: unknown, keys: string[]): { values: { workingDirectory?: unknown }; error?: unknown };
}

type SessionOwner = Pick<AgentSeam, 'session'>;
const pathOf = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;

/**
 * 0.3 的会话头只记最初的项目，工作树切换由 workingDirectory 投影记录。
 * 无初始目录时，get 也可能返回部署默认值。仅在有迁移依据时才采用该值。
 */
export function sessionCwdOf(
  agent: SessionOwner | undefined,
  workingDirectory?: WorkingDirectorySeam,
  options: { sessionId?: string; projections?: DirectoryProjection } = {},
): string | undefined {
  const session = agent?.session;
  const header = pathOf(session?.header?.cwd);
  if (!session || !workingDirectory) return header;
  const started = Date.now();
  try {
    const active = pathOf(workingDirectory.get?.(session));
    if (!active) return header;
    if (header) return active;
    const fallback = pathOf(workingDirectory.defaultDirectory);
    if (fallback && fallback !== active) return active;
    // 同一路径也可能是已提交的选择。只读取该投影，避免扫描历史事件。
    const snapshot = options.projections?.getProjections?.(session, ['workingDirectory']);
    if (snapshot?.error) throw snapshot.error;
    if (pathOf(snapshot?.values.workingDirectory) === active) return active;
  } catch (error) {
    diag.warn('session', '工作区读取失败，使用后备目录', {
      stage: 'workingDirectory.get', sessionId: options.sessionId ?? session.id,
      fallbackSource: header ? 'header.cwd' : 'unresolved', ms: Date.now() - started,
      name: error instanceof Error ? error.name : 'Error', error: error instanceof Error ? error.message : String(error),
    });
  }
  return header;
}

/** 工具直接传调用者，面板则按绑定的会话 id 找回同一对象。每次调用现取服务。 */
export function workingDirectoryFor(ctx: Context, agent?: SessionOwner, sessionId?: string): string | undefined {
  return sessionCwdOf(agent, readService<WorkingDirectorySeam>(ctx, 'workingDirectory'), {
    sessionId, projections: readService<DirectoryProjection>(ctx, 'sessionProjections'),
  });
}

export interface AgentsSeam {
  get(id: unknown): AgentSeam | undefined;
  roots?(): AgentSeam[];
  list?(): AgentSeam[];
}

export function agentsOf(ctx: Context): AgentsSeam | undefined {
  const agents = readService<AgentsSeam>(ctx, 'agents');
  return agents?.get ? agents : undefined;
}

/** 未提供 id 的旧通知只允许投给唯一根。运行时归属以对象身份为准，历史委派深度不能证明当前归属。 */
function soleRoot(ctx: Context, agents: AgentsSeam): AgentSeam | undefined {
  if (agents.roots) {
    const roots = agents.roots();
    return roots.length === 1 ? roots[0] : undefined;
  }
  const runtime = readService<{ rootOf?(agent: AgentSeam): AgentSeam | undefined }>(ctx, 'subagents');
  let root: AgentSeam | undefined;
  try {
    for (const agent of agents.list?.() ?? []) {
      if (typeof runtime?.rootOf === 'function') {
        const owner = runtime.rootOf(agent);
        if (!owner) return undefined;
        if (owner !== agent) continue;
      } else if (agent.session?.header?.origin === 'subagent') continue;
      if (root) return undefined;
      root = agent;
    }
  } catch {
    return undefined;
  }
  return root;
}

/** 派探针必须精确命中。给出 id 后即使会话不在内存，也不能改投另一个会话。 */
export function liveAgentFor(ctx: Context, sessionId?: string, options: { guessSoleRoot?: boolean } = {}): AgentSeam | undefined {
  const agents = agentsOf(ctx);
  if (!agents) return undefined;
  if (sessionId) return agents.get(SessionId(sessionId));
  return options.guessSoleRoot ? soleRoot(ctx, agents) : undefined;
}

/** 面板的父代理与工作区必须来自同一个会话，不能猜根代理。 */
export function panelAgentSeams(ctx: Context) {
  const agentOf = (sessionId?: string) => liveAgentFor(ctx, sessionId);
  return {
    resolveParent: agentOf,
    sessionCwd: (sessionId?: string) => workingDirectoryFor(ctx, agentOf(sessionId), sessionId),
  };
}
