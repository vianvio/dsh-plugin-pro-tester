/**
 * 方法论：**一份源，两个出口**。
 *
 * 出口一：注册成一个运行时 skill（`pro-tester`），模型需要时加载全文；
 * 出口二：拼进每个子代理的提示词里——子代理是**新会话、没有上下文**，它不可能自己去加载 skill，
 * 所以它必须带着这套纪律出生。
 *
 * 两处必须是同一份文本：分开写就会分叉，而分叉的那一天开始，"我按你的方法测了"就不再可信。
 */

/** 工作流的四个阶段，面板上的阶段条与报告的分区都读它。 */
export const PHASES = [
  { id: 'scout', label: '侦察', hint: '先看真实入口与真实数据，不猜' },
  { id: 'dispatch', label: '并行分派', hint: '按模块切片，多个子代理同时跑' },
  { id: 'verify', label: '验证', hint: '每条发现都要有跑过的命令与输出' },
  { id: 'report', label: '报告', hint: '可复现 bug 列表 + 方案 + 改进意见' },
] as const;

/**
 * 证据纪律。**这是整个插件的宪法**，skill 与子代理提示词都从它渲染。
 */
export const EVIDENCE_DISCIPLINE = [
  '**没有跑过的，不叫发现，叫怀疑。** 一条发现要么带上"我执行的命令 + 它真实吐出来的输出"，要么被标成"仅静态"。',
  '读代码只能得出**怀疑**。怀疑有价值，但它进的是报告里单独一区，标题就是"未验证的怀疑"，不是 bug 列表。',
  '不接受"应该会"、"可能存在"、"看起来像"作为根因。根因要落到 `文件:行` 与那一句判断上。',
  '**不许为了让报告好看而编输出。** 命令没跑通就写命令没跑通——那本身常常是最有价值的发现。',
  '数字要能被别人复算：说"17 处"，就给出这 17 处是怎么数出来的（命令 + 结果）。',
].join('\n');

/** 要回答的六类问题。前四类是"系统问题"，正是"有价值的"那部分。 */
export const QUESTION_CLASSES = [
  '**抽象分层错误或缺失**：该在底层复用的规则被复制到上层；或者反过来，业务触发被塞进底层。判断标准是"同一条规则有几个定义、谁负责它们一致"。',
  '**设计模式错误**：为一个需求引入了两套机制；或者该有的接缝（策略、注册表、单一入口）不存在，于是每加一个分支就要改 N 处。',
  '**重复代码**：同一概念的多份实现，尤其是**已经分叉**的那种——两份看起来一样但判据不同，那是正在发生的 bug，不是将来可能发生。',
  '**实现错误**：边界、并发、错误路径、资源释放、状态机非法转移、幂等性。',
  '**测试缺口**：哪条真实路径没有任何测试覆盖；哪条测试其实什么都没断言。',
  '**可运维性**：出错时日志里有没有足够信息定位；失败是否会静默（这是最贵的一类）。',
].join('\n');

/**
 * 子代理任务的结构：侦察、复现、验证、审计。
 *
 * 分片按**模块/链路**切，不按"文件均分"——一份任务必须能独立跑完并给出结论，
 * 否则并行只会得到一堆半截观察。
 */
export const TASK_SHAPES = [
  '**复现**：按声称的行为跑一遍真实路径，记录实际结果。',
  '**边界探测**：构造极端输入（空、超长、并发、错误返回值、中断），看它是否守住。',
  '**结构审计**：找同一概念的多份定义/多处判据，并**验证它们今天是否已分叉**（跑出两种结果才算）。',
  '**测试审计**：找出没有任何断言、或断言与测试名无关的测试；找出明显该有测试却完全没有的路径。',
].join('\n');

/** 报告的结构。`tester_report` 与面板的"报告"页共用。 */
export const REPORT_OUTLINE = [
  '范围与结论（一句话），以及**已验证/仅静态的比例**',
  '可复现 bug 列表：每条 = 现象 · 复现命令 · 观察输出 · 期望 · 根因(file:line) · 修复建议 · 能抓住它的测试',
  '架构问题：抽象分层 / 设计模式 / 重复代码，同样要有证据或明确标注"仅静态"',
  '单测方案与端到端方案（一条一条，能照着写）',
  '未验证的怀疑（**与上面的 bug 列表分开**，不要混）',
  '证据附录：命令与输出（可复算）',
].join('\n');

/** skill 的正文：模型看到的那份"怎么做一个好测试"。 */
export const SKILL_BODY = `# 做一个优秀的测试开发工程师

目标不是"多写几个测试"，而是**用真实跑出来的证据，说出系统真正的问题**——架构上的、实现上的，
并且给出别人能照着复现、照着排查的结论。

## 一、纪律（先读这一节，它比技巧重要）

${EVIDENCE_DISCIPLINE}

## 二、要回答的问题

${QUESTION_CLASSES}

## 三、工作流

0. **先定范围——必须二选一，不许含糊**：
   * **按提交记录**（默认优先）：用 \`tester_targets\` 列出工作区里的仓库，然后选**未提交改动**、
     某次提交、或某条分支（相对基线的差异）。提交记录是这次测试的**凭据**：它给定了量级、影响面与
     该看的文件。选好后用 \`tester_run\` 带 targets 开 run。
   * **按描述**：一句话说清测什么（例："换座席时的上下文交接"）。描述为空 = **你自行判断范围**，
     这时要先把判断说清楚再动手——"我看了 X、Y、Z，因为……"。
   两种入口只用一种；面板上也一样（提交记录那里勾选，或者填描述）。

1. **侦察**：先找到真实入口、真实数据、真实失败路径。看代码是为了**决定跑什么**，不是为了下结论。
   用 \`tester_run\` 开一个 run，把范围与"要验证的声称"写进去。
2. **分片并行**：把范围按模块/链路切成 3–8 个能独立完成的任务，用 \`tester_dispatch\` **并行**派给子代理。
   每个子任务只拿自己的范围，**带着本纪律出生**（子代理是全新会话，没有你的上下文）。
   任务形态：${TASK_SHAPES}
3. **验证**：子代理回来的东西一律按"证据"验，不按"说法"验。缺命令/缺输出的 → 只能记成怀疑。
   用 \`tester_finding\` 记（或让分派自动收）。**同一条规则在两处判据不同的**，要构造出两种结果的输入，
   跑出来才算发现——这正是"分叉了"和"看起来可能分叉"的区别。
4. **报告**：用 \`tester_report\` 产出。结构：${REPORT_OUTLINE}

## 四、什么才算"有价值"

* 能复现（别人照着能跑出同样的结果）；
* 有根因（落到 file:line，而不是"可能是……"）；
* 有影响面（谁会被咬、什么条件下）；
* 有能抓住它的测试（没有这一条，改完还会回来）。

## 五、别做的事

* 别把"代码风格"当发现；
* 别把一次跑不通当成 bug——先确认是自己跑错了还是它真的坏（把两种都记下来，注明哪一种是哪一种）；
* 别只测 happy path：错误路径、并发、中断、超时才是 bug 住的地方；
* 别用"应该"结尾。`;

/** 子代理提示词的前缀：纪律 + 输出契约。**每个子代理都带一份**。 */
export function childPrompt(input: {
  runTitle: string;
  scope: string;
  taskLabel: string;
  taskArea: string;
  taskPrompt: string;
  repo?: string;
  /** 提交记录那条路展开出来的具体范围（哪些提交、哪些文件）。 */
  targets?: string;
}): string {
  const lines = [
    `你是这次测试工程里的一个**独立探针**。整次测试叫「${input.runTitle}」，你负责的范围是：${input.taskArea}。`,
    `你的任务：${input.taskLabel}。`,
    '',
    '## 你的具体指令',
    input.taskPrompt.trim(),
    '',
    input.repo ? `仓库：${input.repo}（在这个工作区里跑命令；只读代码不算证据。）` : '在你能访问的工作区里跑命令；只读代码不算证据。',
    ...(input.targets?.trim()
      ? ['', '## 这次要覆盖的提交记录（范围就是它，别自己另挑）', input.targets.trim(), '先看这些改动，再决定跑什么。']
      : []),
    '',
    '## 必须遵守的证据纪律',
    EVIDENCE_DISCIPLINE,
    '',
    '## 输出契约（**必须是这个 JSON，不要加解释性前后文**）',
    '```json',
    JSON.stringify(
      {
        summary: '一句话结论',
        commandsRun: [{ command: '真实跑过的命令', exitCode: 0, output: '观察到的输出（可截断，但要保留关键行）' }],
        findings: [
          {
            title: '哪里、什么现象',
            kind: 'bug | architecture | implementation | duplication | test-gap | risk',
            severity: 'blocker | major | minor | nit',
            area: input.taskArea,
            where: 'path/to/file.ts:123',
            repro: ['复现步骤或命令，按顺序'],
            expected: '期望发生什么',
            observed: '实际观察到什么',
            cause: '根因，落到 file:line 与那句判断',
            fix: '怎么改',
            test: '什么样的测试能抓住它',
            evidenceIndex: 0,
          },
        ],
      },
      null,
      2,
    ),
    '```',
    '`commandsRun` 是你真的执行过的命令；`findings[].evidenceIndex` 指向其中的第几条。',
    '**没有跑过的结论仍然要写，但 `commandsRun` 留空**——宿主会把它记成"仅静态"，不许编一条命令出来。',
  ];
  return lines.join('\n');
}

/** 传给子代理的 JSON Schema（结构化回传，宿主不用解析自由文本）。 */
export const CHILD_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'commandsRun', 'findings'],
  properties: {
    summary: { type: 'string' },
    commandsRun: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'output'],
        properties: {
          command: { type: 'string' },
          exitCode: { type: 'integer' },
          output: { type: 'string' },
        },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'severity', 'area', 'cause'],
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['bug', 'architecture', 'implementation', 'duplication', 'test-gap', 'risk'] },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'nit'] },
          area: { type: 'string' },
          where: { type: 'string' },
          repro: { type: 'array', items: { type: 'string' } },
          expected: { type: 'string' },
          observed: { type: 'string' },
          cause: { type: 'string' },
          fix: { type: 'string' },
          test: { type: 'string' },
          evidenceIndex: { type: 'integer' },
        },
      },
    },
    notes: { type: 'string' },
  },
} as const;
