/**
 * 「交回之前先自校」这段正文**按任务**装配：草稿写哪、对着哪份 schema 校、由谁渲染。
 *
 * 为什么单独成文件：`pool.ts` 已经在 260 行的架构预算上（它装的是并发池与事实采集），而这三件事
 * ——路径命名、渲染、以及"宿主没注入时怎么退化"——是一条自己的规则，值得单独读、单独测。
 *
 * 三条不变量：
 *
 * 1. **一个任务一个草稿文件**：并行的探针绝不能共用同一个文件（互相覆盖之后，自校验会把别人的
 *    内容当成自己的）；命名带上 run id，跨 run 也不打架。
 * 2. **渲染归宿主**：schema 与校验器的绝对路径只有宿主解析得出来（插件可能装在 profile 的
 *    `node_modules` 下走产物，也可能在仓库里走源码，见 `analysis/json-contract.ts`）。
 * 3. **没注入也要说**：退化成"没有校验器、请自己手检并如实说明"（`contractCheckRecipe` 的无路径
 *    分支），而不是安静地不提——这一步恰恰是"整轮别白跑"的那一步。
 */
import { contractCheckRecipe, type ContractKind } from '../method/contract-check.js';
import type { DispatchDeps, DispatchTaskInput } from './seam.js';
import type { Run } from '../domain/types.js';

/** 这个任务的草稿写哪：`.pro-tester/results/<run id>/<名字>.json`（相对范围根，没给根就相对工作区）。 */
export function draftPathFor(run: Run, name: string): string {
  return `${run.scope.repo ?? '.'}/.pro-tester/results/${run.id}/${name}.json`;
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
