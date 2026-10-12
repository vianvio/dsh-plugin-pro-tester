/**
 * 分派测试的依赖：**真的走 `RunStore`**（`mutate` 就是 `store.mutate`），与生产装配同一条路。
 *
 * 为什么不用一个 `persist: async () => {}` 的空壳：这一层最容易错的地方就是"改动落到哪一份 run 上"。
 * 2026-10-02 的事故正是这样漏过去的——假缝什么都不看，于是"探针跑完了却一直显示跑着"没有任何测试变红。
 * 真 store 还有个附带好处：`mutate` 找不到 run 时会如实抛，而不是安静地把状态写进孤儿对象。
 */
import { scratchPath } from './scratch.js';
import { fakeParent } from './subagents.js';
import { webCheckRecipe } from '../../src/pro-tester/method/freshness.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import type { Run } from '../../src/pro-tester/domain/types.js';
import type { DispatchDeps } from '../../src/pro-tester/dispatch/seam.js';

let counter = 0;

export interface TestDispatchDeps extends DispatchDeps {
  /** 那次分派真正会写的那份 store：测"有人重读盘"这类并发动作要用它。 */
  store: RunStore;
}

/** 一次分派的依赖；`extra` 覆盖 subagents / parent / signal / targets 等。 */
export function dispatchDeps(run: Run, extra: Partial<DispatchDeps> = {}): TestDispatchDeps {
  counter += 1;
  const store = new RunStore(scratchPath(`dispatch-${counter}-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);
  return {
    run,
    subagents: undefined,
    parent: fakeParent(),
    signal: new AbortController().signal,
    // 默认给一段"本机没有联网工具"的配方：测试不该因为这台机器上恰好有脚本而变红/变绿。
    // 要断言"提示词里带着真命令"的测试自己覆盖它（见 test/freshness.test.ts）。
    webRecipe: () => webCheckRecipe({}),
    mutate: (change) => store.mutate(change),
    store,
    ...extra,
  };
}
