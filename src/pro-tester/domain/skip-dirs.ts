/**
 * 往下扫源文件时要跳过的目录：**通用文件系统策略**，不是分析事实的一部分。
 *
 * 为什么要单独一个文件：这张清单原先住在 `analysis/fs.ts`，而 `git/scan.ts`（执行层）也得用它
 * ——于是 git 层必须横穿到事实层去取一份**与事实无关**的目录名单（真发现：通用策略住在了事实层）。
 * 放在 domain（谁都可以依赖的最底层），两边读的是同一份；`analysis/fs.ts` 只做转发，避免旧调用点失效。
 */
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'lib', 'coverage', '.git', '.venv', 'venv', '__pycache__']);

/**
 * 插件**自己在被测仓库里落下的东西**：`.pro-tester/`（跑用例落盘的测试文件 + `results/` 下探针的
 * 自校草稿）与 `.probes/`（探针落地的临时件）。
 *
 * 为什么要专门列出来：它们不是被测代码的改动，但 `git status` 会如实把它们报成"未提交改动"——
 * 于是**跑一次用例之后，下一次测试的范围里就多出插件自己的痕迹**（探针会把 `.pro-tester/*.test.mjs`
 * 当成"这次改了这些文件"去读）。范围（`git/targets.ts`）与往下扫（`analysis/fs.ts`）读同一份。
 *
 * `.pro-tester` 就是 `domain/case.ts` 的 `CASE_DIR`（那个常量管的是"用例落到哪"，这里管的是
 * "什么不进范围"）；两边必须指同一个目录，`test/scope-artifacts.test.ts` 拿它们对一次。
 */
export const ARTIFACT_DIRS = ['.pro-tester', '.probes'] as const;

/** 这条**仓库相对**路径是不是插件的产物（自己或它下面的东西）。 */
export function isArtifactPath(relativePath: string): boolean {
  const clean = relativePath.replace(/^\.\//, '').replace(/\/+$/, '');
  return ARTIFACT_DIRS.some((dir) => clean === dir || clean.startsWith(`${dir}/`));
}
