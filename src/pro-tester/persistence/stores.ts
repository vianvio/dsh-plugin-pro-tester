/**
 * **每个会话一份 run**：`RunStores` 是宿主装配、工具、面板通道唯一取 store 的地方。
 *
 * 为什么要这一层：`RunStore` 是"一个文件一份状态"，而"哪一份状态"取决于**是哪个会话在问**。
 * 从前所有会话共用一个 `run.json`，于是 A 会话的诊断结论会原封不动出现在 B 会话的面板上
 * （真事故：用户报"不同会话打开内容是同一个诊断结论"）。这里把"会话 → store"这条映射收在一处，
 * 工具（`exec.agent` 的会话）与面板（请求体里的 `sessionId`）走的是同一份实现。
 *
 * 两件必须说清的事：
 *
 * * 拿不到会话 id（从设置页打开面板）时落进 `NO_SESSION` 桶，**不与会话混在一起**；
 * * 旧版的全局 `run.json` 做**一次性迁移**：第一个带真实会话 id 来取的会话把它收下，
 *   并留一条 note 说明它从哪来。迁移是**复制 + 把原件留档**（`run.json.migrated`），不是搬走：
 *   万一"第一个来问的会话"不是它原本的主人，原件还在，能人工挪回去。
 */
import { copyFileSync, renameSync } from 'node:fs';
import { pushEvent } from './mutations.js';
import { RunStore } from './run-store.js';
import { ensureRunsDir, hasLegacyRun, legacyRunPath, NO_SESSION, runFiles, runPath, sessionKey } from './home.js';

export interface RunStoresDeps {
  log?: (message: string, data?: Record<string, unknown>) => void;
  /** 失败与坏文件隔离日志口（优先走 warn 级别；未注入时回退 `log`）。 */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
  /** 迁移时要不要往 run 里留一条 note（测试里可以关掉）。 */
  noteMigration?: boolean;
}

export class RunStores {
  private readonly stores = new Map<string, RunStore>();
  private readonly byPath = new Map<string, RunStore>();

  constructor(private readonly deps: RunStoresDeps = {}) {}

  /** 这个会话的那一份。同一个会话永远拿到同一个 store（面板与工具看到的是同一份内存状态）。 */
  for(sessionId?: string): RunStore {
    const key = sessionKey(sessionId);
    const known = this.stores.get(key);
    if (known) return known;
    const warn = this.deps.logWarn ?? this.deps.log;
    const path = runPath(sessionId);
    const store = this.byPath.get(path) ?? new RunStore(path, { ...(warn ? { log: warn } : {}) });
    this.byPath.set(path, store);
    this.stores.set(key, store);
    // 带真实会话 id 的第一次取用：顺手把旧版的全局文件收进来（见文件头）。
    if (key !== NO_SESSION && !this.migrated && hasLegacyRun()) this.adoptLegacy(store);
    return store;
  }

  /** 按文件路径取共享的 RunStore（启动残局清理复用同一份内存 version 与 WriteQueue，避免与实时会话竞态）。 */
  forPath(path: string): RunStore {
    const known = this.byPath.get(path);
    if (known) return known;
    const warn = this.deps.logWarn ?? this.deps.log;
    const store = new RunStore(path, { ...(warn ? { log: warn } : {}) });
    this.byPath.set(path, store);
    return store;
  }

  /** 启动时的残局清理要覆盖**每个会话**的文件，不只是当前记住的那几个。 */
  paths(): string[] {
    return [...new Set([...[...this.stores.values()].map((store) => store.path), ...runFiles(), legacyRunPath()])];
  }

  /**
   * 旧版全局文件 → 这个会话。
   *
   * **复制 + 把原件留档**（`run.json.migrated`），不是 rename 搬走：这条路的判断依据只是
   * "第一个带会话 id 来问的会话"，万一它不是原件的主人（或测试忘了用临时 home），
   * rename 就是不可逆的数据丢失（真事故：一个忘了引临时 home 的测试把用户的 run 迁走并覆盖了）。
   */
  private adoptLegacy(store: RunStore): void {
    this.migrated = true;
    try {
      ensureRunsDir();
      copyFileSync(legacyRunPath(), store.path);
      renameSync(legacyRunPath(), `${legacyRunPath()}.migrated`);
      this.deps.log?.('旧版全局 run 已迁到当前会话', { to: store.path });
      if (this.deps.noteMigration === false) return;
      // 迁进来的 run 要说明自己从哪来：面板上突然出现一份"不是这次开的"测试，得有个出处。
      void store
        .mutate((run) => pushEvent(run, 'note', '这份测试是从旧版的全局文件迁过来的：状态现在按会话隔离（每个会话一份），它归到当前会话。'))
        .catch(() => undefined);
    } catch (error) {
      this.migrated = false;
      (this.deps.logWarn ?? this.deps.log)?.('旧版全局 run 迁移失败（忽略：新会话照常从空开始）', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private migrated = false;

  /** 测试用：把某个会话的 store 直接种进去（跳过文件与迁移）。 */
  set(sessionId: string | undefined, store: RunStore): void {
    this.stores.set(sessionKey(sessionId), store);
  }
}
