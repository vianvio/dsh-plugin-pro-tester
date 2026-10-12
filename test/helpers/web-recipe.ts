/**
 * 测试里的「时效性核对」配方。
 *
 * 生产的那一份由宿主注入（`host/install.ts`：`webCheckRecipe(resolveWebScripts())`），会去读磁盘——
 * 测试里读磁盘就会变成"这台机器上恰好装了脚本 → 绿；没装 → 红"（真发现：这条链路的测试依赖过
 * 本机那份 pi-skills）。所以这里固定传"没有可用工具"，要断言"提示词里有真命令"的测试自己传一份。
 */
import { webCheckRecipe } from '../../src/pro-tester/method/freshness.js';

export const testWebRecipe = (): string => webCheckRecipe({});
