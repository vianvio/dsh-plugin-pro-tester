/**
 * 被测仓库的可选配置文件：`<repoRoot>/.pro-tester/config.json`。
 *
 * 与已有的 `.pro-tester/governance.json` 同目录，用于覆盖大型仓库或异构技术栈的默认阈值：
 * - `ignoreDirs`: 额外跳过的目录名（叠加在 `SKIP_DIRS` 与 `.gitignore` 之上）
 * - `maxFileLines`: 单文件行数关注门槛（在 `size` 事实里标注超标文件）
 * - `duplicateMinLines`: 语句级克隆最小窗口行数（默认 6，最小 3）
 * - `defaultStrategies`: 未显式指定方向时默认启用的分析方向
 * - `testRunner`: 自定义测试运行命令模板（支持 `{target}` 占位符，供 `run-case` 使用）
 * - `probeTimeoutMs`: 单探针总耗时硬上限（毫秒，范围 10_000 ~ 3_600_000）
 * - `probeIdleTimeoutMs`: 单探针无活动空闲超时上限（毫秒，范围 10_000 ~ 3_600_000）
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STRATEGY_IDS, type StrategyId } from '../domain/strategy.js';
import { TEMP_DIR } from '../domain/temp-files.js';

export interface RepoConfig {
  ignoreDirs?: string[];
  maxFileLines?: number;
  duplicateMinLines?: number;
  defaultStrategies?: StrategyId[];
  testRunner?: string;
  /** 全量覆盖率测量命令（供测试套件治理与回归验收复用）。 */
  coverageCommand?: string;
  /** 端到端覆盖率测量命令。 */
  e2eCoverageCommand?: string;
  probeTimeoutMs?: number;
  probeIdleTimeoutMs?: number;
}

export interface RepoConfigLoad {
  path: string;
  exists: boolean;
  config: RepoConfig;
  error?: string;
}

export function repoConfigPath(repoRoot: string): string {
  return join(repoRoot, TEMP_DIR, 'config.json');
}

export function loadRepoConfig(repoRoot: string | undefined): RepoConfigLoad {
  if (!repoRoot) return { path: '', exists: false, config: {} };
  const path = repoConfigPath(repoRoot);
  if (!existsSync(path)) return { path, exists: false, config: {} };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { path, exists: true, config: {}, error: '顶层不是 JSON 对象' };
    }
    const raw = parsed as Record<string, unknown>;
    const config: RepoConfig = {};
    if (Array.isArray(raw.ignoreDirs)) {
      const dirs = raw.ignoreDirs.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim());
      if (dirs.length) config.ignoreDirs = dirs;
    }
    if (typeof raw.maxFileLines === 'number' && Number.isFinite(raw.maxFileLines) && raw.maxFileLines >= 20) {
      config.maxFileLines = Math.floor(raw.maxFileLines);
    }
    if (typeof raw.duplicateMinLines === 'number' && Number.isFinite(raw.duplicateMinLines) && raw.duplicateMinLines >= 3) {
      config.duplicateMinLines = Math.floor(raw.duplicateMinLines);
    }
    if (Array.isArray(raw.defaultStrategies)) {
      const valid = raw.defaultStrategies.filter((s): s is StrategyId => typeof s === 'string' && (STRATEGY_IDS as readonly string[]).includes(s));
      if (valid.length) config.defaultStrategies = [...new Set(valid)];
    }
    if (typeof raw.testRunner === 'string' && raw.testRunner.trim()) {
      config.testRunner = raw.testRunner.trim();
    }
    if (typeof raw.coverageCommand === 'string' && raw.coverageCommand.trim()) {
      config.coverageCommand = raw.coverageCommand.trim();
    }
    if (typeof raw.e2eCoverageCommand === 'string' && raw.e2eCoverageCommand.trim()) {
      config.e2eCoverageCommand = raw.e2eCoverageCommand.trim();
    }
    if (typeof raw.probeTimeoutMs === 'number' && Number.isFinite(raw.probeTimeoutMs) && raw.probeTimeoutMs >= 10_000 && raw.probeTimeoutMs <= 3_600_000) {
      config.probeTimeoutMs = Math.floor(raw.probeTimeoutMs);
    }
    if (typeof raw.probeIdleTimeoutMs === 'number' && Number.isFinite(raw.probeIdleTimeoutMs) && raw.probeIdleTimeoutMs >= 10_000 && raw.probeIdleTimeoutMs <= 3_600_000) {
      config.probeIdleTimeoutMs = Math.floor(raw.probeIdleTimeoutMs);
    }
    return { path, exists: true, config };
  } catch (error) {
    return { path, exists: true, config: {}, error: error instanceof Error ? error.message : String(error) };
  }
}
