/**
 * 面板的**读侧**端点：把 run 的现状、某一条的详情、报告与状态、工作区里有哪些仓库答回去。
 *
 * 为什么单独成文件：这一半只是"读"，另一半（new / dispatch / run-case / verify / fix / dismiss / clear）
 * 都会改动 run——而 `handlers.ts` 已经很满（一个文件塞下所有端点的实现，增删端点时
 * 没人知道该看哪一段）。注册表仍在 `handlers.ts` 一处（`...readHandlers` 展开进去），
 * 所以"有哪些端点"还是只有一份答案。
 */
import { panelRevision, panelRun } from '../domain/panel-payload.js';
import { mainStatus, cwdForPanel, textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';
import { renderReport } from '../reporting/markdown.js';
import { renderStatus } from '../reporting/status.js';
import { detailOf } from '../reporting/detail.js';
import { deliverReport } from '../dispatch/deliver-report.js';
import { parallelism } from '../dispatch/provider.js';
import { scanRepos } from '../git/scan.js';
import { scanManagedSuite } from '../analysis/suite-scan.js';
import { loadGovernance } from '../persistence/governance-store.js';
import { hostLogFile } from '../persistence/log-sink.js';

/** 宿主半的端点实现：纯数据进、纯数据出，异常由 router 收成一条 ok:false（面板据此显示原话）。 */
/** 只读的四个：面板打开、展开一条、出报告、挑仓库时调的就是它们。 */
export const readHandlers = {
  'pro-tester/state': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load(Boolean(body.reload));
    const run = store.current();
    // 这个端点**被轮询**（有探针在跑时 1.5 秒一次），所以两件事在这里一起定：
    // 1) **只送画得出来的字段**——裁剪判据在 `panelRun`（白名单），不是"整份 run 原样交出去"；
    // 2) **没变就只回轻量的那几个**——客户端把手里的版本带回来，一样即"内容没变"，整份 run 不再
    //    拷一遍、不再过 RPC、客户端也不用重新解，`useMemo([run])` 因此才可能命中。
    const light = {
      rev: panelRevision(run, store.revision),
      parallelism: parallelism(deps.subagents),
      host: deps.hostBuild?.() ?? null,
      main: mainStatus(deps, body),
    };
    // 客户端没带版本（刚打开面板、换了宿主进程）→ 照旧回整份：**判据不许猜**，缺了就当不知道。
    if (run && textOf(body, 'rev') === light.rev) return { ...light, unchanged: true };
    return { ...light, run: panelRun(run) };
  },

  'pro-tester/detail': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    if (!run) return null;
    return detailOf(run, typeof body.id === 'string' ? body.id : '');
  },

  /** 「诊断导出」：合并客户端上送日志并返回脱敏后的宿主+客户端诊断报告及持久日志路径。 */
  'pro-tester/diagnostics': async (body: PanelBody, deps: HandlerDeps) => {
    const consumer = textOf(body, 'consumerId') ?? deps.diagnostics?.consumerId() ?? null;
    const source = textOf(body, 'source') ?? 'client';
    if (Array.isArray(body.entries) && body.entries.length) {
      deps.diagnostics?.adopt(body.entries, source);
    }
    return {
      report: deps.diagnostics?.report(consumer) ?? '',
      consumerId: consumer,
      logFile: hostLogFile(),
    };
  },

  /**
   * 「复制报告」：把 Markdown 交给面板去复制，**同时把它落成文件**（交付物要能持久化）。
   *
   * 走的是与 `tester_report` **同一个** `deliverReport`（同一份渲染、同一个落点、同一套判据）——
   * 差异只有一个：这条路**不改阶段**（它没有回执、也不在时间线里留痕，推了阶段没人能解释那次变化）。
   * 落盘失败**不改写报告本身**：复制照旧能用，只把原因如实带回去（`saved.error`）。
   */
  'pro-tester/report': async (body: PanelBody, deps: HandlerDeps) => {
    const store = deps.storeFor(textOf(body, 'sessionId'));
    await store.load();
    const run = store.current();
    const markdown = run ? renderReport(run) : '';
    const saved = run && deps.reportFile
      ? await deliverReport({
          store,
          file: deps.reportFile,
          // 落点跟着**范围根**走（`reportDirOf` 的判据），工作区只作兜底：与工具那条路同一份规则。
          cwd: cwdForPanel(deps, body).cwd,
          advancePhase: false,
          ...(deps.logWarn ? { log: deps.logWarn } : {}),
        })
          .then((delivery) => ({ path: delivery.display, bytes: delivery.bytes, replaced: delivery.replaced, unchanged: delivery.unchanged }))
          .catch((error: unknown) => {
            // **复制不受落盘影响**：把原因带回去（面板据此显示"没落盘"），不把整条端点打成失败。
            const reason = error instanceof Error ? error.message : String(error);
            deps.logWarn?.('面板「复制报告」：报告没能落盘（复制照旧可用）', { error: reason });
            return { path: '', bytes: 0, replaced: false, unchanged: false, error: reason };
          })
      : undefined;
    return { report: markdown, status: run ? renderStatus(run) : renderStatus(null), ...(saved ? { saved } : {}) };
  },

  /**
   * 「测试方案治理」的读侧：**按仓库**取场景 + 覆盖率（治理治的是这份仓库的测试资产，不是某一次 run）。
   *
   * 仓库从 `cwdForPanel` 来（与探测那一侧同一条判据：body.cwd → 会话工作区 → 进程目录），
   * 面板把用的是哪个来源一并显示（`cwdSource`），免得"看错仓库"长得像"这里没治理过"。
   */
  'pro-tester/governance': async (body: PanelBody, deps: HandlerDeps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const { state, bad } = await loadGovernance(cwd);
    if (bad) deps.logWarn?.('治理状态读不出来，按空白返回', { cwd });
    // `.pro-tester/cases/` 磁盘即唯一真相：每次读时实时扫描真实文件、规范头、碎片/重复与野生残留。
    const suite = scanManagedSuite(cwd);
    return { ...state, suite, overlaps: suite.overlaps, cwdSource: source, ...(bad ? { note: '治理状态文件读不出来（已按空白处理，下次记录会覆盖它）。' } : {}) };
  },

  'pro-tester/repos': async (body: PanelBody, deps: HandlerDeps) => {
    // 面板第二种入口要用它：把工作区里的仓库、未提交改动、分支、提交列出来让人勾。
    // 「从哪个目录找」的判据只有一份（`cwdForPanel`）：面板带过来的会话工作区 → 按会话 id 反查 →
    // 最后才进程目录。这里**不能**自己写 `typeof body.cwd === 'string' ? … : process.cwd()`——
    // 客户端读不到会话时（DSH 0.2.0 删了快照上的 `current`），那一步会安静地去看 app 自己的目录，
    // 结果是"一个仓库都没有"（用户报的"读不到 git"）。
    const { cwd, source } = cwdForPanel(deps, body);
    const scan = await scanRepos({ cwd });
    // `cwdSource` 与 `note` 一并回给面板：找错目录时，界面上要看得见"看的是哪个目录、为什么这么定"，
    // 而不是一个看起来正常的空列表（`scanRepos` 在空手而归时必带 note）。
    return { ...scan, cwdSource: source };
  }
} satisfies Partial<Record<string, PanelHandler>>;
