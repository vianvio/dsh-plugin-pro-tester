/**
 * **续话子代理的名册与追问**（判据在 `domain/reuse.ts`，平台调用在 `host/resident.ts`）。
 *
 * 平台事实（DSH 0.2.0 实查）：
 *
 * * `subagents.startContinuable(...)` 起一个**常驻可续话**的孩子，**只回 `{childId, messageId}`**
 *   ——没有 result 句柄。续话式子是**信箱模型**：它默认会用 `send_message` 把话发回父会话；
 * * `subagents.prompt({ requestId, parentSessionId, childSessionId, mode: 'continuable', delivery, content })`
 *   往同一个孩子再喂一条（`delivery: 'queue'` 排成新回合）；
 * * `subagents.drainContinuableChildren(parent, childIds)` 该放掉时收干净（**要活的父代理**，所以名册里
 *   连 parent 一起记）。
 *
 * 于是"取回它这一轮的结论"**不能靠 result**，只能靠它写出来的东西：追问正文里指定一个结果文件
 * （`domain/reuse.ts` 的 `turnDraftPath`），宿主轮询那个文件。这也正是探针时代就在用的同一套机制
 * （交回前的自校草稿本来就落在那个目录里）。
 *
 * 三条纪律：
 *
 * 1. **默认不开**：`DSH_PRO_TESTER_REUSE_CHILDREN=1` 才走续话（不拿用户日常那条路赌平台行为）；
 * 2. **TTL 与上限**：常驻孩子占并发名额（平台有 `maxActiveSubagents`），超时/超额就 drain 最旧的；
 * 3. **失败不抛**：追问投不出去、结果文件等不到，都如实返回 `undefined`/`error`，让调用方回落"新起一个"。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { configFlag } from '../persistence/config.js';
import { drainResident, followup, startResident } from './resident.js';

/** 名册里的一条：谁、什么时候留的、用哪个父代理起的（drain 要它）。TTL 20 分钟、每会话最多 6 个。 */
interface Kept {
  childId: string;
  at: number;
  parent: unknown;
}

const rosters = new Map<string, Map<string, Kept>>();

export const REUSE_TTL_MS = 20 * 60 * 1000;
/**
 * 每会话最多留几个常驻孩子。
 *
 * **6 是跟着平台的上限定的**：`dsh-subagent` 的 `maxActiveSubagents` 默认 8，留超过它只会让后面的
 * 追问撞上 `ACTIVATION_LIMIT_REACHED`（在平台的错误映射里等于"投不出去"，我们只能回落新起——
 * 白留一场）。留 6 给新派发的探针留出名额。
 */
export const REUSE_MAX = 6;

/**
 * 这次要不要走续话。**默认关**，两个入口（见 `persistence/config.ts`）：
 * 开关文件 `~/.agent-mesh/pro-tester/config.json` 里的 `{"reuseChildren": true}`，
 * 或环境变量 `DSH_PRO_TESTER_REUSE_CHILDREN=1`（`=0` 可临时否掉文件里的开）。
 */
export function reuseEnabled(): boolean {
  return configFlag('DSH_PRO_TESTER_REUSE_CHILDREN', 'reuseChildren');
}

const rosterOf = (sessionId: string | undefined): Map<string, Kept> => {
  const key = sessionId ?? '__no-session__';
  const known = rosters.get(key);
  if (known) return known;
  const fresh = new Map<string, Kept>();
  rosters.set(key, fresh);
  return fresh;
};

/** 取一个还能用的孩子（过期的不算，随手清掉）。 */
export function takeKept(sessionId: string | undefined, key: string): Kept | undefined {
  const roster = rosterOf(sessionId);
  const kept = roster.get(key);
  if (!kept) return undefined;
  if (Date.now() - kept.at > REUSE_TTL_MS) {
    roster.delete(key);
    return undefined;
  }
  return kept;
}

/** 留下一个孩子（超上限时把最旧的挪出名单；真正释放由 `stopEverything` 做，那要活的父代理）。 */
export function keepChild(sessionId: string | undefined, key: string, childId: string, parent: unknown): void {
  const roster = rosterOf(sessionId);
  roster.set(key, { childId, at: Date.now(), parent });
  while (roster.size > REUSE_MAX) {
    const oldest = [...roster.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!oldest) break;
    roster.delete(oldest[0]);
  }
}

export function keptChildren(sessionId: string | undefined): Kept[] {
  return [...rosterOf(sessionId).values()];
}

/** 清空名册（调用方拿返回的清单自己去 drain）。 */
export function clearRoster(sessionId: string | undefined): Kept[] {
  const roster = rosterOf(sessionId);
  const all = [...roster.values()];
  roster.clear();
  return all;
}

/**
 * 结果文件：等它出现/更新（`since` 之后的 mtime）。用文件而不是读会话事件——"把最终 JSON 写到这个
 * 路径"是这个插件的既有约定（自校草稿），而复用它比跟着平台的事件结构走稳。
 */
export async function awaitDraft(path: string, since: number, timeoutMs: number, signal?: AbortSignal): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return undefined;
    try {
      if (existsSync(path) && statSync(path).mtimeMs > since) return readFileSync(path, 'utf8');
    } catch {
      /* 读不到就再等一轮：文件可能正在写 */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return undefined;
}
