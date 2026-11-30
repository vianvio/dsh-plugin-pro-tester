/**
 * 宿主诊断日志的**持久落盘出口**：`<goodTesterHome()>/logs/host-YYYY-MM-DD.jsonl`。
 *
 * 为什么必须落盘（真发现 f_327f8aeb）：`DiagLog` 仅维护 2000 条进程内存缓冲，一旦宿主重启、崩溃或热重载，
 * 事后才显形的加载/RPC/探针/落盘故障现场会全部蒸发。持久 JSONL 每行自带 `pid` / `buildMarker` / `version` /
 * `at` / `level` / `scope` / `message` / `data`（写入前已由 `DiagLog` 完成脱敏），重启后从第 1 行即可复原现场。
 *
 * 权限与轮转：目录 `0o700`、文件 `0o600`；单文件超过 `MAX_LOG_BYTES`（默认 5 MB）时自动滚动到 `.1`。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { goodTesterHome } from './home.js';

export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;

export interface HostLogEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  data?: Record<string, unknown>;
}

/** 宿主持久日志目录：`<goodTesterHome()>/logs`。 */
export function hostLogDir(): string {
  return join(goodTesterHome(), 'logs');
}

/** 按日期（本地 YYYY-MM-DD）生成的持久 JSONL 文件路径。 */
export function hostLogFile(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return join(hostLogDir(), `host-${y}-${m}-${d}.jsonl`);
}

/** 创建宿主持久 JSONL sink（按体积滚动，写入异常静默降级不拖垮主流程）。 */
export function createHostLogSink(meta: { buildMarker: string; version: string; maxBytes?: number }): (entry: HostLogEntry) => void {
  const maxBytes = meta.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
  return (entry: HostLogEntry) => {
    try {
      const dir = hostLogDir();
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = hostLogFile(new Date(entry.at));
      if (existsSync(file)) {
        try {
          if (statSync(file).size >= maxBytes) renameSync(file, `${file}.1`);
        } catch {
          /* 轮转失败不阻断本次追加 */
        }
      }
      const record = {
        pid: process.pid,
        version: meta.version,
        buildMarker: meta.buildMarker,
        at: entry.at,
        level: entry.level,
        scope: entry.scope,
        message: entry.message,
        ...(entry.data ? { data: entry.data } : {}),
      };
      appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      /* 磁盘满或只读目录时降级，不打断业务执行 */
    }
  };
}
