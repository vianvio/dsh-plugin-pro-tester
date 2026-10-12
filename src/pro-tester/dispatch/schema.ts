/**
 * 子代理"真的跑过的命令"的 JSON Schema 片段：探针与复核两条契约共用一份。
 *
 * 从前这 12 行在两个文件里逐字各写一遍——命令记录是**证据纪律的入口**（宿主靠它归档证据、
 * 靠 `evidenceIndex` 指过来），两处一旦漂开，其中一条路的发现就会被记成"仅静态"。
 */
export const COMMANDS_SCHEMA = {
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
} as const;

/**
 * 一条发现的**可执行用例**的 JSON Schema 片段：探针与工具（`tester_finding`）两条契约共用一份。
 *
 * 为什么单列出来：真反馈——"每一个方向都应该尽可能写出测试用例，而不只是描述，用真实的用例证明
 * 问题确实存在"。用例的形状（代码 + 落点 + 命令）只有一种写法，探针回传与工具写入必须逐字一致，
 * 否则宿主收下来的东西会一半能跑一半跑不了。
 */
/**
 * 用例三个字段的**说明文本**：探针的 JSON Schema 与两个工具（`tester_finding` 的 case、
 * `tester_plan` 的每一条）读的是同一份。
 *
 * 为什么必须是同一份（真发现）：从前这三句话在 `dispatch/schema.ts`、`tools/finding.ts`、
 * `tools/plan.ts` 各写一遍，而且已经漂了——schema 那边什么也不说明，两个工具那边说"不给就落到
 * `.pro-tester/<发现 id>.test.mjs`"。于是**模型从两条路读到的东西不一样**：走探针那条路不知道
 * 有默认落点，走工具那条路知道。用例的落点/命令决定了它能不能跑，这种差异必须在源头就消掉。
 */
export const CASE_FIELD_DOC = {
  code: '测试用例代码（node:test 风格：import + test(...) + 断言）。**不是描述**——它要能真跑起来。',
  target:
    '落到哪个文件（相对仓库根）。不给就落到 .pro-tester/<这条发现的 id>.test.mjs（纯 JS，node 自带 --test 即可跑）。',
  command:
    '跑它的命令。不给用默认：.mjs/.js → node --test <target>；.ts/.tsx → node --import tsx --test <target>。要用仓库自己的 runner（vitest/pnpm test…）或 import 仓库的 TS 源码，就显式给。',
} as const;

export const CASE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['code'],
  properties: {
    code: { type: 'string', description: CASE_FIELD_DOC.code },
    target: { type: 'string', description: CASE_FIELD_DOC.target },
    command: { type: 'string', description: CASE_FIELD_DOC.command },
  },
} as const;

/**
 * 「交回 JSON 的纪律」：探针与复核的提示词、以及重试时的修复提示词读的是**同一份**。
 *
 * ## 为什么必须有这一段（真事故，2026-10-12）
 *
 * 探针的结构化结果是由宿主注册的 `structured_output` 收的：整份结论要作为一个**工具调用的
 * `arguments` 字符串**一次交回。那次一个性能探针跑了 80 步、100 条命令，最后交回 23 KB 的 JSON——
 * 其中一句话里有一个**没转义的 ASCII 双引号**（`"没改就不写"的短路挡不住`）。DeepSeek 侧
 * `JSON.parse(arguments)` 失败，整条流以 `MALFORMED_RESPONSE`（"tool input is invalid JSON"）结束：
 * **工具调用根本没成立**，所以宿主拿不到 structured、也拿不到文本，那一轮 6 分钟的活只剩一句
 * "探针没有按契约回结构化结果"。它不是"JSON 结构不稳定"，是**一段字符串没转义**。
 *
 * 三条纪律按重要性排：字符串里的双引号、代码里的换行、字段别写成论文。
 * 长度没有用 schema 表达（宿主支持的 JSON Schema 子集里没有 `maxLength`），所以只能写在正文里。
 */
export const JSON_DELIVERY_DISCIPLINE = [
  '## 交回 JSON 的纪律（**整轮白跑最常见的原因**）',
  '- 结论只在**最后一次** `structured_output` 调用里交回：参数必须是**合法 JSON**，别在前后加解释性文字。',
  '- 字符串内部**不要出现没转义的 ASCII 双引号 `"`**：中文引号用 「」，需要强调用 **；代码里的 `"` 必须写成 `\\"`。',
  '- 代码/命令里的换行写成 `\\n`（反斜杠 + n），不要真的换行；反斜杠写成 `\\\\`。',
  // 真事故：30 条检索命令里 18 条被写成 `…/skills/…`、`<包名>/skills/…`、"… 的 web-info-search/search.sh"——
  // 报告里谁都照着跑不起来，而"能照着复现"正是证据的硬要求。
  '- **命令逐字粘贴**：跑的是什么就写什么（含完整路径与参数），不许写 `…`、`...`、`<包名>`、中文转述。缩写的命令等于没有证据。',
  '- 每个字段都**短**：`cause` / `fix` / `test` / `observed` 各控制在 300 字以内，`case.code` 控制在 30 行以内。',
  '  长内容不是不能写，而是**别塞进这一份 JSON**——写进报告/文件里，JSON 里只留结论与落点。',
  '- 交回前自己扫一遍：`{` / `}`、`[` / `]` 配平，最后一个 `}` 关掉整个对象。',
].join('\n');

