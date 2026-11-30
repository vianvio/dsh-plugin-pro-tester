/**
 * 「这次结果写哪」——**交付路径**的判据（纯函数，一行磁盘都不碰）。
 *
 * ## 为什么要有这一层
 *
 * 结果的交付从前只有一条通道：`structured_output` 的参数里带着整份 JSON。真事故（2026-10-14）：
 * 探针把结果写进文件、跑校验器到 `OK`、用例逐条真跑过，最后交回时 32 KB 的参数里一处转义写错，
 * `JSON.parse(arguments)` 失败 → `MALFORMED_RESPONSE` → 工具调用根本没成立，整轮 8 分钟白跑。
 * 病灶是**校验对象与交付对象不是同一份东西**：校验器看磁盘，宿主看模型重新生成的那份参数。
 *
 * 现在交付也走文件（`dispatch/schema.ts` 的 `RESULT_FILE_CONTRACT`）：正文留在文件里，工具参数只回路径。
 * 那么"路径是不是我们要的那条"就成了新的要害——**探针可以声称任何路径**，而宿主读盘这件事不能靠信任：
 * 它必须落在 `.pro-tester/results/<这次 run>/` 里面。
 *
 * 三条判据都在这一个文件里（提取 / 认它 / 从文本里捞），所以路径规则的改动只可能改一处。
 */

/** 宿主真正会读的交付文件：`…/.pro-tester/results/<run id>/<probe-N.json>`。 */
export interface ResultPathParts {
  /** 正文里那一段**原文**（可能带 `./` 或绝对前缀）：调用方拿它去读盘，不要再自己拼一条。 */
  raw: string;
  /** `.pro-tester/results/` 与文件名之间的那段（判据：必须就是这次的 run id）。 */
  scope: string;
  file: string;
}

/**
 * 从任意一段文本（子代理声明的路径 / 契约正文）里认出交付路径。
 *
 * 判据（缺一条就 `undefined`）：
 *
 * 1. **相对路径要以 `.pro-tester/results/` 开头、绝对路径要在某个 `/` 之后**——否则
 *    `grep 'x.pro-tester/results/…'` 这种命令也会被当成一条路径；
 * 2. **`scope` 与 `file` 都得是一段普通名字**：非空、不是 `.` / `..`（`…/results/../etc/passwd`
 *    必须在这里就被拒掉，而不是等读盘那一步）；
 * 3. 取**第一处**命中：契约正文里路径就在正文最前面，而后面还跟着命令与示例路径。
 */
export function resultPathOf(text: string | undefined): ResultPathParts | undefined {
  if (!text) return undefined;
  // 注意：marker **不带前导斜杠**——`contractCheckRecipe` 里相对路径（`.pro-tester/results/…`）
  // 与绝对路径（`/repo/.pro-tester/results/…`）都出现过，带上斜杠会把相对那种整个漏掉。
  const marker = '.pro-tester/results/';
  const end = text.indexOf(marker);
  if (end < 0) return undefined;
  // 往前找 token 的起点：上一个分隔符（空白/引号/括号/逗号/分号/冒号）之后就是路径的开头。
  // 这样 `<repo>/.pro-tester/results/…` 的 `repo` 前缀不会被截掉（截掉就等于换了另一条路径）。
  const seps = ['\n', '\t', ' ', '`', '"', "'", '(', ')', '<', '>', '[', ']', ',', ';', '：', '，'];
  const start = Math.max(0, ...seps.map((sep) => text.lastIndexOf(sep, end - 1) + 1));
  // 空白、反引号、引号、括号、逗号、分号都算边界：路径到那里就结束。
  const match = /^[^\s`"'()<>[\],;：，]+/.exec(text.slice(start));
  if (!match) return undefined;
  const raw = match[0];
  // marker 必须在路径**开头**（相对）或紧跟在一个 `/` 之后（绝对）：这样
  // `grep x.pro-tester/results/…`（"目录名恰好长这样"）不算路径。
  const at = raw.indexOf(marker);
  if (at !== 0 && !(at > 0 && raw[at - 1] === '/')) return undefined;
  // 整条路径任何位置都不允许出现 `..`、反斜杠或控制字符（防止 `.pro-tester/results/../../run_x/f.json` 绕过）。
  if (/[\x00-\x1f\x7f\\]/.test(raw) || raw.split('/').includes('..')) return undefined;
  const segments = raw.slice(at + marker.length).split('/');
  if (segments.length !== 2) return undefined;
  const [scope = '', file = ''] = segments;
  const plain = (part: string): boolean => part !== '' && part !== '.' && part !== '..' && !part.includes('\\');
  if (!file.endsWith('.json') || !plain(file) || !plain(scope)) return undefined;
  return { raw, scope, file };
}

/** 认这条路径：必须在**这次 run** 的交付目录里（不接受别的 run、别的文件名）。 */
export function isResultPathFor(parts: ResultPathParts | undefined, runId: string): boolean {
  return parts !== undefined && parts.scope === runId;
}

/**
 * 子代理声明的那条路径**算不算数**：算数才去读。
 *
 * 为什么这一条必须有：`resultFile` 是**它自己填的字符串**。少这一道，一次被污染的输出就能让宿主
 * 去读任意文件、再把里面的 JSON 当成"这次的发现"回收进来。读盘这件事不接受"它说是就是"。
 */
export function isDeliverablePath(runId: string, declared: string | undefined): boolean {
  if (declared === undefined) return false;
  const trimmed = declared.trim();
  const parts = resultPathOf(trimmed);
  return parts !== undefined && parts.raw === trimmed && isResultPathFor(parts, runId);
}

/**
 * 读盘失败时把一条线索拼成人话（给留痕用）。
 *
 * 不在这里做"要不要重试"的判断：文件读不到就是没交付，宿主如实记 failed（见 `dispatch/worker.ts`），
 * 补救动作属于调用方。
 */
export function describeReadFailure(path: string, reason: string): string {
  return `结果文件 \`${path}\` 读不到：${reason}`;
}
