/**
 * 「结果怎么回来的」：**文件 → 结构化回传 → 文本捞回**这条优先级，以及它每一段的留痕。
 *
 * ## 为什么单独成文件
 *
 * `worker.ts` 已经很长（文件预算 500 行），而这段有自己的三条判据（路径从哪来、陈旧算不算、
 * 读到了怎么解析）——挤进 `runOne` 会把"跑一条任务"和"结果从哪读"揉成一件事。
 *
 * ## 为什么文件排第一（真事故，2026-10-14）
 *
 * 探针把结果写进文件、`validate.mjs` 跑到 `OK`、用例逐条真跑过，最后交回时要把 32 KB **重新打成
 * 一次工具调用参数**，一处转义写错（`\\|` 多了一个反斜杠）→ `JSON.parse(arguments)` 失败 →
 * `MALFORMED_RESPONSE` → 工具调用根本没成立，整轮 8 分钟白跑。
 *
 * 病灶不是"它没校验"，是**校验对象与交付对象不是同一份东西**：校验器看磁盘，宿主看模型重新生成
 * 的那份参数。正文留在盘上，这条转写链就不存在了——所以文件是**权威**，参数与文本都只是退路。
 */
import { isDeliverablePath } from '../analysis/result-path.js';
import { salvageStructured } from './salvage.js';
import type { Task } from '../domain/types.js';
import type { DispatchDeps } from './seam.js';

export interface Delivered {
  payload: unknown;
  /** 实际读的那条路径（绝对；留痕用）。 */
  path: string;
  /** 路径从哪来：它自己声明的 `resultFile`，还是任务上那条（当初写进提示词的）。 */
  via: 'declared' | 'task';
}

/** 这次该去读哪几处（顺序即优先级）；一处都指不出来就返回空数组（＝这次没法走文件交付）。 */
function candidatesFor(deps: DispatchDeps, task: Task, declared: string | undefined): { path: string; via: Delivered['via'] }[] {
  const candidates: { path: string; via: Delivered['via'] }[] = [];
  // 它自己声明的那条先认一遍：**落在这次 run 的交付目录里才算数**（否则一次被污染的输出就能让宿主
  // 去读任意文件，再把里面的 JSON 当成"这次的发现"回收进来；判据见 `analysis/result-path.ts`）。
  if (isDeliverablePath(deps.run.id, declared)) candidates.push({ path: declared!, via: 'declared' });
  // 任务上那条是**当初写进提示词的那一条**（`dispatch/self-check.ts` 的判据同时喂给两处）：权威。
  if (task.resultFilePath && task.resultFilePath !== declared) candidates.push({ path: task.resultFilePath, via: 'task' });
  return candidates;
}

/**
 * 去盘上把结果取回来。
 *
 * 返回 `{ delivered }` = 取到了；`{ failure }` = 有路径但没取到（原因要如实写进任务里）；
 * `undefined` = 这次没有文件交付这条路（宿主没注入读盘面，或任务上没有交付路径）。
 */
export async function collectDelivered(
  deps: DispatchDeps,
  task: Task,
  declared: string | undefined,
): Promise<{ delivered: Delivered } | { failure: string } | undefined> {
  const read = deps.readResultFile;
  if (!read) return undefined;
  const candidates = candidatesFor(deps, task, declared);
  if (!candidates.length) return undefined;
  let failure = '';
  for (const candidate of candidates) {
    const outcome = await read(deps.run, { path: candidate.path, since: task.startedAt });
    if (!outcome.ok) {
      // `missing`（它压根没写）/ `stale`（盘上那份是上一轮的）/ `unreadable`（权限之类）分开说：
      // 三种处置完全不同，混成一句"没交回"就查不下去。
      failure = `\`${candidate.path}\`（${candidate.via}）：${outcome.reason}${outcome.detail ? ` —— ${outcome.detail}` : ''}`;
      continue;
    }
    // 文件里的正文与"参数里那份"受同一套判据：纯 JSON 优先，叙述 + JSON 交给捞回那套。
    const payload = safeJson(outcome.text) ?? salvageStructured(outcome.text, task.checkOf ? 'check' : 'probe');
    if (payload === undefined) {
      failure = `\`${outcome.path}\`（${candidate.via}）：文件里不是可回收的契约 JSON`;
      continue;
    }
    return { delivered: { payload, path: outcome.path, via: candidate.via } };
  }
  return { failure };
}

/** 子代理在 `structured_output` 参数里声明的交付路径（首选那条）。 */
export function declaredResultFile(structured: unknown): string | undefined {
  if (!structured || typeof structured !== 'object') return undefined;
  const value = (structured as { resultFile?: unknown }).resultFile;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 交付方式必须留痕：回来的这条与"参数里那份"是两件事，出了差错要能一眼看出走的是哪条。 */
export function deliveredNote(label: string, delivered: Delivered): string {
  const how = delivered.via === 'declared' ? '' : '（它没在结果里声明路径，按当初给它的交付路径读的）';
  return `任务「${label}」的结果是从交付文件里读的：${delivered.path}${how}`;
}

/** 结果文件里最直接的形态：纯 JSON。捞不到就交给 `salvageStructured`（见上面那两处）。 */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
