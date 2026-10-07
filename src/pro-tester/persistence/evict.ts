/**
 * 证据上限的驱逐策略：丢最老的，**引用跟着一起清**，通知合并。
 *
 * 从 `mutations.ts` 拆出来（单文件预算 260 行）。为什么这条策略值得单独成文件：
 *
 * * **引用不能悬空**：一条发现靠证据判成"已验证"，进了报告的「可复现的问题」，而它的命令已经从
 *   附录里消失（被上限驱逐）——报告说"这条能复现"，读者却找不到复现命令。等级是**从证据推出来的**，
 *   证据没了等级就得跟着变。所以发现、任务、以及**复核结论**（`CheckResult.evidenceIds`，从前漏了，
 *   真实 run 里留下 255 条死链）上的引用都要在这里清掉。
 * * **通知要合并**（真发现 f_bcd64538）：一次 `recordEvidence` 只追加一条证据，超过上限后每一笔都
 *   驱逐一条、也推一条事件——事件环形缓冲（`MAX_EVENTS`）会被"证据超过上限"刷满，把真正的派发/回收
 *   过程挤出去（真实 run 最后 40 条里 31~33 条是驱逐通知）。驱逐是常规动作，所以：**降级 / 复核证据
 *   被清**当场如实说，单纯的丢弃按批次累计、每 `EVICTION_NOTICE_STEP` 条才发一条摘要。
 */
import { MAX_EVIDENCE, type Run } from '../domain/types.js';
import { pushEvent } from './events.js';

/** 单纯丢弃多少条才发一条摘要（降级/复核引用被清不受这个步长限制，当场说）。 */
const EVICTION_NOTICE_STEP = 100;

/** 每个 run 上次通知之后又丢了多少条（run 对象被重读换掉时自然清零，不影响语义）。 */
const droppedSinceNotice = new WeakMap<Run, number>();

/**
 * 把证据收回上限并清掉所有引用；返回这一笔的影响面（没超上限时返回 `null`）。
 *
 * 纯数据操作 + 通知都在这里：调用方（`recordEvidence`）只管"记一条"。
 */
export function evictEvidence(run: Run): void {
  if (run.evidence.length <= MAX_EVIDENCE) return;
  const dropped = run.evidence.splice(0, run.evidence.length - MAX_EVIDENCE);
  const gone = new Set(dropped.map((item) => item.id));
  const downgraded: string[] = [];
  for (const finding of run.findings) {
    if (!finding.evidenceIds.some((id) => gone.has(id))) continue;
    finding.evidenceIds = finding.evidenceIds.filter((id) => !gone.has(id));
    // 还有别的证据撑着的不用动；一条都不剩的降级——等级必须由证据推，不能靠记忆。
    if (!finding.evidenceIds.length && finding.evidenceLevel === 'verified') {
      finding.evidenceLevel = 'static';
      downgraded.push(finding.id);
    }
  }
  for (const task of run.tasks) {
    if (task.evidenceIds.some((id) => gone.has(id))) task.evidenceIds = task.evidenceIds.filter((id) => !gone.has(id));
  }
  // 复核结论（`CheckResult.evidenceIds`）也是引用：从前只清发现与任务，真实 run 里留下 255 条死链。
  let cleanedChecks = 0;
  for (const result of Object.values(run.checklist?.results ?? {})) {
    if (!result.evidenceIds?.some((id) => gone.has(id))) continue;
    result.evidenceIds = result.evidenceIds.filter((id) => !gone.has(id));
    cleanedChecks += 1;
  }

  const pending = (droppedSinceNotice.get(run) ?? 0) + dropped.length;
  if (downgraded.length || cleanedChecks) {
    // 「有东西失去了证据支撑」当场如实说：降级的发现、以及被清掉证据引用的复核结论。
    droppedSinceNotice.set(run, 0);
    const pieces = [`最老的 ${pending} 条被丢弃`];
    if (downgraded.length) pieces.push(`${downgraded.length} 条发现失去了唯一的证据，已如实降回"仅静态"`);
    if (cleanedChecks) pieces.push(`${cleanedChecks} 条复核结论里被驱逐的证据引用已同步清掉`);
    pushEvent(run, 'note', `证据超过上限（${MAX_EVIDENCE} 条），${pieces.join('；')}`, {
      dropped: pending,
      ...(downgraded.length ? { downgraded } : {}),
      ...(cleanedChecks ? { cleanedChecks } : {}),
    });
    return;
  }
  if (pending >= EVICTION_NOTICE_STEP) {
    droppedSinceNotice.set(run, 0);
    pushEvent(run, 'note', `证据超过上限（${MAX_EVIDENCE} 条）：累计丢弃最老的 ${pending} 条（其余发现的证据仍然完整）`, { dropped: pending });
    return;
  }
  droppedSinceNotice.set(run, pending);
}
