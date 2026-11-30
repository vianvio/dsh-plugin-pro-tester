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
 * 用例三个字段的**说明文本**：探针的 JSON Schema 与 `tester_finding` 的 case 读的是同一份。
 *
 * 为什么必须是同一份（真发现）：从前这三句话在多处各写一遍，而且已经漂了——schema 那边什么也不说明，
 * 工具那边说"不给就落到 `.pro-tester/<发现 id>.test.mjs`"。于是**模型从两条路读到的东西不一样**。
 * 用例的落点/命令决定了它能不能跑，这种差异必须在源头就消掉。
 */
export const CASE_FIELD_DOC = {
  code: '测试用例代码（node:test 风格：import + test(...) + 断言）。**不是描述**——它要能真跑起来。',
  target:
    '落到哪个文件（相对仓库根，须在 .pro-tester/ 内）。不给就落到 .pro-tester/tmp/<runId>/<这条发现的 id>.test.mjs（纯 JS，node 自带 --test 即可跑）。',
  command:
    '跑它的命令。不给用默认：.mjs/.js → node --test --test-timeout=30000 <target>；.ts/.tsx → node --import tsx --test --test-timeout=30000 <target>。要用仓库自己的 runner（vitest/pnpm test…）或 import 仓库的 TS 源码，就显式给。',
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
 * `case.code` 的**示例**（一段带断言的 node:test）。
 *
 * 为什么提取出来：同一段示例从前在探针提示词里逐字写了一遍，而提示词是模型唯一照着抄的形状——
 * 示例与 schema 字段一旦分叉，模型就会写出跑不了的用例。这里是它唯一的家。
 */
export const CASE_CODE_EXAMPLE =
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\n// 断言**正确行为**：这段跑失败 = 现象被抓住\ntest('这条路径应该怎样', () => { assert.equal(真实结果, 期望结果); });";

/**
 * 「结果写文件、宿主去读」这条交付契约的正文：探针与复核两条提示词读的是**同一份**。
 *
 * ## 为什么必须有它（真事故，2026-10-14）
 *
 * 从前结果的唯一交付通道是 `structured_output`：整份 JSON 作为一个**工具调用的 `arguments`**
 * 一次交回。而子代理在这之前刚刚**按要求做了自校**——把结果写成文件、跑校验器到 `OK`、把
 * `case.code` 逐条落盘真跑。然后它要把那份文件**重新打成一次工具调用参数**。
 *
 * 真事故：probe-2 跑了 55 步 / 83 条命令，`validate.mjs` 明确 `OK`（exit 0），交回时 32,605 字节的
 * 参数在 **char 12842** 处 JSON 非法——一个正则字符串里的 `\\|` 多吐了一个反斜杠。DeepSeek 侧
 * `JSON.parse(arguments)` 失败 → `MALFORMED_RESPONSE` → 工具调用根本没成立 → 整轮 8 分钟白跑。
 *
 * 关键不是"它没校验"，而是**校验对象与交付对象不是同一份东西**：校验器看的是磁盘上的文件，
 * 宿主看的是模型重新生成的那份参数。中间夹着一次 300+ 处转义的手工转写，每次交付都是一次押注。
 *
 * 所以交付本身也走文件：**正文写在文件里（校验的就是它），工具调用只回一个路径**。
 * 那个参数只有几十字节，没有中文引号、没有正则、没有反斜杠——转写这一层直接消失。
 */
export const RESULT_FILE_CONTRACT = [
  '## 结果交回（**写文件优先；这一步定这次跑得算不算数**）',
  '1. 把最终 JSON（就是上面那个契约的**全部内容**）写成文件：`{resultPath}`（目录不存在就先 `mkdir -p`）；',
  '2. 用 JSON 校准工具把它校到 **exit 0**（见下面「交回之前」那一段）；',
  '3. 最后调一次 `structured_output`，**不要把完整正文塞进参数**——只填 `resultFile` 与满足 schema 校验的极简必填占位：',
  '',
  '```json',
  '{ "resultFile": "{resultPath}", "summary": "一句话结论", "commandsRun": [], "findings": [] }',
  '```',
  '',
  '宿主会**直接读取 `{resultPath}` 里的完整正文**作为权威结果（参数里的 `commandsRun` / `findings` 留空数组即可，避免 30 KB 大参数转义翻车）。',
  '路径按**逐字**给的那条写（相对路径按你的工作区算）。',
  '只有在**实在写不了文件**（没有写权限之类）时，才退而把完整 JSON 放进 `structured_output` 的参数，',
  '并在 `notes` 里如实说明为什么写不了文件。',
].join('\n');

/** 按任务类型（探针 / 复核）渲染文件交付契约：保证示例参数一次通过对应 schema 的必填校验。 */
export function resultFileContract(kind: 'probe' | 'check', resultPath: string, findingId?: string): string {
  if (kind === 'probe') return RESULT_FILE_CONTRACT.replaceAll('{resultPath}', resultPath);
  const id = findingId || 'f_xxx';
  return [
    '## 结果交回（**写文件优先；这一步定这次跑得算不算数**）',
    `1. 把最终 JSON（就是上面那个复核契约的**全部内容**）写成文件：\`${resultPath}\`（目录不存在就先 \`mkdir -p\`）；`,
    '2. 用 JSON 校准工具把它校到 **exit 0**（见下面「交回之前」那一段）；',
    '3. 最后调一次 `structured_output`，**不要把完整正文塞进参数**——只填 `resultFile` 与满足复核 schema 的极简必填占位：',
    '',
    '```json',
    `{ "resultFile": "${resultPath}", "findingId": "${id}", "status": "fixed | unfixed | unclear | obsolete", "commandsRun": [] }`,
    '```',
    '',
    `宿主会**直接读取 \`${resultPath}\` 里的完整正文**作为权威结果（\`commandsRun\` 留空数组即可，\`status\` 填你的最终结论）。`,
    '只有在**实在写不了文件**时，才退而把完整 JSON 放进 `structured_output` 的参数。',
  ].join('\n');
}

/**
 * 没有交付路径时的退路（宿主的契约渲染器没被注入时会出现：那支正文里没有路径）。
 *
 * **不能安静地不提**：模型会以为"文件那条路照旧"，于是写不出文件、也不声明路径，宿主两头都读不到。
 * 这一段的处置与 `contractCheckRecipe` 的无路径分支同一条：如实说清"没有这条路"，并给出现在唯一可行的交回方式。
 */
export const RESULT_FILE_UNAVAILABLE = [
  '## 结果交回（这一台宿主没有交付文件那条路）',
  '把最终 JSON 直接放进 `structured_output` 的参数里交回（上面的契约就是它的形状）。',
].join('\n');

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
  '- 结论**写在结果文件里**（上面那条契约），`structured_output` 参数只填 `resultFile` 与最小必填占位字段——正文不进工具参数，就没有"再打一遍、再赌一次转义"这一步。',
  '- 真要退而把 JSON 放进 `structured_output` 参数：必须是**合法 JSON**，别在前后加解释性文字。',
  '- 字符串内部**不要出现没转义的 ASCII 双引号 `"`**：中文引号用 「」，需要强调用 **；代码里的 `"` 必须写成 `\\"`。',
  '- 代码/命令里的换行写成 `\\n`（反斜杠 + n），不要真的换行；反斜杠写成 `\\\\`。',
  // 真事故：30 条检索命令里 18 条被写成 `…/skills/…`、`<包名>/skills/…`、"… 的 web-info-search/search.sh"——
  // 报告里谁都照着跑不起来，而"能照着复现"正是证据的硬要求。
  '- **命令逐字粘贴**：跑的是什么就写什么（含完整路径与参数），不许写 `…`、`...`、`<包名>`、中文转述。缩写的命令等于没有证据。',
  '- 每个字段都**短**：`cause` / `fix` / `test` / `observed` 各控制在 300 字以内，`case.code` 控制在 30 行以内。',
  '  长内容不是不能写，而是**别塞进这一份 JSON**——写进报告/文件里，JSON 里只留结论与落点。',
  '- 交回前自己扫一遍：`{` / `}`、`[` / `]` 配平，最后一个 `}` 关掉整个对象。',
].join('\n');

