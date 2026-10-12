/**
 * 「时效性核对**怎么做**」：把"这台机器上真能跑的命令"渲染成探针提示词里的一段。
 *
 * 规则（要带来源、不许编"业界共识"、检索不替代实测）在 `method/skill.ts` 的 `FRESHNESS_DISCIPLINE`
 * 里，随证据纪律进 skill 正文与每个探针的提示词；**这里补的是动作**——探针是全新会话，只告诉它
 * "要按当前版本核对"，它会卡在"我没有联网工具"。
 *
 * ## 为什么给脚本，而不是只写"用 web_search / web_fetch"
 *
 * 桌面宿主里根本没有这两个工具：`@deepseek-ai/dsh-tools` 只有**提到**它们的类型文档、没有实现，
 * desktop profile 装的插件里也没有联网插件。探针手里只有 bash。于是历史 run 的证据里 0 次联网检索
 * ——每个 performance 探针都走了"没有这类工具就如实写未核对"那个分支，"核对最佳实践"这一步名存实亡
 * （时效性核对本该是它的第二步）。脚本随插件走，探针 `bash` 一跑就有结果，而**检索命令本身也就成了
 * `commandsRun` 里的一条证据**：报告的证据附录里因此看得到"这句话的依据是哪次检索"。
 *
 * ## 为什么路径不在这里解析
 *
 * `method/` 层是**纯文本层**（架构守卫：`method` 不许 import 任何东西，客户端半的面板也 import 它）。
 * 读盘解析脚本路径的是 `analysis/web-scripts.ts`（`analysis` 层允许 `node:`，且 `dispatch` 可以依赖
 * 它），本文件只把解析结果拼成文字。
 */

/** 脚本从哪来（进提示词，让探针知道这条命令是谁给的；**只有这两个来源**——见 `analysis/web-scripts.ts`）。 */
export type WebScriptSource = 'env' | 'bundled';

export interface WebScript {
  path: string;
  source: WebScriptSource;
}

export interface WebScripts {
  search?: WebScript;
  read?: WebScript;
}

/**
 * 探针提示词里的「怎么搜」：**分派时就把命令定下来**，因为它手里的工具那时就定了。
 *
 * 两个都找不到时不写"用 web_search 试试"这种它做不到的话，直接写"没有可用的联网工具，未核对"——
 * 与证据纪律同一份诚实：**"没核对"是结论的一部分，编一条来源才是事故。**
 */
export function webCheckRecipe(scripts: WebScripts): string {
  const lines: string[] = ['**先看你手边有没有 `web_search` / `web_fetch` 这类联网工具**；有就直接用。'];
  const missing: string[] = [];

  if (scripts.search || scripts.read) {
    lines.push('没有就用插件自带的检索脚本（你有 bash，直接跑；`--count` 默认 5，别把上下文塞满）：');
    if (scripts.search) {
      lines.push(
        `- 检索：\`bash "${scripts.search.path}" "查询词" --count 5\`（引擎 \`--engine Generic|LiteAdvanced|GenericAdvanced|Deep\`，时间过滤 \`--timeRange OneDay|OneWeek|OneMonth|OneYear\`）`,
      );
    } else {
      missing.push('检索脚本');
    }
    if (scripts.read) {
      lines.push(`- 读整页（检索结果只有摘要时用）：\`bash "${scripts.read.path}" "<url>"\``);
    } else {
      missing.push('读页脚本');
    }
    lines.push(
      '脚本走的是阿里云 IQS：**只发技术问题**（例如 `node --import tsx 与 --require tsx 的区别`），不要贴仓库里的代码、密钥、内部命名。',
      '**命令要逐字粘贴**（完整路径 + 参数，不许 `…`/`<包名>`/中文转述）：缩写的命令别人跑不起来，报告里会被标成"不可复跑"。',
      '脚本在 `commandsRun` 里是一条**真跑过的命令**——把它的输出、结论与来源一起写进发现，报告的证据附录里因此看得到"这句话的依据是哪次检索"。',
    );
    if (missing.length) lines.push(`（宿主在这台机器上没有找到：${missing.join('、')}；缺哪一步就如实说缺哪一步。）`);
  } else {
    lines.push(
      '**宿主在分派时既没找到 web 工具、也没找到检索脚本**——那就如实写"本机没有可用的联网工具，未核对"，按第一性原理论证（复杂度、IO 次数、内存占用），不要编"业界共识"。',
    );
  }

  lines.push('检索失败（没网、额度用光、脚本不在）也要如实写：**"未核对"是结论的一部分，不丢人；编一条来源才是事故。**');
  return lines.join('\n');
}
