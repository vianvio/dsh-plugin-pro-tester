/**
 * 事实工具的接口：**客观事实 = 命令 + 它真实的输出**。
 *
 * 与 `domain/types.ts` 的 `Evidence` 同构（命令、输出、退出码），所以事实可以直接归档成证据，
 * 不需要"翻译"；也因此在报告里，事实与探针自己跑出来的命令长得一样——读者不必区分谁产出的。
 */
export interface FactScope {
  /** 命令从这个目录跑（范围内的文件用相对路径，命令可直接复算）。 */
  root: string;
  /** 范围内的源文件（绝对路径，已展开去重）。 */
  files: string[];
  /** 仓库根：需要看整个仓库的事实（测试清单）用它，范围只有 `src/` 时也不会看漏。 */
  repoRoot: string;
}

export interface Fact {
  command: string;
  output: string;
  exitCode?: number;
}

export interface FactProvider {
  id: string;
  /** 一句话：这份事实是什么、能拿它回答什么问题（会出现在探针提示词与策略清单里）。 */
  label: string;
  collect(scope: FactScope): Promise<Fact[]>;
}
