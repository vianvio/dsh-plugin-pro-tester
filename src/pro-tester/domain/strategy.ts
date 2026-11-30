/**
 * 分析策略：**先定"从哪个方向分析"，再决定给这个探针什么 skill 与什么事实工具**。
 *
 * 为什么要有这一层：一个通用的"帮我找问题"提示词会让每个探针都按同一种方式看代码，于是所有人
 * 都在读代码猜，没有人去数行数、画依赖、比对照表。策略把三件事绑在一起：
 *
 * 1. **skill**——这个方向问什么、什么算问题、严重度怎么判（一方向一份，不是一份通用方法论）；
 * 2. **facts**——宿主能在分派前机械采集的客观事实（行数、依赖边、重复映射、测试清单……），
 *    它们先归档成证据，再作为参考信息交到探针手上；
 *
 * 事实负责"客观"，skill + 模型负责"主次"；多个方向的结果在报告里汇总（`reporting/cluster.ts`）。
 *
 * 注意：静态分析（比如依赖方向）只是**事实之一**——它给的是参考信息，不是架构结论。
 */

import type { RunMode } from './scope.js';

export const STRATEGY_IDS = [
  'architecture',
  'pattern',
  'duplication',
  'test-gap',
  'behavior',
  'logging',
  'performance',
  'deletable',
  'lifecycle',
  'security',
  'contract',
  'suite-consolidate',
  'suite-coverage',
  'suite-hygiene',
] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

/**
 * 旧方向 id 的兼容映射。
 *
 * `implementation` 这个 id 曾经同时是**方向**与**发现类别**（`FINDING_KINDS` 里也有一个
 * `implementation`）——同一个词指两件事，报告里同屏出现、模型读两个 enum 时也容易混。
 * 方向改名为 `behavior` 之后，**历史 run 里存的 `strategy: 'implementation'` 仍要能读**：
 * 不映射的话，那些任务会在报告里变成一条"未登记方向"，而它其实就是今天的 `behavior`。
 *
 * 判据在这里一处：所有"把任务里的 strategy 字符串翻译成方向"的地方都走 `strategyIdOf`。
 */
export const LEGACY_STRATEGY_IDS: Record<string, StrategyId> = { implementation: 'behavior' };

/** 任务/参数里的方向字符串 → 登记过的方向 id（认旧 id；不认识就 `undefined`，绝不猜）。 */
export function strategyIdOf(raw: string | undefined): StrategyId | undefined {
  if (!raw) return undefined;
  const direct = (STRATEGY_IDS as readonly string[]).includes(raw) ? (raw as StrategyId) : undefined;
  return direct ?? LEGACY_STRATEGY_IDS[raw];
}

/**
 * 方向的**组**：清单平铺时看不出"覆盖面缺哪一类"，分组之后一眼能看出来。
 *
 * 为什么需要它（真事故的形状）：孤儿宿主那次漏检之后复盘，发现 9 个方向落在四条**不同的轴**上
 * （静态形状 / 真跑的行为 / 保障能力 / 非功能属性），而清单没把这层轴写出来——于是"缺没缺"没人
 * 答得上来，加方向也只能凭直觉。分组之后：报告与面板按组显示覆盖（"行为与契约 2/3"），
 * 新方向该不该加、往哪加，判据是"哪个组空着"。
 */
export const STRATEGY_GROUPS = ['structure', 'behavior', 'assurance', 'attribute', 'governance'] as const;
export type StrategyGroup = (typeof STRATEGY_GROUPS)[number];

/** 每个组问的是什么问题（面板与报告的组标题用它，别处不再各写一份）。 */
export const STRATEGY_GROUP_META: Record<StrategyGroup, { label: string; question: string }> = {
  structure: { label: '结构与设计', question: '静态形状：规则放对层了吗、职责归对人了吗、同一概念有没有多份实现、有没有没人用的东西' },
  behavior: { label: '行为与契约', question: '真跑起来：行为与声称一致吗、注册与释放成对吗、对外承诺与消费者对不对得上' },
  assurance: { label: '保障能力', question: '出事之前能不能发现（测试面），出事之后能不能查（日志与排查链路）' },
  attribute: { label: '非功能属性', question: '代价与风险：性能损耗、安全（秘密、注入、危险默认值）' },
  governance: { label: '测试治理与规范', question: '.pro-tester/cases/ 下的用例有没有重复碎片、核心业务场景与覆盖率达不达标、规范与临时残留是否干净' },
};

/** 一个方向的**元数据**：显示名、属于哪条轴、什么时候用它（没有方法论正文）。 */
export interface StrategyMeta {
  /** 显示名：面板的方向标签、报告的方向汇总、卡片上那颗 chip 都取它。 */
  label: string;
  /** 它属于哪条轴（见 `STRATEGY_GROUP_META`）：覆盖面的单位是组，不是单个方向。 */
  group: StrategyGroup;
  /** 什么时候该用它——写进 `tester_strategies` 的返回，让模型知道每个方向覆盖什么。 */
  whenToUse: string;
}

/**
 * 每个方向的元数据（清单只有一份：上面的 `STRATEGY_IDS`；数字别写在注释里，它会烂）。**放在 domain 而不是 `method/strategies.ts`**（真发现：面板曾经 import 那个文件
 * 只为了拿 label，结果把七份方法论正文整段拖进了浏览器产物——客户端包大小是"宿主半"看不见的成本）。
 * 正文留在 `method/`，两者在 `analysis/registry.ts` 里合成 `Strategy`。
 */
export const STRATEGY_META: Record<StrategyId, StrategyMeta> = {
  architecture: {
    group: 'structure',
    label: '架构：分层与依赖',
    whenToUse: '想确认"规则有没有放对层、依赖方向对不对、结构是不是按职责切开的"时（同一规则两处实现是 `duplication` 的活，这里只看它放错层没有）。',
  },
  pattern: {
    group: 'structure',
    label: '设计模式：职责与协作',
    whenToUse: '怀疑职责放错了地方、协作形状不对（散落的条件分派、一个概念几个所有者、抽象缺失或过度）时。',
  },
  duplication: {
    group: 'structure',
    label: '重复代码（含已分叉）',
    whenToUse: '怀疑同一概念有多份实现、或两份看起来一样的东西可能已经分叉时。',
  },
  'test-gap': {
    group: 'assurance',
    label: '测试缺口',
    whenToUse: '要确认"哪条真实路径没有测试、哪些测试其实什么都没断言"时。',
  },
  behavior: {
    group: 'behavior',
    label: '行为一致性（真跑复现）',
    whenToUse: '怀疑某条路径的行为与它声称的不一致、或边界/错误路径有问题时。',
  },
  logging: {
    group: 'assurance',
    label: '可运维性：日志与排查链路',
    whenToUse: '要确认"出了事能不能靠日志把问题钉住"时：关键节点有没有留痕、错误路径是不是静默。',
  },
  performance: {
    group: 'attribute',
    label: '性能：热点与最佳实践',
    whenToUse: '要确认"性能是否合理、有没有损耗点、写法是不是当前的最佳实践"时。',
  },
  lifecycle: {
    group: 'behavior',
    label: '生命周期：常驻句柄与卸载',
    whenToUse:
      '要确认"插件/模块卸载之后宿主还能不能干净退出"时：常驻定时器、长连接、监听器有没有释放，注册有没有对应的 disposer，进程会不会被自己的句柄吊住（重载/重启后留下僵尸实例）。',
  },
  security: {
    group: 'attribute',
    label: '安全：秘密、注入与危险默认值',
    whenToUse: '要确认"这里会不会被人利用或泄密"时：秘密有没有离开它该在的地方、命令与路径有没有拼接、危险的默认值（监听地址、关校验、宽松权限）会不会被命中。',
  },
  contract: {
    group: 'behavior',
    label: '对外契约与兼容性',
    whenToUse: '要确认"对外承诺变了没有、与消费者对不对得上"时：包的对外面与版本范围、导出符号、消息与序列化格式、弃用与迁移。升级前后、多包之间、协议与实现之间都算。',
  },
  deletable: {
    group: 'structure',
    label: '可删减：死代码 / 空转闭环 / 过度抽象',
    whenToUse: '要确认"哪些代码没有任何运行期路径用到它、哪些抽象只有一个实现者、哪里留着痕迹"时。',
  },
  'suite-consolidate': {
    group: 'governance',
    label: '用例整合与去重',
    whenToUse: '要盘点 `.pro-tester/cases/`（及与仓库既有测试的重叠）：把测同一模块的碎片文件合拢、消除重复断言与冗余测试时。',
  },
  'suite-coverage': {
    group: 'governance',
    label: '场景闭环与覆盖率',
    whenToUse: '要核对已确认的核心业务场景是否都有真实 `.pro-tester/cases/e2e/` 覆盖、实跑并验收端到端 ≥70% / 总覆盖 ≥85% 时。',
  },
  'suite-hygiene': {
    group: 'governance',
    label: '规范、有效性与清理',
    whenToUse: '要检查 `.pro-tester/cases/` 是否符合规范（`e2e/` 与 `unit/` 分区、`@purpose` 头）、清理零断言/失效用例与 `.pro-tester/` 野生残留时。',
  },
};

/** 元数据清单（按 `STRATEGY_IDS` 的顺序）：面板画方向标签、报告汇总都取它。 */
export const STRATEGY_META_LIST: (StrategyMeta & { id: StrategyId })[] = STRATEGY_IDS.map((id) => ({ id, ...STRATEGY_META[id] }));

/** 代码与行为探测默认方向（不含套件治理组，日常提交/描述模式默认跑它们）。 */
export const PROBE_STRATEGIES: readonly StrategyId[] = STRATEGY_IDS.filter((id) => STRATEGY_META[id].group !== 'governance');

/** 测试套件治理方向（治理 `.pro-tester/cases/` 时默认跑它们）。 */
export const GOVERNANCE_STRATEGIES: readonly StrategyId[] = STRATEGY_IDS.filter((id) => STRATEGY_META[id].group === 'governance');

/** 新建测试步骤 2 的预设组合（面板与工具共用同一份判据）。 */
export const STRATEGY_PRESETS = {
  probe: { label: '代码与行为探测', strategies: PROBE_STRATEGIES },
  governance: { label: '测试套件治理', strategies: GOVERNANCE_STRATEGIES },
  all: { label: '全部方向', strategies: STRATEGY_IDS },
} as const;

/** 按测试模式推默认方向集合（唯一真相：面板预设、`pool.ts` 分派、方向条与报告汇总都读它）。 */
export function defaultStrategiesForMode(mode?: RunMode): readonly StrategyId[] {
  return mode === 'governance' ? GOVERNANCE_STRATEGIES : PROBE_STRATEGIES;
}

/** 一次 run 应当纳入「方向覆盖」统计的目标方向集合（避免治理 run 报 11 个代码方向未执行，反之亦然）。 */
export function intendedStrategiesOf(run: { scope?: { mode?: RunMode; strategies?: string[] }; tasks?: { strategy?: string }[] }): StrategyId[] {
  const base = run.scope?.strategies?.length
    ? run.scope.strategies.map((id) => strategyIdOf(id)).filter((id): id is StrategyId => Boolean(id))
    : [...defaultStrategiesForMode(run.scope?.mode)];
  const set = new Set<StrategyId>(base);
  for (const task of run.tasks ?? []) {
    const resolved = strategyIdOf(task.strategy);
    if (resolved) set.add(resolved);
  }
  return STRATEGY_IDS.filter((id) => set.has(id));
}

/** 一个方向的方法论文本（纯数据；事实提供方在 `analysis/registry.ts` 里绑定）。 */
export interface StrategyText extends StrategyMeta {
  /** 这个方向的方法论：问什么、事实怎么用、什么算问题、严重度怎么判。 */
  skill: string;
}

/** 绑定好事实提供方的策略（`analysis/registry.ts` 的产物）。 */
export interface Strategy extends StrategyText {
  id: StrategyId;
  /** 客观事实的来源：宿主在分派前跑这些工具，把结果归档成证据再交到探针手上。 */
  facts: { id: string; label: string }[];
}
