/**
 * 「交回之前先自校」这段正文**按任务**装配：交付路径写哪、对着哪份 schema 校、由谁渲染。
 *
 * 为什么单独成文件：`pool.ts` 装的是并发池与事实采集，已经很满，而这几件事
 * ——路径命名、渲染、以及"宿主没注入时怎么退化"——是一条自己的规则，值得单独读、单独测。
 *
 * 四条不变量：
 *
 * 1. **一个任务一个交付文件**：并行的探针绝不能共用同一个文件（互相覆盖之后，自校验会把别人的
 *    内容当成自己的）；命名带上 run id，跨 run 也不打架。
 * 2. **交付路径只有一个来源**：`deliverPathFor`。它同时喂给提示词（"写到这里"）与回收（"读这里"）
 *    ——两处**从提示词的正文里各捞一次**迟早会漂（真发现：同一份判据写两处）。
 * 3. **渲染归宿主**：schema 与校验器的绝对路径只有宿主解析得出来（插件可能装在 profile 的
 *    `node_modules` 下走产物，也可能在仓库里走源码，见 `analysis/json-contract.ts`）。
 * 4. **没注入也要说**：退化成"没有校验器、请自己手检并如实说明"（`contractCheckRecipe` 的无路径
 *    分支），而不是安静地不提——这一步恰恰是"整轮别白跑"的那一步。
 */
import { contractCheckRecipe, type ContractKind } from '../method/contract-check.js';
import { isResultPathFor, resultPathOf } from '../analysis/result-path.js';
import type { DispatchDeps, DispatchTaskInput } from './seam.js';
import type { Run } from '../domain/types.js';

/** 这个任务的结果写哪：`.pro-tester/results/<run id>/<名字>.json`（相对范围根，没给根就相对工作区）。 */
export function draftPathFor(run: Run, name: string): string {
  return `${run.scope.repo ?? '.'}/.pro-tester/results/${run.id}/${name}.json`;
}

/**
 * 回收时该去读哪个交付文件（`undefined` = 这次没法走文件交付）。
 *
 * 判据只有一条：**这段契约正文里那条路径**（渲染它的人就是给探针下指令的人）。它不是"随便一个
 * 路径"——`isResultPathFor` 要求它落在这**一次 run** 的交付目录里：子代理声称别的 run、别的目录，
 * 都不算数（读盘这件事不能靠信任）。
 *
 * 回来的就是正文里那一段**原文**：探针拿到的就是它，写出来的也是它，宿主不该另拼一条。
 */
export function deliverPathFor(run: Run, contractCheck: string | undefined): string | undefined {
  const parts = resultPathOf(contractCheck);
  return isResultPathFor(parts, run.id) ? parts!.raw : undefined;
}

/** 渲染某个任务的自校正文（宿主注入优先；没注入就走无路径那支）。 */
export function selfCheckText(deps: Pick<DispatchDeps, 'contractRecipe'>, run: Run, name: string, kind: ContractKind): string {
  const resultPath = draftPathFor(run, name);
  return deps.contractRecipe ? deps.contractRecipe({ resultPath, kind }) : contractCheckRecipe({ resultPath, kind });
}

/**
 * 给探针任务补上自校正文（复核那条在 `checkPrompt` 里已经带上，见 `check.ts` 的 `buildCheckTasks`）。
 *
 * 命名按**探针序号**（`probe-1`、`probe-2`…）：与任务在池子里的顺序一致，出问题时一眼知道
 * 该去磁盘上哪个文件复查。
 */
export function fillProbeSelfChecks(deps: Pick<DispatchDeps, 'contractRecipe'>, run: Run, tasks: DispatchTaskInput[]): void {
  let index = 0;
  for (const task of tasks) {
    if (task.checkOf) continue;
    index += 1;
    task.contractCheck = selfCheckText(deps, run, `probe-${index}`, 'probe');
  }
}
