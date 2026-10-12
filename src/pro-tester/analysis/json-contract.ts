/**
 * 「契约校验器在哪、schema 在哪」——**只有这一处答案**，而且它是一条**机械事实**（宿主在分派前
 * 就能确定，不靠猜），所以和 `web-scripts.ts` 一样住在 `analysis/` 层（允许 `node:`，dispatch 可以依赖它）。
 *
 * 三件事各归各家：
 *
 * * **正文**在 `method/contract-check.ts`（纯文本层，浏览器产物也 import 它）；
 * * **资产**是随包发布的 `skills/json-contract/`：两份 draft-07 schema + 一支零依赖校验器；
 * * **解析**在这里（读磁盘、认两种布局），宿主把它渲染好的那一段注入 dispatch。
 *
 * 两种布局都要能解析，否则会出现"测试过了、装上去却找不到脚本"（`web-scripts.ts` 踩过同一个坑）：
 *
 * * **产物**：`lib/index.js`（profile 的 `node_modules/dsh-plugin-pro-tester/lib/index.js`）→ `../skills/…`；
 * * **源码**：`src/pro-tester/analysis/json-contract.ts`（用 tsx 跑测试）→ `../../../skills/…`。
 *
 * 找不到就**返回 undefined**：提示词那边会退化成"没有校验器，请自己手检并如实说明"（见
 * `contractCheckRecipe` 的无路径分支）——绝不假装校过。
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contractCheckRecipe, type ContractCheckInput, type ContractKind } from '../method/contract-check.js';

/** 自带资产在包里的位置。 */
const BUNDLED = {
  validator: 'skills/json-contract/validate.mjs',
  probe: 'skills/json-contract/probe.result.schema.json',
  check: 'skills/json-contract/check.result.schema.json',
} as const;

/** 产物布局与源码布局（顺序即优先级）。 */
const BUNDLED_PREFIXES = ['../', '../../../'];

export interface ContractAssets {
  validator: string;
  probeSchema: string;
  checkSchema: string;
}

export interface ResolveContractInput {
  /** 存在性判断（测试注入用；默认 `existsSync`）——解析是纯函数，测试不该依赖真实磁盘布局。 */
  exists?: (path: string) => boolean;
  /** 模块地址（测试注入用；默认本模块的 `import.meta.url`）。 */
  moduleUrl?: string;
}

/** 解析随包发布的三份资产；少任何一份都当作"没有校验器"（宁可如实说没有，也不要给一条跑不通的命令）。 */
export function resolveContractAssets(input: ResolveContractInput = {}): ContractAssets | undefined {
  const exists = input.exists ?? existsSync;
  const moduleUrl = input.moduleUrl ?? import.meta.url;
  const pick = (relative: string): string | undefined => {
    for (const prefix of BUNDLED_PREFIXES) {
      const candidate = fileURLToPath(new URL(`${prefix}${relative}`, moduleUrl));
      if (exists(candidate)) return candidate;
    }
    return undefined;
  };
  const validator = pick(BUNDLED.validator);
  const probeSchema = pick(BUNDLED.probe);
  const checkSchema = pick(BUNDLED.check);
  return validator && probeSchema && checkSchema ? { validator, probeSchema, checkSchema } : undefined;
}

/** 这次该对着哪份 schema 校。 */
export function schemaFor(assets: ContractAssets, kind: ContractKind): string {
  return kind === 'check' ? assets.checkSchema : assets.probeSchema;
}

/**
 * 宿主注入给 dispatch 的那个函数：给"这次结果写哪、是哪种契约"，回一段可以直接拼进提示词的正文。
 * 每次派探针现解析一次（与 `webRecipeNow` 同一约定）：进程内换了安装位置立刻生效。
 */
export function contractRecipeNow(input: Omit<ContractCheckInput, 'validator' | 'schema'>): string {
  const assets = resolveContractAssets();
  return contractCheckRecipe(assets ? { ...input, validator: assets.validator, schema: schemaFor(assets, input.kind) } : input);
}
