/**
 * 「交回之前先自己校一遍」那段正文——探针与复核的提示词都读这一份。
 *
 * ## 为什么要让**子代理**自己校
 *
 * 结构化结果是靠一次工具调用（`structured_output`）交回的：整份 JSON 作为一个 `arguments` 字符串
 * 回去。这条路只要有一个**没转义的 ASCII 双引号**就整段废掉：provider 侧 `JSON.parse` 失败 →
 * `MALFORMED_RESPONSE` → 工具调用根本没成立，宿主既拿不到结果也拿不到文本。真事故（2026-10-12）：
 * 一个性能探针跑了 80 步 / 100 条命令、6 分钟，最后 23 KB 的 JSON 里 `"没改就不写"的短路`
 * 这一处引号没转义，整轮白跑。
 *
 * 宿主的补救只能是"整轮重跑"（它拿不到那段内容，没法只让你补交一次）。而**子代理自己**校是廉价的：
 * 上下文还在、跑过的命令还在，把结果写成文件、校一遍、看违规、改、再校——这是"重新打字"。
 * 所以这一段的位置很关键：写在**交回那一步之前**的提示词里，并把校验器的**绝对路径**交给它
 * （路径由宿主解析：插件可能装在 profile 的 `node_modules` 下走产物、也可能在仓库里走源码，
 * 见 `analysis/json-contract.ts`）。
 *
 * ## 两条边界
 *
 * * **草稿文件只是给自己校的**：交回那条路不变（还是 `structured_output`），宿主不读这个文件；
 * * 校验器找不到时**不许假装校过**：明说"这台机器上没有校验器"，并给出一个手检清单。
 */
/** 两种契约：探针（发现）与复核（结论）。**定义在这里**，dispatch 层从这里取——
 * `method/` 是纯文本层（不许 import 任何东西），所以类型只能自己声明（与 `freshness.ts` 同一做法）。 */
export type ContractKind = 'probe' | 'check';

export interface ContractCheckInput {
  /** 这次的结果先写到这里（绝对路径优先；相对路径按探针自己的工作区算）。 */
  resultPath: string;
  kind: ContractKind;
  /** 校验器脚本的绝对路径（宿主解析；找不到就是 undefined）。 */
  validator?: string;
  /** 这次该对着哪份 schema 校（宿主解析；找不到就是 undefined）。 */
  schema?: string;
}

/**
 * 渲染这一段。**没有路径时也给一段**（说清"没有校验器、请手检"）——安静地不写，模型就不知道
 * 有这回事，而它恰恰是"整轮别白跑"的那一步。
 */
export function contractCheckRecipe(input: ContractCheckInput): string {
  const what = input.kind === 'check' ? '复核结果' : '发现清单';
  const head = [
    '## 交回之前：先用 JSON 校准工具校一遍（**这一步能省掉整轮白跑**）',
    `把这次的${what}先写成文件：\`${input.resultPath}\`（目录不存在就先 \`mkdir -p\` 建出来）。`,
  ];
  if (!input.validator || !input.schema) {
    return [
      ...head,
      '这台机器上**没找到**随插件发布的契约校验器（`skills/json-contract/validate.mjs`）与 schema，',
      '所以这次没有工具可跑——请**自己**把 JSON 过一遍，并在 `notes` 里如实写一句"未做契约自校"：',
      '- 字符串里不能有没转义的 ASCII 双引号（中文引号用 「」，需要强调用 **）；',
      '- 代码/命令里的换行要写成 `\\n`，反斜杠要写成 `\\\\`；',
      '- `{` / `}`、`[` / `]` 配平，最后一个 `}` 关掉整个对象。',
      '',
      '（草稿文件仍然写下来：交回失败时它是唯一能复查的东西。）',
    ].join('\n');
  }
  return [
    ...head,
    '然后跑这条命令（**它只读文件，不改任何东西**）：',
    '',
    '```sh',
    `node "${input.validator}" "${input.resultPath}" --schema "${input.schema}"`,
    '```',
    '',
    '- **退出码 0**（打印 `OK`）：通过 → 再调一次 `structured_output` 触发交付（参数按上面「结果交回」填 `resultFile` 与最小必填占位即可，**不要**把完整正文再抄进工具参数）；',
    '- **退出码 1**：**你的结果**有问题——它会逐条列出 JSON 路径（例如 `result.findings[0].cause 是必填的`），',
    '  或者直接告诉你"不是合法 JSON"（多半是字符串里有没转义的双引号）并指出位置。**改文件 → 再跑 → 直到 0**；',
    '- **退出码 2**：用法或 schema 的问题（路径写错、少了参数）——那不是你的结果错，按提示改命令重跑。',
    '',
    '**这份文件就是权威交付物**：宿主会直接读取它；校过再调 `structured_output`，交回之后就别再改这个文件了。',
  ].join('\n');
}
