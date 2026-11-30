/**
 * 事实工具的接口：**客观事实 = 命令 + 它真实的输出**。
 *
 * 与 `domain/types.ts` 的 `Evidence` 同构（命令、输出、退出码），所以事实可以直接归档成证据，
 * 不需要"翻译"；也因此在报告里，事实与探针自己跑出来的命令长得一样——读者不必区分谁产出的。
 */
import type { SourceAccess } from './imports.js';
import type { IgnoreReport } from './gitignore.js';

export interface FactScope {
  /** 命令从这个目录跑（范围内的文件用相对路径，命令可直接复算）。 */
  root: string;
  /** 范围内的源文件（绝对路径，已展开去重）。 */
  files: string[];
  /** 仓库根：需要看整个仓库的事实（测试清单）用它，范围只有 `src/` 时也不会看漏。 */
  repoRoot: string;
  /** `.gitignore` 过滤机制的可观测报告（是否生效、过滤了多少项或降级原因）。 */
  ignore?: IgnoreReport;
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
  /**
   * 在 `scope` 上采集。
   *
   * 第二个参数是**一次采集内共享的源码读取**（`analysis/imports.ts` 的 `SourceAccess`）：
   * 传进来时每个文件只读一次盘、剥注释/字面量与模块解析结果都复用；不传时提供方自己建一个
   * （单跑一份事实同样不重复读）。第三方提供方可以不接它——这是向后兼容的可选参数。
   */
  collect(scope: FactScope, source?: SourceAccess): Promise<Fact[]>;
}
