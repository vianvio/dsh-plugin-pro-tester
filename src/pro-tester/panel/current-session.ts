/**
 * 「现在屏幕上是哪个会话」——**只有这一处答案**，而且必须同时认两代 DSH 的写法。
 *
 * 为什么单独成文件：这条判据是**纯函数**（不碰 ctx、不碰 React），所以能被直接测；而它出错时的
 * 症状全都长得很正常——面板照常打开、照常能点，只是"工作区"变成了 `undefined`，然后宿主那边
 * 用 `process.cwd()` 兜底。于是仓库列表空了（看着像"这个工作区没有 git 仓库"）、
 * 「按描述」建出来的 run 把范围根记成了 app 自己的目录（看着像"路径就是这么长的"）。
 *
 * 两代形状（**都是实测出来的，不是猜的**）：
 *
 * * 0.1.x：会话列表快照上带 `current`（谁的 id 就在屏幕上）。
 * * 0.2.0（rc.2 起）：`current` **被删掉了**——快照只剩 `ids / byId / phase / projectionsBySession`；
 *   屏幕上的那个会话改由**主视图持有的引用计数**表示：`byId[*].retainedBy.mainView > 0`。
 *   DSH 自己的 `dsh-client-ui-layout`（浏览器标题）与 `dsh-client-ui-workspace`（工作区分组）
 *   用的就是这个判据。
 *
 * 只认 `current` 的后果就是上面那两件"看起来很正常的错"（2026-10-12 用户报的真故障：
 * 换了最新 DSH 之后「读不到 git」「按描述写入后识别出的路径不对」）。
 */

/** 列表快照里我们用到的那一点。两代的字段都在，各自可选——缺哪个就走另一条路。 */
export interface SessionListLike {
  /** 0.1.x 的"当前会话"。0.2.0 起没有这个字段。 */
  current?: unknown;
  byId?: Record<string, SessionRowLike> | undefined;
}

export interface SessionRowLike {
  id?: unknown;
  /** 这个会话的工作区（0.2.0 起字段名没变）。 */
  cwd?: unknown;
  /** 谁还持有它：主视图那份计数 `mainView` 就是"正在屏幕上"。 */
  retainedBy?: Record<string, unknown> | undefined;
}

/**
 * 快照 → 当前会话 id。
 *
 * 优先级：`current`（老版显式给）→ 主视图持有的那一行（新版的唯一表达）→ `undefined`
 * （**宁可如实说"读不到"，也不猜**：猜错会把探针派到别的会话的工作区去跑）。
 */
export function currentSessionId(state: SessionListLike | undefined): string | undefined {
  const explicit = state?.current;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  for (const row of Object.values(state?.byId ?? {})) {
    if (typeof row?.retainedBy?.mainView !== 'number' || row.retainedBy.mainView <= 0) continue;
    const id = row.id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

/** 这个会话的工作区（`byId[id].cwd`）：非空字符串才算数，别的类型一律当作"读不到"。 */
export function sessionCwdOf(state: SessionListLike | undefined, id: string | undefined): string | undefined {
  if (!id) return undefined;
  const cwd = state?.byId?.[id]?.cwd;
  return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined;
}
