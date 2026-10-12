/**
 * 面板端点的测试依赖：一个真 RunStore + 一副假子代理 + 一个"父代理"。
 *
 * 抽出来是因为面板的测试分在两个文件里（端点契约 / 派探针），而它们必须用**同一套**依赖——
 * 尤其是 `resolveParent`：面板派探针时把它递给 `dispatch()`，拿不到就如实拒绝。两处各写一份
 * 迟早会出现"一个文件里测过了、另一个文件里还是 undefined"。
 */
import { scratchPath } from './scratch.js';
import { fakeParent, fakeSubagents, type FakeSubagents } from './subagents.js';
import { testWebRecipe } from './web-recipe.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';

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
    fake,
  };
}
