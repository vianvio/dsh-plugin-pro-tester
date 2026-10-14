/**
 * 面板那条通道上**送什么**：只送面板画得出来的字段。
 *
 * 为什么单开一层：`pro-tester/state` 是**被轮询**的端点（有探针在跑时 1.5 秒一次），而它从前把
 * 内存里那份 run 整份交出去。真实 run 实测 1243KB，其中 `tasks[].prompt`（探针提示词）785KB =
 * **63%**——面板半与端点半都不读它（提示词只进旁路文件与探针上下文）。任务数没有上限，于是这份
 * 负载只跟"派过多少探针"成正比，跟"面板上看得见什么"无关；1.5 秒一轮、约 2400 轮/小时都在搬它。
 *
 * 判据是**白名单**，而且只有这一份：`PANEL_TASK_FIELDS` 说清"面板读得到什么"，构建时按它逐个字段
 * 搬过去。新加的 Task 字段默认**不过这条线**——要过，就得先在面板上真的画出来（编译期那行
 * `PANEL_TASK_FIELDS_ARE_COMPLETE` 会逼着做决定，`test/panel-payload.test.ts` 拿面板源码反查）。
 */
import type { Run, Task } from './types.js';

/**
 * 面板读得到的任务字段：`panel/tabs/process.tsx`（详情卡片）与 `panel/direction-bar.tsx`（方向条）
 * 真正用到的那些，一个不多一个不少。
 *
 * 特别说明两个**不在**这里的：
 *
 * * `prompt` —— 探针提示词（每条约 3 万字）。只进旁路文件（`persistence/prompt-file.ts`）与探针
 *   上下文，面板从不渲染；
 * * `checkOf` —— 这条任务复核的是哪条发现。面板不画它（清单上的结论自己带着 findingId）；
 * * `resultFilePath` —— 交付文件写在哪（`dispatch/delivery.ts` 回收时读它）。面板不画，也不该跟着
 *   1.5 秒一轮的轮询回浏览器。
 */
export const PANEL_TASK_FIELDS = [
  'id',
  'label',
  'area',
  'state',
  'provider',
  'startedAt',
  'endedAt',
  'strategy',
  'strategyLabel',
  'summary',
  'findingIds',
  'evidenceIds',
  'commandsRun',
  'error',
  'childId',
] as const satisfies readonly (keyof Task)[];

export type PanelTaskField = (typeof PANEL_TASK_FIELDS)[number];

/**
 * 编译期核对：`Task` 里除了那两个"面板不画"的字段，其余**必须**都在白名单里。
 *
 * 这是给"以后往 `Task` 上加字段"的人准备的红灯：加了字段就必须在这里做一次决定——要么登记进
 * `PANEL_TASK_FIELDS`（面板上画它），要么写进这条豁免里（面板不画它，于是不跟着每次轮询回浏览器）。
 * 没有它，新字段会**默认**跟着 1.5 秒一轮的负载走，而这正是这次要修的那件事。
 *
 * 写法（`Assert<... extends true ? ... : false>`）是为了让"漏了字段"变成**编译错误**而不是一个
 * 没人看的类型别名：条件不成立时 `Assert<false>` 违反自己的约束，`npm run typecheck` 直接红。
 */
type Assert<T extends true> = T;
export type PANEL_TASK_FIELDS_ARE_COMPLETE = Assert<Exclude<keyof Task, PanelTaskField | 'prompt' | 'checkOf' | 'resultFilePath'> extends never ? true : false>;

/** 面板看得到的那条任务：白名单裁过的。 */
export type PanelTask = Pick<Task, PanelTaskField>;

/** 按白名单裁一条任务。**不写死的字段清单，只有这一份**（`PANEL_TASK_FIELDS`）。 */
export function panelTask(task: Task): PanelTask {
  const picked: Record<string, unknown> = {};
  for (const field of PANEL_TASK_FIELDS) picked[field] = task[field];
  return picked as PanelTask;
}

/**
 * 面板读侧的 run：裁掉画不出来的字段，再做一次**只读快照**（面板拿到的必须是数据，不是活的 run
 * ——同一条契约住在 `persistence/run-store.ts` 的 `snapshot`，这里只是"先裁后拷"）。
 *
 * 其余几块（findings / evidence / events / plan / checklist）面板都真的画：发现的用例代码、证据输出
 * （展开能看）、时间线、方案统计（要读条目上的 `code` 判"能不能跑"）。所以这里不裁它们。
 *
 * **返回类型仍是 `Run`**（运行时确实少了两个字段）：面板那棵树（`view.tsx` / `tabs/*`）与它调用的
 * 域判据都是按 `Run` 写的，改成"少了两个字段的 Run"要牵动十来个文件的签名。
 * 代价是**类型不再挡住"面板读 prompt"**，所以这条不变量改用两个测试钉死（`test/panel-payload.test.ts`）：
 * 载荷里恰好只有白名单字段，且面板源码里读到的任务字段全部落在这张白名单里。
 */
export function panelRun(run: Run | null): Run | null {
  if (!run) return null;
  // 深拷贝用 `structuredClone`（标准 API，Baseline 2022-03）：CPU 上比 JSON 往返便宜，也不会把值为
  // `undefined` 的字段悄悄吃掉（JSON 会）。
  return structuredClone({ ...run, tasks: run.tasks.map(panelTask) }) as unknown as Run;
}

/**
 * 这份状态对应 run 的**哪一个版本**——客户端把它带回来，一样就说明"没变，别重发整份"。
 *
 * 三个来源都要：`run.id`（换了一份 run 就必然不同）、store 的 `revision`（进程内每次改动 +1，同一
 * 毫秒里改两次也分得清）、`run.updatedAt`（宿主换进程之后计数器从头开始，那时靠它区分）。判据**不是
 * 内容哈希**——算哈希本身就得遍历整份 run，那就把省下的又花回去了。
 */
export function panelRevision(run: Run | null, storeRevision: number): string {
  return `${storeRevision}.${run?.id ?? ''}.${run?.updatedAt ?? 0}`;
}
