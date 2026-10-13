/**
 * `@deepseek-ai/dsh-atomic-write` 的**本地类型垫片**（不是我们的代码，是上游产物缺了一角）。
 *
 * 为什么需要它：这个包的 `package.json` 写着 `"types": "lib/types/index.d.ts"`，但**装到机器上的那份
 * 没有 `lib/types/`**（只有 `lib/index.js`）——于是 `tsc --noEmit` 报 TS7016，`npm run check` 永远红着。
 * 红着的检查等于没有检查：下一个人会习惯性地忽略它，而它掩盖的可能是真错误。
 *
 * 形状照**实现**写（`lib/index.js` 的两个导出），不是照文档猜：
 *
 * * `writeFileAtomic(filename, content, options)`：随机后缀兄弟文件 `wx` 独占创建 → `rename` 覆盖目标；
 *   `mode` 是**替换后**那个 inode 的权限，`dirMode` 给新建的父目录；崩溃持久性（fsync）不在它职责内。
 * * `withFileLock(filename, operation, options)`：`<file>.lock` 兄弟文件串行化**跨进程**写者，
 *   `operation` 的返回值原样交回；`waitMs` 缺省时有它自己的默认等待。
 *
 * **什么时候删掉**：上游把那三个类型文件打进包里之后（`lib/types/index.d.ts` 在磁盘上存在）——
 * `test/vendored.test.ts` 里钉着这件事，它会红着提醒你删这个垫片，别让一份"临时的"东西留下来当第二份定义。
 */
declare module '@deepseek-ai/dsh-atomic-write' {
  /** 替换目标文件时的权限；两者都用 `node:fs` 的 mode 语义（八进制数）。 */
  export interface AtomicWriteOptions {
    /** 替换后那个 inode 的权限位（例如 `0o600`）。 */
    mode: number;
    /** 父目录不存在时新建它的权限位；不给就用进程默认。 */
    dirMode?: number;
  }

  /** 持有写者锁的等待参数。 */
  export interface FileLockOptions {
    /** 等待锁的上限（毫秒）；不给就用包自己的默认值。 */
    waitMs?: number;
  }

  /**
   * 用 `content` **原子地**替换 `filename`（先写随机后缀兄弟文件，再 rename 覆盖）。
   *
   * 读者只会看到"旧的完整内容"或"新的完整内容"；被替换的文件最终拿到的是 `options.mode`。
   * 任何失败都会清掉临时文件并把错误抛出来。
   */
  export function writeFileAtomic(filename: string, content: string | Uint8Array, options: AtomicWriteOptions): Promise<void>;

  /**
   * 在**跨进程**写者锁里跑一次 `operation`（`<filename>.lock` 的 `wx` 独占创建）。
   *
   * 读者无锁（rename 提交是原子的），只有写者排队；持有者进程已经不存在时锁会被接管。
   * `operation` 的返回值原样交回，锁在成功与失败两条路上都会释放。
   */
  export function withFileLock<T>(filename: string, operation: () => Promise<T> | T, options?: FileLockOptions): Promise<T>;

  const api: { writeFileAtomic: typeof writeFileAtomic; withFileLock: typeof withFileLock };
  export default api;
}
