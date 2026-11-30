/**
 * 确定性假阳性闸门（fail-open）：在引入任何模型过滤之前，宿主先用零成本的磁盘事实核验每条发现的 `where`。
 *
 * 三条核验：
 * 1. `where` 指向的文件在仓库根下是否存在；
 * 2. 若带行号，先校验 `stat.size <= MAX_FILE_BYTES`（防大文件 OOM），再用 Buffer 扫描 `0x0a` 精确统计 POSIX 行数；
 * 3. 若本次测试限定了文件集合，该文件是否落在范围内。
 *
 * **严格遵循 fail-open**：核验不通过绝不静默删掉发现，而是把核验备注写进 `gateNotes`。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseWhereLocation } from '../domain/finding.js';
import { MAX_FILE_BYTES } from './fs.js';

export interface LocationCheck {
  ok: boolean;
  notes: string[];
}

/** 用 Buffer 扫描 `0x0a` 精确统计行数（POSIX 尾随 `\n` 不多算 1 行，零 UTF-8 字符串切分）。 */
function countLinesFast(file: string): number {
  const buf = readFileSync(file);
  if (buf.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) count += 1;
  }
  return buf[buf.length - 1] === 0x0a ? count : count + 1;
}

export function verifyFindingLocation(
  repoRoot: string | undefined,
  where: string | undefined,
  scopeFiles?: Set<string>,
  lineCountCache?: Map<string, number>,
): LocationCheck {
  if (!repoRoot || !where) return { ok: true, notes: [] };
  const loc = parseWhereLocation(where);
  if (!loc) return { ok: true, notes: [] };

  const abs = resolve(repoRoot, loc.file);
  const notes: string[] = [];

  if (!existsSync(abs)) {
    notes.push(`引用文件不存在：${loc.file}`);
    return { ok: false, notes };
  }

  try {
    const stat = statSync(abs);
    if (!stat.isFile()) {
      notes.push(`引用路径不是常规文件：${loc.file}`);
      return { ok: false, notes };
    }
    if (loc.line !== undefined) {
      if (stat.size > MAX_FILE_BYTES) {
        notes.push(`文件超过 ${MAX_FILE_BYTES / 1048576}MB，跳过行号核验：${loc.file}`);
      } else {
        let totalLines = lineCountCache?.get(abs);
        if (totalLines === undefined) {
          totalLines = countLinesFast(abs);
          lineCountCache?.set(abs, totalLines);
        }
        if (loc.line > totalLines) {
          notes.push(`行号越界：引用第 ${loc.line} 行，实际文件仅 ${totalLines} 行`);
        }
      }
    }
  } catch (error) {
    notes.push(`无法核验引用文件 ${loc.file}：${error instanceof Error ? error.message : String(error)}`);
  }

  if (scopeFiles && scopeFiles.size > 0 && !scopeFiles.has(abs)) {
    notes.push(`引用文件不在本次测试范围内：${loc.file}`);
  }

  return { ok: notes.length === 0, notes };
}
