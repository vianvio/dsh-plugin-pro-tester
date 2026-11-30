/**
 * 子代理的提示词与输出契约。
 *
 * 为什么提示词要带上整份纪律：子代理是**全新会话**，没有父会话的上下文，也不可能自己去加载
 * skill。它必须带着纪律出生——否则它会像任何一次普通的代码阅读一样，写出一堆"可能有风险"。
 *
 * 这也是方法论"一份源、两个出口"的第二个出口：正文在 `method/skill.ts`，这里只是把它
 * 拼进提示词。两处共用同一个字符串，因此不会分叉。
 */
import { CASE_CODE_EXAMPLE, CASE_SCHEMA, COMMANDS_SCHEMA, JSON_DELIVERY_DISCIPLINE, resultFileContract, RESULT_FILE_UNAVAILABLE } from './schema.js';
import { FINDING_KINDS, SEVERITIES } from '../domain/types.js';
import { MAX_FILE_BYTES } from '../analysis/fs.js';
import { EVIDENCE_DISCIPLINE } from '../method/skill.js';

/** 上限的人话写法（`analysis/fs.ts` 是它唯一的家——提示词里不许再写一个数）。 */
const MAX_FILE_MB = MAX_FILE_BYTES / 1048576;

export function childPrompt(
  input: {
  runTitle: string;
  scope: string;
  taskLabel: string;
  taskArea: string;
  taskPrompt: string;
  repo?: string;
  /** 提交记录那条路展开出来的具体范围（哪些提交、哪些文件）。 */
  targets?: string;
  /** 这次要验证的声称（系统**说**它做了什么）——实现错误方向靠它选目标。 */
  claim?: string;
  /** 这个探针用的分析策略：方向名 + 该方向的方法论（`method/strategies.ts`）。 */
  strategy?: { label: string; skill: string };
    /** 宿主采集好的客观事实（命令 + 输出），是参考信息而不是结论。 */
    facts?: string;
  },
  /**
   * 「时效性核对」那一段的正文（`method/freshness.ts` 的 `webCheckRecipe` 的产物）。
   *
   * **由调用方传进来，不在这里解析**（真发现）：从前这个文件在模块顶层算它
   * （`webCheckRecipe(resolveWebScripts())`），于是"import 这个模块"就等于"去碰文件系统"——
   * 测试、面板、任何一处加载都会读盘，而且进程内改了环境变量也不生效（模块只求值一次）。
   * 现在这里是纯函数：解析发生在分派那一刻的宿主侧（`host/install.ts` 注入，见 `dispatch/seam.ts`）。
   */
  webRecipe: string,
  /**
   * 「交回之前先自校」那段正文（`method/contract-check.ts` 渲染、宿主解析路径，见 `pool.ts`）。
   * 不给就退化成"没有校验器、请手检"——这一步不能因为"宿主没注入"就从提示词里消失。
   */
  contractCheck: string,
  /**
   * 这次结果的**交付路径**（`dispatch/self-check.ts` 给出的唯一那份判据）。
   *
   * 为什么必须由调用方交进来：交付已经改成"正文写文件、`structured_output` 只回路径"
   * （见 `dispatch/schema.ts` 的 `RESULT_FILE_CONTRACT`），正文里没有路径就等于没有交付方式。
   * 从前这个路径只以"草稿"的身份出现在自校那一段里，宿主要读结果还得**从提示词正文里正则捞**——
   * 现在这条路是权威的，路径就明确地传进来（同一个任务两条提示词路径拿到的是同一条）。
   */
  resultPath: string,
): string {
  const lines = [
    `你是这次测试里的一个**独立探针**。整次测试叫「${input.runTitle}」，你负责的范围是：${input.taskArea}。`,
    `你的任务：${input.taskLabel}。`,
    '',
    '## 你的具体指令',
    input.taskPrompt.trim(),
    '',
    input.repo ? `仓库：${input.repo}（在这个工作区里跑命令；只读代码不算证据。）` : '在你能访问的工作区里跑命令；只读代码不算证据。',
    '',
    // 读取边界放在**最前面**（在"这次要覆盖什么"之前）：它约束的是后面所有动作，读到得越早越管用。
    // 上限那个数从 `analysis/fs.ts` 引过来，**不在这里另写一个**——同一个判据写两处，迟早会分叉。
    '## 读取边界与临时文件隔离（硬性约束，不是"不推荐"）',
    `**超过 ${MAX_FILE_MB} MB 的文件一律不要读**：不要整份读、不要 cat、不要对数据目录做无界 grep。`,
    '**探针临时脚本只许写进 `.pro-tester/tmp/`**：严禁在 `.pro-tester/` 根目录或自建散落目录（如 `probe*/`、`case/`、`bench/`）写文件，也不要在探测阶段直接改动 `.pro-tester/cases/` 正式套件（整合与修改在「开始修复」阶段完成）。',
    '探针与宿主**在同一个进程里**——整份读进来，那个文件就进了同一个堆；几个大文件就能把它打满，',
    '那一刻在飞的所有探针一起作废。要在里面找东西就用有界的方式（head -c、grep -m、SQL 只取需要的行），',
    '并把命令写进 commandsRun。文本源文件照常读：这条只管**体量**，不管类型。',
    '',
    '## 执行节奏与收敛（先保交付，严防超时白跑）',
    '- **先看宿主采集的客观事实，锁定 3–6 个最高价值疑点深挖**：不要对大范围里的上百个文件逐一地毯式通读。',
    '- **合并命令与读取**：一次 shell 命令可用 `&&` / `;` 合并多条只读检查或验证，避免拆成上百轮零碎工具调用（桥接模型每条工具都要单独往返）。',
    '- **及时写文件收口**：核心疑点验证完毕（建议控制在 25–40 次工具调用内，聚焦高价值真问题）就立刻把结果写入交付文件、跑校验器并调 `structured_output` 收尾——宁可稳稳交回 3–5 条扎实的已验证发现，也不要无限深挖直到超时颗粒无收。',
    ...(input.targets?.trim()
      ? ['', '## 这次要覆盖的提交记录（范围就是它，别自己另挑）', input.targets.trim(), '先看这些改动，再决定跑什么。']
      : []),
    ...(input.claim?.trim() ? ['', `## 这次要验证的声称：${input.claim.trim()}`, '把这条声称改写成一条可执行的断言，再去跑它。'] : []),
    ...(input.strategy
      ? ['', `## 你的分析策略：${input.strategy.label}`, input.strategy.skill, '', '先按策略把事实读透，再下结论；**事实是参考信息，不是结论**——要引用它，也要指出它照不出来的部分。']
      : []),
    ...(input.facts?.trim()
      ? ['', '## 宿主已经采集的客观事实（命令 + 真实输出；可以直接引用，也可以自己再跑命令验证）', input.facts.trim()]
      : []),
    '',
    '## 时效性核对（怎么搜；**每个方向都用得上**，不只是性能）',
    webRecipe,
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
            kind: FINDING_KINDS.join(' | '),
            severity: SEVERITIES.join(' | '),
            area: input.taskArea,
            where: 'path/to/file.ts:123',
            repro: ['复现步骤或命令，按顺序'],
            expected: '期望发生什么',
            observed: '实际观察到什么',
            cause: '根因，落到 file:line 与那句判断',
            fix: '怎么改',
            test: '什么样的测试能抓住它（一句话）',
            case: {
              code: CASE_CODE_EXAMPLE,
              target: '.pro-tester/tmp/<runId>/<发现 id>.test.mjs（不给 target 就用这个默认落点；必须落在 .pro-tester/ 内，要 import 仓库的 TS 源码就落到 .ts 并给 command）',
              command: 'node --test --test-timeout=30000 <target>（.ts/.tsx → node --import tsx --test --test-timeout=30000 <target>；用仓库自己的 runner 就显式给）',
            },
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
    '`findings[].case` 是**这段现象的用例**（能写就给；见上面证据纪律里的「用用例证明」）：宿主会把它落盘真跑、输出按证据归档，',
    '以后复查时照着它能再看见一次。写不出用例的（纯结构判断）省略 `case`，并在 `test` 里说清为什么。',
    '',
    // **交付契约就写在输出契约的紧后面**：位置就是纪律——先看到"结果长什么样"，再看到"它怎么回来"。
    // 没有交付路径时说清"这一台没有这条路"，而不是留一个空路径让它猜。
    resultPath.trim() ? resultFileContract('probe', resultPath) : RESULT_FILE_UNAVAILABLE,
    '',
    // 交回纪律（真事故：一个没转义的双引号让整轮探针白跑）。
    JSON_DELIVERY_DISCIPLINE,
    '',
    // **自校那一步写在这里**：它必须在"交回"之前读到，位置比说得多重要。
    contractCheck,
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
    /**
     * 结果写在哪（相对路径按子代理的工作区算）。**首选交付方式就是它**：正文留在文件里，
     * 参数只回路径——`structured_output` 的参数越小，转义事故越少（见 `schema.ts` 的 `RESULT_FILE_CONTRACT`）。
     * 宿主按它先去读文件，读到了就以文件为准（`dispatch/worker.ts`）。
     */
    resultFile: { type: 'string' },
    commandsRun: COMMANDS_SCHEMA,
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'severity', 'area', 'cause'],
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: [...FINDING_KINDS] },
          severity: { type: 'string', enum: [...SEVERITIES] },
          area: { type: 'string' },
          where: { type: 'string' },
          repro: { type: 'array', items: { type: 'string' } },
          expected: { type: 'string' },
          observed: { type: 'string' },
          cause: { type: 'string' },
          fix: { type: 'string' },
          test: { type: 'string' },
          case: CASE_SCHEMA,
          evidenceIndex: { type: 'integer' },
        },
      },
    },
    notes: { type: 'string' },
  },
} as const;
