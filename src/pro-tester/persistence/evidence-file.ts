/**
 * 证据的**旁路文件**：append-only JSONL（一行一条证据）。
 *
 * 为什么单独一份：run 文件里最占体积的就是证据的命令输出，而每一次 mutate 都会整份原子重写 run——
 * 于是"改一条任务状态"也要把几百 KB 的证据跟着重写一遍，写放大实测 20.5×（真发现 f_e2971854）。
 * 现在证据只**追加**一次到旁路文件；run 主体里保留证据的元数据（id/命令/退出码/来源/时间），
 * `output` 序列化时置空——读盘时再把输出按 id 填回去（`RunStore.load`）。磁盘上写的是"这次改了什么"，
 * 而不是"整份 run 乘 mutate 次数"。
 *
 * 三条纪律：
 *
 * 1. **append 失败就是没落盘**：如实抛给调用方（与 run 主体的写盘同一份契约）；
 * 2. **坏行不算错**：一行 JSON 解析不了就跳过并计数，让 `RunStore` 留一条日志——证据是数据，不是凭据；
 * 3. **清空 run 时一并清掉**：`clear()` 之后旁路文件里的旧证据不该在下次读盘时复活。
 */
import { appendFile, mkdir, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Evidence, Run } from '../domain/types.js';

/** 一份 run 的旁路证据文件路径（与 run 文件同级、同名加后缀）。 */
export const evidencePathOf = (runPath: string): string => `${runPath}.evidence.jsonl`;

/** 追加证据（一行一条）。空数组不碰盘。 */
export async function appendEvidence(path: string, items: Evidence[]): Promise<void> {
  if (!items.length) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`, { mode: 0o600 });
}

export interface EvidenceSidecar {
  /** id → 那条证据（后写的同 id 行覆盖先写的）。 */
  entries: Map<string, Evidence>;
  /** 跳过的坏行数（调用方据此留痕）。 */
  badLines: number;
}

/** 读回旁路文件；文件不存在返回空表（还没写过证据的 run 是常态）。 */
export async function readEvidence(path: string): Promise<EvidenceSidecar> {
  const entries = new Map<string, Evidence>();
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return { entries, badLines: 0 };
    throw error;
  }
  let badLines = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Evidence;
      if (parsed && typeof parsed.id === 'string') {
        const existing = entries.get(parsed.id);
        // 同 id 后写的覆盖先写的；**但空输出不许覆盖非空输出**：旁路文件是 append-only，
        // 某些路径（如启动清理时未 hydrate 的 run）可能追加一条 output 为空的同 id 记录——
        // 那会把真正的输出抹掉（证据不可变，非空输出才是权威）。
        entries.set(parsed.id, existing && !existing.output && parsed.output ? { ...parsed, output: existing.output } : parsed);
      } else badLines += 1;
    } catch {
      badLines += 1;
    }
  }
  return { entries, badLines };
}

/** 清掉旁路文件（`clear()` 用）；不存在不算错。 */
export async function clearEvidence(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ENOENT') throw error;
  }
}

export interface HydrateResult {
  /** 旁路文件里已经有的证据 id（这些不用再 append）。 */
  appended: Set<string>;
  /** 跳过的坏行数与读取失败原因（调用方留痕用）。 */
  badLines: number;
  readError?: string;
}

/** 读回旁路文件并把输出填回 run 里的证据；返回"已经在盘上"的 id 集合。 */
export async function hydrateEvidence(run: Run, path: string): Promise<HydrateResult> {
  let sidecar: EvidenceSidecar;
  try {
    sidecar = await readEvidence(path);
  } catch (error) {
    return { appended: new Set(), badLines: 0, readError: error instanceof Error ? error.message : String(error) };
  }
  const appended = new Set<string>();
  for (const item of run.evidence) {
    const found = sidecar.entries.get(item.id);
    if (!found) continue;
    // 主体里已有输出（老格式）时，旁路里的空值不许把它抹掉；旁路里的真输出以它为准。
    if (typeof found.output === 'string' && (found.output || !item.output)) item.output = found.output;
    if (found.truncated) item.truncated = true;
    appended.add(item.id);
  }
  return { appended, badLines: sidecar.badLines };
}
