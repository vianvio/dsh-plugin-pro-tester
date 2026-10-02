/**
 * 一次测试工程 run 的落盘与查询。
 *
 * 为什么落盘：面板要能"完整展现整个过程"，而**刷新页面不该把过程清空**。同理，模型开了 run 之后
 * 中间隔了几十轮对话再回来问状态，那份状态得还在。所以 run 是一个文件，改一次写一次。
 *
 * 为什么不做成数据库：一个 run 是一棵小树（任务 + 发现 + 证据），最大的字段是被截断过的命令行输出。
 * 用 `writeFileAtomic` 换文件是原子的，读到的永远是完整的一份。
 */
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import type { Run } from '../domain/types.js';
import { runPath } from './home.js';
import { normalizeRun } from './normalize.js';

/** 只读快照：面板拿到的是数据，不是活的 run（避免它顺手改状态）。 */
export function snapshot(run: Run | null): Run | null {
  if (!run) return null;
  return JSON.parse(JSON.stringify(run)) as Run;
}

export class RunStore {
  private run: Run | null = null;
  private loaded = false;
  /** 写盘串行化：并发分派时多个子代理会同时改 run。 */
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly path: string = runPath()) {}

  /** 读一次盘（进程内缓存；`reload` 强制重读）。 */
  async load(reload = false): Promise<Run | null> {
    if (this.loaded && !reload) return this.run;
    this.loaded = true;
    try {
      const text = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(text) as Run;
      this.run = normalizeRun(parsed);
    } catch {
      // 文件不存在或坏了：当作"还没有 run"。**不抛**：面板打开时它不该因为一个坏文件整页报错。
      this.run = null;
    }
    return this.run;
  }

  current(): Run | null {
    return this.run;
  }

  set(run: Run | null): void {
    this.run = run;
    this.loaded = true;
  }

  /** 改一次 + 落一次盘。所有变更都要走这里。 */
  async mutate<T>(change: (run: Run) => T): Promise<T> {
    const run = this.run ?? (await this.load());
    if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或用面板上的"新建"）。');
    const result = change(run);
    run.updatedAt = Date.now();
    await this.persist();
    return result;
  }

  async persist(): Promise<void> {
    const run = this.run;
    if (!run) return;
    const text = JSON.stringify(run, null, 2);
    this.writing = this.writing.then(() => writeFileAtomic(this.path, text, { mode: 0o600, dirMode: 0o700 })).catch(() => {});
    await this.writing;
  }

  async clear(): Promise<void> {
    this.run = null;
    this.loaded = true;
    this.writing = this.writing.then(() => writeFileAtomic(this.path, 'null\n', { mode: 0o600, dirMode: 0o700 })).catch(() => {});
    await this.writing;
  }
}
