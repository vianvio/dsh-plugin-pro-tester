/**
 * 探针提示词的**旁路文件**：append-only JSONL（一行一条 `{id, prompt}`）。
 *
 * 为什么单独一份：提示词是 run 里最占体积的字段之一（一个探针的提示词 = 方向 skill + 客观事实 +
 * 纪律，常常几万字符），而任务**只增不改提示词**。放进 run 主体的话，每次改任务状态都要把它重写一遍；
 * 放进增量里也是每次带一份。旁路之后，提示词只 append 一次，主体里 `prompt` 置空。
 *
 * 为什么不能干脆不落盘：`dispatch/pool.ts` 重派任务时要读回 `task.prompt`（宿主重启后重试要用它）。
 *
 * 同 id 后写的空值不覆盖先前的非空值：旁路文件是 append-only，重复 append 是常态（先 load 到旧快照、
 * 主体里 prompt 为空时）——真提示词必须先写的为准。
 */
import { appendFile, mkdir, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Run, Task } from '../domain/types.js';

/** 一份 run 的旁路提示词文件路径。 */
export const promptPathOf = (runPath: string): string => `${runPath}.prompts.jsonl`;

/** 追加提示词（只追加非空的；空数组不碰盘）。 */
export async function appendPrompts(path: string, tasks: Task[]): Promise<void> {
  const fresh = tasks.filter((task) => typeof task.prompt === 'string' && task.prompt.length > 0);
  if (!fresh.length) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${fresh.map((task) => JSON.stringify({ id: task.id, prompt: task.prompt })).join('\n')}\n`, { mode: 0o600 });
}

export interface PromptHydration {
  /** 旁路文件里已经有提示词的任务 id（这些不用再 append）。 */
  appended: Set<string>;
  badLines: number;
  readError?: string;
}

/** 读回旁路提示词并填进 run 的任务；文件不存在是常态。 */
export async function hydratePrompts(run: Run, path: string): Promise<PromptHydration> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return { appended: new Set(), badLines: 0 };
    return { appended: new Set(), badLines: 0, readError: error instanceof Error ? error.message : String(error) };
  }
  const found = new Map<string, string>();
  let badLines = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as { id?: unknown; prompt?: unknown };
      if (parsed && typeof parsed.id === 'string' && typeof parsed.prompt === 'string') found.set(parsed.id, parsed.prompt);
      else badLines += 1;
    } catch {
      badLines += 1;
    }
  }
  const appended = new Set<string>();
  for (const task of run.tasks) {
    const known = found.get(task.id);
    if (known === undefined) continue;
    if (!task.prompt && known) task.prompt = known;
    appended.add(task.id);
  }
  return { appended, badLines };
}

/** 清掉旁路文件（`clear()` 用）；不存在不算错。 */
export async function clearPrompts(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ENOENT') throw error;
  }
}
