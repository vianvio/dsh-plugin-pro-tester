/**
 * 从子代理的**自由文本**里把契约 JSON 捞回来。
 *
 * 为什么需要它：驱动交回结果的方式不止一种。真事故——一个跑了 5m50s 的探针明明在最后一条消息里
 * 给出了完整的契约 JSON（`summary` / `commandsRun` / `findings` 都在），但驱动把那段当成了普通
 * 文本（`structured` 为空、`stopReason=error`），于是宿主记成"探针没有按契约回结构化结果"、
 * 0 条命令 0 条发现：**跑过的活白跑了，而且那句结论还是错的**（它明明回了）。
 *
 * 规矩：
 *
 * * 只在驱动**没给** `structured` 时兜底——真有结构化结果时，文本里的一切都不算数；
 * * 捞到的必须是**过得了最小形状检查**的契约（探针：`findings` 是数组；复核：`findingId` + `status`），
 *   捞错了比不捞更糟；
 * * 多个候选取**最后一个**：模型常先打草稿再打终稿；
 * * 只看文本，不猜语义——原样交给 `absorb.ts`，等级仍由证据推。
 */

/** 契约的最小形状检查：不是完整 JSON Schema，只问"这是不是那条契约"（探针：`findings` 是数组；复核：`findingId` + `status`）。 */
export function looksLikeContract(value: unknown, kind: 'probe' | 'check'): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (kind === 'check') return typeof payload.findingId === 'string' && typeof payload.status === 'string';
  return Array.isArray(payload.findings);
}

/**
 * 交付/结果文件正文的**唯一权威解析口**（`delivery.ts`、`reuse-run.ts`、`worker.ts` 共用）：
 * 优先按纯 JSON 解析并过 `looksLikeContract`（拒绝 `null`/原始值/非契约对象），不成立再走 `salvageStructured`。
 */
export function parseContractFile(text: string, kind: 'probe' | 'check'): unknown | undefined {
  if (!text.trim()) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (looksLikeContract(parsed, kind)) return parsed;
  } catch {
    /* 不是纯 JSON：继续从叙述文本里捞 */
  }
  return salvageStructured(text, kind);
}

/** 裸对象（没套围栏）：一次前向扫描，记下每个顶层 `{…}` 的原文（字符串里的括号不算）。 */
function bareObjects(text: string): string[] {
  const found: string[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (char === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        found.push(text.slice(start, index + 1));
        start = -1;
      }
      if (depth < 0) depth = 0; // 文本里有孤立的 `}`：忽略它，别让后面的对象漏掉。
    }
  }
  return found;
}

/** 文本里的候选 JSON：先看围栏代码块，再看裸对象。 */
function candidates(text: string): string[] {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]!);
  return [...fenced, ...bareObjects(text)];
}

/** 捞回调用的那个 JSON；实在没有就是 `undefined`（调用方照旧按"没回契约"处理）。 */
export function salvageStructured(text: string, kind: 'probe' | 'check'): unknown | undefined {
  const list = candidates(text);
  // 从后往前：最后一次给出的那个才是终稿。
  for (let index = list.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(list[index]!) as unknown;
      if (looksLikeContract(parsed, kind)) return parsed;
    } catch {
      // 不完整、或不是 JSON：换下一个候选。
    }
  }
  return undefined;
}
