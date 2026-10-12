/**
 * 「探针在这台机器上到底能用哪条检索命令」——**只有这一处答案**，而且它是一条**机械事实**
 * （和 `analysis/facts/*` 采集的那些同一性质：宿主在分派前就能确定，不靠猜），所以放在 `analysis/` 层。
 *
 * 为什么不在 `method/freshness.ts` 里顺手解析：`method/` 是纯文本层（架构守卫：`method` 不许
 * import 任何东西，客户端半的面板也 import 它），带一句 `node:fs` 浏览器产物就先炸
 * （构建报 `Could not resolve "node:fs"`——真踩过）。`analysis` 层允许 `node:`，`dispatch` 又允许
 * 依赖 `analysis`，于是提示词侧照旧只做拼装。
 *
 * 解析优先级（两个来源都不在就如实留空，调用方渲染"本机没有可用的联网工具"）：
 *
 * 1. **环境变量** `DSH_PRO_TESTER_WEB_SEARCH` / `DSH_PRO_TESTER_WEB_READ`——脚本装在别处、或换成
 *    公司内部检索服务时用；显式指定就信它（找不到由探针在命令失败时如实报，不悄悄回退——悄悄回退
 *    会让人以为覆盖生效了）；
 * 2. **插件自带** `skills/web-info-search/`——随包发布，`package.json` 的 `files` 必须带 `skills`。
 *
 * **没有第三个来源**（真发现）：从前还有一条"本机已有的 pi-skills"兜底。同一件事在两台机器上是
 * 两份实现，探针跑了哪一份取决于磁盘上恰好有什么——那份旧副本的字段映射与错误处理都可能是旧的，
 * 而报告里只会写"检索过"，不会写"用的是哪一份"。现在只有自带的一份：它不在就没有。
 *
 * 密钥不在这里解析：脚本自己读 `ALIYUN_IQS_API_KEY`，否则读插件 home 下的 `iqs.key`
 * （`persistence/home.ts` 的同一个约定）——**不内置密钥**，内置的那把会随包发给每个人。
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { webCheckRecipe, type WebScript, type WebScripts } from '../method/freshness.js';

/** 覆盖自带脚本的两个环境变量。 */
export const WEB_SEARCH_ENV = 'DSH_PRO_TESTER_WEB_SEARCH';
export const WEB_READ_ENV = 'DSH_PRO_TESTER_WEB_READ';

/** 自带脚本在包里的位置。 */
const BUNDLED = {
  search: 'skills/web-info-search/search.sh',
  read: 'skills/web-info-search/readpage.sh',
} as const;

/**
 * 自带脚本要在两个地方各解析一次，两边都得能解析，否则会出现"测试过了、装上去却找不到脚本"：
 *
 * * **产物**：`lib/index.js`（profile 的 `node_modules/dsh-plugin-pro-tester/lib/index.js`）→ `../skills/…`；
 * * **源码**：`src/pro-tester/analysis/web-scripts.ts`（用 tsx 跑测试）→ `../../../skills/…`
 *   （`src/pro-tester/analysis/` 往上三层才是仓库根；少一层就会解析不到——从前它会静默落到本机那份
 *   旧 skill 上，所以少一层这件事**看不出来**；现在解析不到就是"没有联网工具"，一样是坏的，但能看见）。
 */
const BUNDLED_PREFIXES = ['../', '../../../'];

/**
 * 现在这一刻的提示词配方（"怎么搜"那一节）。
 *
 * 宿主把它整段递给 dispatch（`webRecipe: webRecipeNow`），dispatch 层因此一次都没碰磁盘：
 * **传的是函数不是字符串**——每次派探针现解析一次，进程内改了环境变量立刻生效。
 */
export const webRecipeNow = (): string => webCheckRecipe(resolveWebScripts());

export interface ResolveWebScriptsInput {
  /** 环境变量表（测试注入用；默认 `process.env`）。 */
  env?: Record<string, string | undefined>;
  /** 存在性判断（测试注入用；默认 `existsSync`）——路径解析是纯函数，测试不该依赖真实的磁盘布局。 */
  exists?: (path: string) => boolean;
  /** `import.meta.url` 的替代（测试注入用）：用来决定从哪一层去找自带的 `skills/`。 */
  moduleUrl?: string;
}

/** 解析这台机器上探针可用的检索脚本。 */
export function resolveWebScripts(input: ResolveWebScriptsInput = {}): WebScripts {
  const env = input.env ?? process.env;
  const exists = input.exists ?? existsSync;
  const moduleUrl = input.moduleUrl ?? import.meta.url;

  const pick = (envName: string, bundled: string): WebScript | undefined => {
    const fromEnv = env[envName]?.trim();
    if (fromEnv) return { path: fromEnv, source: 'env' };
    for (const prefix of BUNDLED_PREFIXES) {
      const candidate = fileURLToPath(new URL(`${prefix}${bundled}`, moduleUrl));
      if (exists(candidate)) return { path: candidate, source: 'bundled' };
    }
    return undefined;
  };

  return { search: pick(WEB_SEARCH_ENV, BUNDLED.search), read: pick(WEB_READ_ENV, BUNDLED.read) };
}
