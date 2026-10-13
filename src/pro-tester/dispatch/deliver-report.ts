/**
 * **报告交付的唯一一份编排**：读旧内容 → 渲染 → 写盘 → 把落点记回 run → 按"内容变没变"再渲染一次。
 *
 * ## 为什么必须只有一份（真发现：两条入口各写一遍，判据当场分叉）
 *
 * 报告有两条入口：工具 `tester_report`（模型交付，出报告 = 流程走到 `done`）与面板「复制报告」
 * （用户交付，只落盘、不改阶段）。从前这份编排被写在两处——`tools/report.ts` 一份、
 * `reporting/receipt.ts` 的 `saveReport` 一份——于是同一条规则有了两种行为：
 *
 * * **抬头时间**：工具那条路只取一次并显式下传；面板那条路让 `renderReport` 与 `markReported` 各取一次
 *   `Date.now()`（实测差 1~3 ms）→ 盘上那份 ≠ `renderReport(run)`，第二次点击永远"内容变了"；
 * * **`refreshed`**：一处是算出来的（`!unchanged`），一处恒为 `false`；
 * * **阶段与事件**：一处记「生成了报告」并把阶段推到 `done`，另一处把阶段也推了、却什么都没记
 *   （过程页因此解释不了那次阶段变化）。
 *
 * 现在编排只留这一处，入口差异收敛成**一个参数**（`advancePhase`）：谁把阶段推到 `done`，
 * 谁就在时间线里留下那一笔。
 *
 * ## 两条不变量（测试钉着）
 *
 * 1. **盘上那份 == `renderReport(run)`**：写盘按"内容"判（不用 `unchanged` 当省事的开关），
 *    因为工具那条路会先记一次状态（多一条事件），盘上那份必须跟着变；
 * 2. **抬头时间的唯一来源是 `run.reportWrittenAt`**：内容没变时两次渲染逐字节相同，
 *    `host/report-io.ts` 的"内容一样就不写"才成立（否则反复点「复制报告」会反复重写文件）。
 *
 * ## 分在哪一层
 *
 * `dispatch/` 是唯一同时看得见 `persistence`（写 run）与 `reporting`（渲染）的地方——
 * `reporting` 不许依赖 `persistence`（`test/architecture.test.ts` 的分层规则），那份编排住在渲染层
 * 就只能靠注入 `remember` 回调绕开守卫，而"绕开"正是它当初分叉成两份的原因。
 */
import { renderReport } from '../reporting/markdown.js';
import { markReported, pushEvent, rememberReport } from '../persistence/mutations.js';
import type { ReportDelivered, ReportFileIo } from '../domain/report-file.js';
import type { RunStore } from '../persistence/run-store.js';
import type { Run } from '../domain/types.js';

/** 一次交付的结果：形状就是 domain 的 `ReportDelivered`（回执、面板与测试读的是同一份）。 */
export type ReportDelivery = ReportDelivered;

export interface DeliverReportDeps {
  store: RunStore;
  file: ReportFileIo;
  /** 这次调用所属会话的工作区（范围根没记下来时用它兜底）。 */
  cwd: string;
  /**
   * 这条入口**出报告**吗？`true`（工具）：阶段推到 `done`、时间线记一笔、`reportAt` 前进。
   * `false`（面板「复制报告」）：只把文件落盘并把落点记回 run——阶段是"交付给模型"那件事的语义，
   * 而面板这条路既没有回执也不留痕，推了阶段没人能解释（`domain/run.ts` 的 `phaseFor` 按 `reportAt` 推）。
   */
  advancePhase: boolean;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

/**
 * 写盘串行化：**同一个文件的交付一次只跑一个**。
 *
 * 为什么要有：`tester_report` 声明了并发安全，而这段编排是"读旧内容 → 比 → 写"的顺序流程——两次并发
 * 会各自读到"盘上还没有"，于是都真写一遍、都在时间线里记一条「生成了报告」（同一次交付被记成两条）。
 * 这里按路径排队，排到的第二次会**重新读一次 run 与盘上内容**，于是它看到的是第一次的结果，
 * 走"内容没变"那条路（这正是我们要的收敛）。
 *
 * 只管**进程内**：报告是本地单进程的东西；跨进程另有 `@deepseek-ai/dsh-atomic-write` 的
 * `writeFileAtomic` 负责原子替换（读者永远看不到半截文件）。
 */
const chains = new Map<string, Promise<unknown>>();
const serialized = <T>(key: string, task: () => Promise<T>): Promise<T> => {
  const previous = chains.get(key) ?? Promise.resolve();
  // 结果吞掉再排队：某一次的失败不该变成后面每一次的失败。尾巴跑完就把键清掉（不然 map 只增不减）。
  const tail = previous.then(task, task);
  const queued = tail.then(
    () => undefined,
    () => undefined,
  );
  chains.set(key, queued);
  void queued.then(() => {
    if (chains.get(key) === queued) chains.delete(key);
  });
  return tail;
};

/** 渲染当前状态的 run 并写盘（`previous` = 盘上现成的那份，一样就不重写）。 */
const writeNow = (file: ReportFileIo, run: Run, cwd: string, generatedAt: number, previous: string | undefined) =>
  file.write({ run, markdown: renderReport(run, { generatedAt }), cwd, ...(previous === undefined ? {} : { previous }) });

/**
 * 交付一次报告。返回的几件事就是回执要说的：落在哪、多大、覆盖了没、内容变没变、那份是哪一刻写的。
 *
 * 顺序（每一步的由来见文件头）：写盘 → 记状态 → 按内容再渲染一次。
 */
export async function deliverReport(deps: DeliverReportDeps): Promise<ReportDelivery> {
  const { store, file, cwd, advancePhase } = deps;
  const first = store.current();
  if (!first) throw new Error('还没有 run：先用 tester_run 开一个（或用面板上的"新建"）。');
  // 排队键只依赖"这次测试是谁、在哪个工作区"：它必须在读盘之前就能算出来，否则并发那两条会各排各的队
  // （而它们的落点完全相同，等于没排队）。
  const key = `${cwd}\u0000${first.id}`;

  return serialized(key, async () => {
    // **排到队尾的那一次要重读**：前一条可能已经把落点、时间与那条事件记上了；拿着旧快照再走一遍，
    // 就会重复写盘、重复记事件、并把"覆盖了上一版"报错（真发现：并发两次 → 两条「生成了报告」）。
    await store.load(true);
    const run = store.current();
    if (!run) throw new Error('这次测试已经不在了（被重开或清空）：报告没有落盘。');

    // 1) 先落盘。`replaced` 说的是"盘上原本有没有一版"，取自**第一遍**（第三遍覆盖的是这次自己写的）。
    //    抬头时间：已有报告就沿用（同一份 run 反复渲染逐字节相同），第一次才取"现在"。
    const at = run.reportWrittenAt ?? Date.now();
    const written = await writeNow(file, run, cwd, at, await file.read({ run, cwd }));

    // 2) 记落点与那份时间。**同一次 mutate 里把时间与落点一起定下来**：先定死，再让第 3 步的渲染读它
    //    （否则"抬头那份时间"会被第 3 步自己改掉，盘上那份与 run 又对不上）。
    const record = (target: Run): void => {
      if (advancePhase) markReported(target, written.path, !written.unchanged, at);
      else rememberReport(target, written.path, at);
    };
    const needsRecord = run.reportPath !== written.path || run.reportWrittenAt !== at;
    if (advancePhase && !written.unchanged) {
      pushEvent(run, 'report', `生成了报告：${written.bytes} 字节 → ${written.display}`, { path: written.path, bytes: written.bytes, replaced: written.replaced });
    }
    record(run);
    // 没写盘、也没什么可记的（第二次点「复制报告」就是这种）→ 不碰盘、不碰时间线。
    if (written.unchanged && !needsRecord && !advancePhase) {
      deps.log?.('报告交付：内容没变，什么都没做', { runId: run.id, path: written.path });
      return { display: written.display, bytes: written.bytes, replaced: false, unchanged: true, writtenAt: at };
    }
    await persistRun(store, run);

    // 3) 拿"记完之后"的状态再渲染一次：一样就什么都不做（判据在 `report-io` 里），不一样就覆盖写回
    //    ——盘上那份必须等于 `renderReport(run)`（面板「复制报告」与工具读的是同一份）。
    const final = await writeNow(file, run, cwd, at, await file.read({ run, cwd }));
    if (final.written) await persistRun(store, run);

    deps.log?.('报告交付', { runId: run.id, path: final.path, bytes: final.bytes, replaced: written.replaced, unchanged: final.unchanged, advancePhase });
    return { display: final.display, bytes: final.bytes, replaced: written.replaced, unchanged: final.unchanged, writtenAt: at };
  });
}

/** 落盘，失败如实抛（"没落盘"不许被吞成"成功了"）。 */
async function persistRun(store: RunStore, run: Run): Promise<void> {
  try {
    await store.persist(run);
  } catch (error) {
    throw new Error(`报告写出来了，但"报告落在哪"没能记进这次测试：${error instanceof Error ? error.message : String(error)}`);
  }
}
