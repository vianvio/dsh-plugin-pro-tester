/**
 * 读**交付文件**：探针把结果写进 `.pro-tester/results/<run>/probe-N.json`，宿主从这里取。
 *
 * 与 `analysis/result-path.ts` 的分工：那边是纯判据（提取路径 / 认它），这边是**唯一的磁盘那一半**
 * （`analysis` 层允许 `node:`，dispatch 层不许——所以读盘做成 `DispatchDeps.readResultFile` 注入，
 * 与 `webRecipe` / `contractRecipe` / `cleanup` 同一约定）。
 *
 * 三条边界写在这里，别让它们散回调用方：
 *
 * 1. **陈旧的不算**：文件必须比这个任务开跑还新（`since`）。上一轮跑剩下的同名文件被当成这次的结果，
 *    比"没读到"更糟——它会让一条没跑成的探针看起来跑成了。
 * 2. **读到了就要过 schema**：结果文件的正文是权威交付物，它必须跟"写在参数里"那份受同样的约束。
 * 3. **读不到要说清是哪一种读不到**：没写（`missing`）/ 读不动（`unreadable`）/ 是旧的（`stale`）——
 *    这三种在诊断里要能分开，否则"它到底写没写"只能靠猜。
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { TEMP_DIR } from '../domain/temp-files.js';
import { resultPathOf } from './result-path.js';

export interface ReadResultFileInput {
  path: string;
  /** 这个任务开跑的时刻（毫秒）：比它还旧的文件不算这次的结果。 */
  since: number;
}

export interface ReadResultFileOk {
  ok: true;
  /** 实际读的那条路径（已经解析成绝对路径，留痕用）。 */
  path: string;
  /** 文件里的原文（解析交给调用方：契约那套捞回判据也吃文本）。 */
  text: string;
}

export interface ReadResultFileFailure {
  ok: false;
  path: string;
  reason: 'missing' | 'stale' | 'unreadable';
  detail: string;
}

export type ReadResultFileOutcome = ReadResultFileOk | ReadResultFileFailure;

/**
 * 读一个交付文件。**不抛**：每一种失败都是一条如实结论。
 *
 * 相对路径按**几个锚**依次试，谁先读到算谁的：
 *
 * 1. `baseDirs`（宿主给的：这次 run 的范围根、以及进程目录）——探针与宿主在同一个进程、同一个
 *    工作区，正常情况下两者是同一条；
 * 2. 路径原样（它可能本来就是绝对的：子代理 `pwd` 之后自己拼过）。
 *
 * 为什么允许两个锚而不是"就一个"：范围根可能是猜错的（面板拿不到会话工作区时会回落进程目录，
 * 见 `panel-rpc/panel-deps.ts` 的 `cwdForPanel`），而**读不到**与**读错**的代价不对称——多试一个
 * 目录只是多一次 `existsSync`，读错一个文件却会把别的东西当成这次的结论。所以顺序固定、
 * 陈旧与 schema 判据照旧。
 */
export function readResultFileNow(input: ReadResultFileInput, baseDirs: readonly string[] = [process.cwd()]): ReadResultFileOutcome {
  const parts = resultPathOf(input.path);
  const allowedRoots = baseDirs
    .map((dir) => {
      try {
        const realBase = existsSync(dir) ? realpathSync(dir) : resolve(dir);
        return parts ? resolve(realBase, TEMP_DIR, 'results', parts.scope) : resolve(realBase, TEMP_DIR, 'results');
      } catch {
        return undefined;
      }
    })
    .filter((root): root is string => Boolean(root));

  const isInsideAllowed = (candidate: string): boolean => {
    try {
      const realFile = realpathSync(candidate);
      return allowedRoots.some((root) => {
        const realRoot = existsSync(root) ? realpathSync(root) : root;
        return realFile.startsWith(`${realRoot}${sep}`);
      });
    } catch {
      return false;
    }
  };

  const candidates = parts
    ? [...new Set([
        ...(isAbsolute(input.path) ? [resolve(input.path)] : []),
        ...baseDirs.map((dir) => join(resolve(dir), TEMP_DIR, 'results', parts.scope, parts.file)),
      ])]
    : [...new Set(baseDirs.map((dir) => resolve(dir, input.path)))];

  let lastReason: ReadResultFileFailure['reason'] = 'missing';
  let lastDetail = '';
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    if (!parts || !isInsideAllowed(candidate)) {
      lastReason = 'unreadable';
      lastDetail = `路径超出交付目录边界（仅允许读取 ${TEMP_DIR}/results/<runId>/ 内的文件）`;
      continue;
    }
    try {
      const stat = statSync(candidate);
      if (stat.mtimeMs < input.since) {
        lastReason = 'stale';
        lastDetail = `文件比这个任务开跑还早（mtime=${new Date(stat.mtimeMs).toISOString()}）`;
        continue;
      }
      const text = readFileSync(candidate, 'utf8');
      if (!text.trim()) {
        // 空文件也是"这次还没写"：按 missing 记，理由写清楚（与"文件不存在"分开）。
        lastReason = 'missing';
        lastDetail = '文件是空的（可能正写到一半）';
        continue;
      }
      return { ok: true, path: candidate, text };
    } catch (error) {
      lastReason = 'unreadable';
      lastDetail = error instanceof Error ? error.message : String(error);
    }
  }
  return { ok: false, path: candidates[0] ?? resolve(input.path), reason: lastReason, detail: lastDetail || '文件不存在' };
}
