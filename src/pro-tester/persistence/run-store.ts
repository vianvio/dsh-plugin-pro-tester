/**
 * 一次测试 run 的落盘与查询。
 *
 * 为什么落盘：面板要能"完整展现整个过程"，而**刷新页面不该把过程清空**。同理，模型开了 run 之后
 * 中间隔了几十轮对话再回来问状态，那份状态得还在。
 *
 * ## 盘上是什么
 *
 * 主体不再是"每次改都整份重写"的一个大文件，而是：
 *
 * * **快照**（`path`）：一次完整 run（瘦身版：证据输出与探针提示词走旁路文件），内嵌 `__rev`/`__runId`；
 * * **增量**（`path.delta.jsonl`）：每次 mutate 只 append 一条"这次改了什么"（`run-delta.ts`）；
 * * **旁路**：证据输出（`evidence-file.ts`）、提示词（`prompt-file.ts`），只追加、不改写。
 *
 * 于是 `await mutate` 的落盘代价与**这次改了什么**成正比，而不是整份 run × mutate 次数
 * （真发现 f_e2971854）。攒到阈值写一次快照并清增量：见 `run-journal.ts`。
 *
 * ## 三条纪律（真发现换来的）
 *
 * 1. **读盘失败要说出来**：ENOENT 是"还没有 run"（安静 null）；文件在但坏了/读不动则留一条带路径
 *    与原因的日志、把坏文件改名留档（f_6b79e4e2 / f_f30b2d82）。
 * 2. **写盘失败要抛给调用方**（真事故 #1：`catch(() => {})` 把写盘错误吞成"成功"）。
 * 3. **同一 tick 的多次改动合并成一次落盘**、内容没变就完全不写（`write-queue.ts` + 增量 diff）。
 */
import type { Run } from '../domain/types.js';
import { runPath } from './home.js';
import { normalizeRun } from './normalize.js';
import { RunJournal } from './run-journal.js';
import { RunSidecars } from './run-sidecars.js';
import { WriteQueue } from './write-queue.js';

/** 日志口：与 `RunStores` 的 `log` 同形（宿主装配时接到 `diag` 上）。 */
export type StoreLog = (message: string, data?: Record<string, unknown>) => void;

export interface RunStoreDeps {
  /**
   * 读盘失败时的那一行（可选：测试与老调用方 `new RunStore(path)` 不受影响）。
   *
   * 为什么必须有：面板只会显示"还没有 run"，而盘上其实躺着一份读不出来的测试记录——
   * 没有日志就没有任何线索（真发现：三种坏输入都是 0 行日志）。
   */
  log?: StoreLog;
}

/**
 * 只读快照：面板拿到的是数据，不是活的 run（避免它顺手改状态）。
 *
 * 用 `structuredClone` 而不是 `JSON.parse(JSON.stringify(...))`：后者先把整份 run 串成字符串再解回来
 * （同一负载上实测 3.26ms vs 0.95ms），还会把值为 `undefined` 的字段悄悄吃掉。语义等价由
 * `test/panel-payload.test.ts` 钉住。
 */
export function snapshot(run: Run | null): Run | null {
  if (!run) return null;
  return structuredClone(run);
}

/** 文件不存在（还没写过）——安静返回 null，这不是错误。 */
function isMissingFile(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

export class RunStore {
  private run: Run | null = null;
  private loaded = false;
  /** 内存那份 run 的版本号：每次 `set` / 落盘 +1。用来判断"我读盘期间有没有人动过内存"。 */
  private version = 0;
  /** 落盘队列：合并同一 tick 的多次改动（见 `write-queue.ts`）。 */
  private readonly queue: WriteQueue<Run>;
  /** 增量日志 + 按需快照（见 `run-journal.ts`）。 */
  private readonly journal: RunJournal;
  /** 证据输出与提示词的旁路文件（只追加、不改写；主体里这两个字段置空）。 */
  private readonly sidecars: RunSidecars;

  /** 实际产生落盘的次数（诊断与测试用）：一次 tick 的多次 mutate 应当明显少于 mutate 次数。 */
  get writes(): number {
    return this.queue.writes;
  }

  /**
   * 内存那份 run 的版本号（只读出口）：每次 `set` / `mutate` / 落盘 +1。
   *
   * 给"被轮询的读侧"当**变更判据**（`domain/panel-payload.ts` 的 `panelRevision`）：客户端把手里的
   * 版本带回来，一样就说明内容没变——整份 run 不必再拷一遍、也不必再过一次 RPC。
   */
  get revision(): number {
    return this.version;
  }

  /** path：这个 store 落在哪个文件上（按会话隔离；宿主与测试都要知道这是哪一份）。 */
  constructor(readonly path: string = runPath(), private readonly deps: RunStoreDeps = {}) {
    this.sidecars = new RunSidecars(path, (message, data) => this.report(message, data));
    this.journal = new RunJournal(path, (run) => this.sidecars.append(run));
    this.queue = new WriteQueue<Run>((target) => (target === null ? this.journal.clear() : this.journal.persist(target)));
  }

  private report(message: string, data?: Record<string, unknown>): void {
    try {
      this.deps.log?.(message, data);
    } catch {
      // 日志口自己坏了不该影响状态：读盘失败已经如实处理过了。
    }
  }

  /**
   * 读一次盘（进程内缓存；`reload` 强制重读）。
   *
   * 三种结局：读到一份**通过形状校验**的 run（快照 + 增量重放 + 旁路回填）；文件不存在（安静 null）；
   * 文件在但读不出来（留一行日志 + 把坏文件改名留档 + 返回内存里那份或 null）。
   */
  async load(reload = false): Promise<Run | null> {
    if (this.loaded && !reload) return this.run;
    this.loaded = true;
    // **先等在飞的写落盘，再读**：version 是 mutate 当时就顶上去的，而盘要到那笔落盘才变——
    // 中间去读，读回来的是"写之前"的内容，而 version 检查还会放行它（version 没再变），于是旧副本
    // 被装回内存、被下一次 mutate 写回磁盘：改动成片地丢（真事故：30 条事件只活下来 15 条）。
    await this.queue.drain();
    const version = this.version;
    let journal: Awaited<ReturnType<RunJournal['load']>>;
    try {
      journal = await this.journal.load();
    } catch (error) {
      if (isMissingFile(error)) return this.run;
      await this.quarantine('读文件失败', error);
      return this.run;
    }
    if (!journal) return this.run;
    if (journal.readError) this.report('增量文件读不出来：只回到最近一次快照', { path: this.journal.snapshotPath, error: journal.readError });
    else if (journal.badLines) this.report('增量文件里有坏行，已跳过', { path: this.journal.snapshotPath, badLines: journal.badLines });
    try {
      const parsed = normalizeRun(journal.raw);
      // 读盘期间有人改过内存（新建 / 落盘过）：**那份更新**，别拿盘上旧的内容盖上去。
      if (this.version === version) {
        await this.sidecars.hydrate(parsed);
        this.journal.seed(parsed, journal);
        this.run = parsed;
      }
    } catch (error) {
      await this.quarantine('文件内容不是一份可用的 run', error);
    }
    return this.run;
  }

  /**
   * **只在宿主启动时用**：清掉上一进程遗留的东西（`clean` 拿到一份**从盘上读到的** run，返回改了几条）。
   *
   * 两个保护：读盘期间有人动过内存（新建了 run / 落盘过）就什么都不做——那份 run 不是遗留；
   * 清完先装进内存再落盘，所以清掉的正是面板接下来会看到的那份。
   *
   * 为什么需要它：宿主重启/重载时，上一进程里"在跑"的探针不可能还在跑，但 run 文件里还写着"跑着"——
   * 不清理，面板就会一直显示"跑着"而探针早就没了。
   */
  async cleanLeftovers(clean: (run: Run) => number): Promise<number> {
    // **在第一个 await 之前**读版本号：调用方常常是"发起清理后马上新建一份 run"，
    // 那个 `set` 发生在同步段里——把它读在 await 之后，这次竞争就看不见了（真测试当场抓住）。
    const version = this.version;
    await this.queue.drain();
    let journal: Awaited<ReturnType<RunJournal['load']>>;
    try {
      journal = await this.journal.load();
    } catch (error) {
      if (!isMissingFile(error)) await this.quarantine('读文件失败', error);
      return 0;
    }
    if (!journal) return 0;
    let parsed: Run;
    try {
      parsed = normalizeRun(journal.raw);
    } catch (error) {
      await this.quarantine('文件内容不是一份可用的 run', error);
      return 0;
    }
    if (this.version !== version) return 0; // 期间有人新建/落盘：这不是遗留。
    await this.sidecars.hydrate(parsed);
    // 先按"清理前"的状态对齐日志缓存：紧接着的 persist 才能算出清理改了什么（seed 放在 clean 之后
    // 会把清理后的状态当成基线，diff 为空 → 清理结果不落盘，真测试当场抓过这个顺序）。
    this.journal.seed(parsed, journal);
    const cleaned = clean(parsed);
    if (!cleaned) return 0;
    this.run = parsed;
    this.loaded = true;
    this.version += 1;
    await this.persist();
    return cleaned;
  }

  /** 坏文件改名留档 + 增量复位（细节在 `run-journal.ts`；这里只把日志口接过去）。 */
  private async quarantine(reason: string, error: unknown): Promise<void> {
    await this.journal.quarantine(reason, error, (message, data) => this.report(message, data));
  }

  current(): Run | null {
    return this.run;
  }

  set(run: Run | null): void {
    this.run = run;
    this.loaded = true;
    this.version += 1;
    // 换了一份 run：增量日志从零开始（主体会在下一次 persist 时写一份完整快照）。
    this.journal.reset();
    this.sidecars.resetTracking();
  }

  /** 改一次 + 落一次盘。所有变更都要走这里。 */
  async mutate<T>(change: (run: Run) => T): Promise<T> {
    const run = this.run ?? (await this.load());
    if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或用面板上的"新建"）。');
    const result = change(run);
    run.updatedAt = Date.now();
    // **写我改的那一份**，不是"此刻 store 里是哪一份"：`load(true)`（`tester_status` 就会调）可能刚好
    // 在中间把 `this.run` 换成从盘上读来的旧副本，那样这次改动就被悄悄丢了——同 worker.ts 那段事故的
    // 另一种面孔。改哪一份就写哪一份，这条不变量在这里兜底。
    await this.persist(run);
    return result;
  }

  /**
   * 写一次盘。**失败要抛给调用方**（真事故 #1：`catch(() => {})` 把写盘错误吞成"成功"，
   * 于是 `tester_finding` 回"已记成已验证"、盘上什么都没有，重启后整次测试消失）。
   *
   * 队列自己守两条：
   *
   * * **链条不被毒化**：一次写失败不该让后面每一次写都失败；
   * * **这次失败如实上报**：`await` 的是没吞错误的那一份，`mutate` / `clear` / `startRun` 因此真的会抛。
   *
   * 调用方怎么办由它决定：工具与面板端点如实报错（"没落盘"），探针回收那条路（`worker.ts` 的 `edit`）
   * 仍然只记日志——已经跑完的探针结果不该因为一次落盘失败就整体丢掉。
   */
  async persist(target: Run | null = this.run): Promise<void> {
    if (!target) return;
    this.version += 1;
    try {
      await this.queue.enqueue(target);
    } catch (error) {
      throw new Error(`这次改动没有落盘：写 ${this.path} 失败（${error instanceof Error ? error.message : String(error)}）。内存里改过了，但重启就没了——先修好这个路径再重试。`);
    }
  }

  async clear(): Promise<void> {
    this.run = null;
    this.loaded = true;
    this.version += 1;
    await this.sidecars.clear();
    try {
      await this.queue.enqueue(null);
    } catch (error) {
      throw new Error(`这次改动没有落盘：写 ${this.path} 失败（${error instanceof Error ? error.message : String(error)}）。内存里清空了，但重启还会读回旧的那份。`);
    }
  }
}
