/**
 * 往下扫源文件时要跳过的目录：**通用文件系统策略**，不是分析事实的一部分。
 *
 * 为什么要单独一个文件：这张清单原先住在 `analysis/fs.ts`，而 `git/scan.ts`（执行层）也得用它
 * ——于是 git 层必须横穿到事实层去取一份**与事实无关**的目录名单（真发现：通用策略住在了事实层）。
 * 放在 domain（谁都可以依赖的最底层），两边读的是同一份；`analysis/fs.ts` 只做转发，避免旧调用点失效。
 */
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'lib', 'coverage', '.git', '.venv', 'venv', '__pycache__']);
