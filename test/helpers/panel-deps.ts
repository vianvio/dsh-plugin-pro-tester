/**
 * 面板端点的测试依赖：一个真 RunStore + 一副假子代理 + 一个"父代理"。
 *
 * 抽出来是因为面板的测试分在两个文件里（端点契约 / 派探针），而它们必须用**同一套**依赖——
 * 尤其是 `resolveParent`：面板派探针时把它递给 `dispatch()`，拿不到就如实拒绝。两处各写一份
 * 迟早会出现"一个文件里测过了、另一个文件里还是 undefined"。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from './scratch.js';
import { fakeParent, fakeSubagents, type FakeSubagents } from './subagents.js';
import { testWebRecipe } from './web-recipe.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { reportFileIo } from './report-io.js';

export interface PanelTestDeps {
  store: RunStore;
  /** 端点按会话取 store；测试里固定给这一个（要验会话隔离的测试自己造）。 */
  storeFor: (sessionId?: string) => RunStore;
  subagents: FakeSubagents['seam'];
  log: (message: string, data?: Record<string, unknown>) => void;
  notifyMainSession: (sessionId: string | undefined, text: string) => { ok: boolean; reason?: string };
  resolveParent: (sessionId?: string) => unknown;
  /** 「时效性核对」配方（测试里固定"本机没有联网工具"，见 `test/helpers/web-recipe.ts`）。 */
  webRecipe: () => string;
  /** 假缝本身：要断言"探针真的收到了什么提示词"时用它。 */
  fake: FakeSubagents;
  /**
   * 报告落盘的读写面（生产里 `host/install.ts` 注入的就是这一份）。
   *
   * 为什么必须给：面板「复制报告」与「开始修复」都要把报告**真写进**
   * `<范围根>/.pro-tester/reports/<run id>.md`——后者投出去的工单里带着那个路径，路径不落地就等于
   * 让模型去一个不存在的地方找细节。以前夹具不给它，于是这些端点测的都是"没注入就静默跳过落盘"那条
   * 分支（真发现：那条分支还让面板显示"已复制"）。
   */
  reportFile: typeof reportFileIo;
  /**
   * 这次测试的**工作区**（临时目录）。
   *
   * 端点不带 `cwd` 时会退回会话工作区，再退就退到 `process.cwd()`——那是**这个仓库**，于是
   * 「复制报告」「开始修复」这些会落盘的端点会把报告写进仓库的 `.pro-tester/reports/`（真发现：
   * 跑一次全量测试就往被测仓库里丢 5 份报告）。所以测试**必须显式给一个属于自己的工作区**。
   */
  cwd: string;
}

export function panelDeps(name: string): PanelTestDeps {
  const store = new RunStore(scratchPath(`panel-${name}.json`));
  // 假缝照真契约查父代理：面板这条路上曾经传了 `undefined`，四个探针全挂在驱动里。
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  return {
    store,
    storeFor: () => store,
    subagents: fake.seam,
    log: () => undefined,
    // 「开始修复」的投递口：默认假装投递成功；要验失败路径的测试自己换掉它。
    notifyMainSession: () => ({ ok: true as const }),
    // 「派探针」的父代理：真宿主给的是活 Agent（会话 id → agent）。
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    cwd: mkdtempSync(join(tmpdir(), `panel-${name}-`)),
    fake,
  };
}
