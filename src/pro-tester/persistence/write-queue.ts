/**
 * 落盘队列：**同一 tick 的多次改动共享一次落盘**。
 *
 * 从 run-store 拆出来的通用件：它只负责"合并 + 串行 + 失败如实上报"，具体写什么由 `flush` 决定
 * （现在是增量日志，见 `run-journal.ts`）。三条纪律：
 *
 * 1. **串行**：一笔接一笔（`flush` 内部用原子操作），一次失败不毒化后面的写；
 * 2. **合并**：同一个 tick 里对同一个目标对象的多次 `enqueue` 共享一笔——`setImmediate` 在微任务
 *    排空之后才跑，并发分派的多个 worker、工具里连环的 mutate 都会排进同一笔；
 * 3. **耐久性不让步**：`enqueue` 返回的 promise 在那笔落盘真正完成后才 resolve——`await mutate`
 *    仍然意味着"已经在盘上了"，只是同一批里的多次改动共享一次 IO。
 */
interface Pending<T> {
  target: T | null;
  promise: Promise<void>;
  settle: (error?: unknown) => void;
}

export class WriteQueue<T> {
  /** 落盘链：每笔挂在这上面，失败被吞在链条上（但如实抛给这一笔的等待者）。 */
  private chain: Promise<void> = Promise.resolve();
  private pending: Pending<T> | null = null;
  /** 真实产生了一次落盘的次数（诊断与测试：一次 tick 的多次改动应明显少于 mutate 次数）。 */
  writes = 0;

  constructor(private readonly flush: (target: T | null) => Promise<boolean>) {}

  /** 排队一笔落盘。同一个目标对象的在排队写直接共享；目标不同则按调用顺序串起来。 */
  enqueue(target: T | null): Promise<void> {
    const pending = this.pending;
    if (pending && pending.target === target) return pending.promise;
    if (pending) return this.flushPending().then(() => this.enqueue(target));
    let settle!: (error?: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
      settle = (error) => (error === undefined ? resolve() : reject(error));
    });
    this.pending = { target, promise, settle };
    setImmediate(() => {
      void this.flushPending();
    });
    return promise;
  }

  /** 把所有在排队/在飞的写落定（读盘前等它：否则读回来的是"写之前"的内容）。 */
  async drain(): Promise<void> {
    while (this.pending) await this.flushPending();
    await this.chain;
  }

  /** 把当前排队的那一笔落盘；没有排队就只等既有的写链。 */
  private async flushPending(): Promise<void> {
    const entry = this.pending;
    if (!entry) {
      await this.chain;
      return;
    }
    // 先把这一格摘掉（同步、在任何 await 之前）：`setImmediate` 与 `drain` 同时进来时，
    // 只有一个能把同一笔写出去。
    this.pending = null;
    const attempt = this.chain.then(() => this.flush(entry.target));
    this.chain = attempt.then(
      () => undefined,
      () => undefined,
    );
    try {
      const wrote = await attempt;
      if (wrote) this.writes += 1;
      entry.settle();
    } catch (error) {
      entry.settle(error);
    }
  }
}
