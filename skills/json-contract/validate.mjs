#!/usr/bin/env node
/**
 * 契约校验器（零依赖，只用 node: 标准库）：把一份结果 JSON 对着 schema 校一遍。
 *
 * 用法：
 *
 *   node validate.mjs <result.json> --kind probe        # 探针结果
 *   node validate.mjs <result.json> --kind check        # 复核结果
 *   node validate.mjs <result.json> --schema <path>     # 指定 schema
 *
 * 退出码：`0` 通过；`1` 结果本身有问题（不是合法 JSON / 不合 schema）；`2` 用法或 schema 有问题
 * （别把它当成"我的结果错了"——那说明调用方式不对）。
 *
 * 为什么是"零依赖 + 只认一个子集"：这份脚本是**子代理在自己会话里现跑**的，不能假设目标机器上
 * 装了 ajv，也不能假设它理解 draft-07 的全部关键字。它认的关键字与宿主强制的那一套**逐字相同**
 * （type / oneOf / properties / required / additionalProperties / items / enum / const），
 * 加上几个注解（$schema / $id / title / description / default / examples）。schema 里出现子集之外的
 * 关键字就报 `2`：宁可说清"这份 schema 我用不了"，也不要静默放过。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 约束关键字：与 `@deepseek-ai/dsh-tools` 的 `assertSupportedJsonSchema` 同一套。 */
const CONSTRAINTS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
/** 注解关键字：只影响说明，不影响校验。 */
const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', 'default', 'examples']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const typeOf = (value) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

function typeMatches(type, value) {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

/** schema 自己合法吗（只用子集？类型对不对？）——不合法一律走退出码 2。 */
function checkSchema(node, path, problems) {
  if (!isObject(node)) {
    problems.push(`${path} 不是一个 schema 对象`);
    return;
  }
  for (const key of Object.keys(node)) {
    if (!CONSTRAINTS.has(key) && !ANNOTATIONS.has(key)) problems.push(`${path}.${key} 是这份校验器不认的关键字（只认 ${[...CONSTRAINTS].join(' / ')}）`);
  }
  if (Object.hasOwn(node, 'type') && !typeMatches(node.type, node.type === 'string' ? 'x' : undefined) && typeof node.type !== 'string') problems.push(`${path}.type 必须是字符串`);
  if (Object.hasOwn(node, 'required') && (!Array.isArray(node.required) || node.required.some((item) => typeof item !== 'string'))) problems.push(`${path}.required 必须是字符串数组`);
  if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') problems.push(`${path}.additionalProperties 必须是布尔`);
  if (Object.hasOwn(node, 'enum') && !Array.isArray(node.enum)) problems.push(`${path}.enum 必须是数组`);
  if (isObject(node.properties)) for (const [key, child] of Object.entries(node.properties)) checkSchema(child, `${path}.properties.${key}`, problems);
  if (Object.hasOwn(node, 'items')) checkSchema(node.items, `${path}.items`, problems);
  if (Array.isArray(node.oneOf)) node.oneOf.forEach((child, index) => checkSchema(child, `${path}.oneOf[${index}]`, problems));
}

/** 值对不对——违规写成一句人话（带 JSON 路径），模型照着改就行。 */
function validate(schema, value, path, out) {
  if (typeof schema.type === 'string' && !typeMatches(schema.type, value)) {
    out.push(`${path} 应该是 ${schema.type}（实际是 ${typeOf(value)}）`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) out.push(`${path} 只能是 ${schema.enum.map((item) => JSON.stringify(item)).join(' / ')} 之一（实际是 ${JSON.stringify(value)}）`);
  if (Object.hasOwn(schema, 'const') && value !== schema.const) out.push(`${path} 必须等于 ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.oneOf) && !schema.oneOf.some((child) => {
    const probe = [];
    validate(child, value, path, probe);
    return probe.length === 0;
  })) {
    out.push(`${path} 不满足 oneOf 里的任何一支`);
  }
  if (Array.isArray(value) && Object.hasOwn(schema, 'items')) value.forEach((item, index) => validate(schema.items, item, `${path}[${index}]`, out));
  if (isObject(value) && isObject(schema.properties)) {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) out.push(`${path}.${key} 是必填的（没有这一项）`);
    for (const [key, child] of Object.entries(schema.properties)) if (Object.hasOwn(value, key)) validate(child, value[key], `${path}.${key}`, out);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties, key)) out.push(`${path}.${key} 不是契约里的字段（additionalProperties: false）`);
    }
  }
}

function parseArgs(argv) {
  const args = { result: undefined, schema: undefined, kind: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--schema' || arg === '--kind') {
      args[arg.slice(2)] = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (args.result === undefined) args.result = arg;
    else args.extra = true;
  }
  return args;
}

function fail(code, lines) {
  for (const line of lines) console.error(line);
  process.exit(code);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法：node validate.mjs <result.json> --kind probe|check   （或 --schema <schema.json>）');
  process.exit(0);
}
if (!args.result || args.extra) fail(2, ['用法：node validate.mjs <result.json> --kind probe|check   （或 --schema <schema.json>）']);

const here = dirname(fileURLToPath(import.meta.url));
if (!args.schema) {
  if (args.kind !== 'probe' && args.kind !== 'check') fail(2, ['要给出 --kind probe|check，或者 --schema <schema.json>']);
  args.schema = join(here, args.kind === 'check' ? 'check.result.schema.json' : 'probe.result.schema.json');
}

let schema;
try {
  schema = JSON.parse(readFileSync(resolve(args.schema), 'utf8'));
} catch (error) {
  fail(2, [`读不了 schema ${args.schema}：${error.message}`]);
}
const schemaProblems = [];
checkSchema(schema, 'schema', schemaProblems);
if (schemaProblems.length) fail(2, ['这份 schema 用了校验器不认的写法（不是你的结果的问题）：', ...schemaProblems.map((item) => `- ${item}`)]);

let text;
try {
  text = readFileSync(resolve(args.result), 'utf8');
} catch (error) {
  fail(1, [`读不了 ${args.result}：${error.message}`, '先把结果写进这个文件再跑一次（路径见提示词里给的那个）。']);
}

let value;
try {
  value = JSON.parse(text);
} catch (error) {
  fail(1, [
    `${args.result} 不是合法 JSON：${error.message}`,
    '常见原因：字符串里有**没转义的 ASCII 双引号**（写成 \\" 或用中文引号「」）、真的换行没写成 \\n、末尾少了 } 或 ]。',
    '改完再跑一次这条命令；通过之前不要去调 structured_output。',
  ]);
}

const violations = [];
validate(schema, value, 'result', violations);
if (violations.length) {
  fail(1, [`不合契约（${violations.length} 处）：`, ...violations.map((item) => `- ${item}`), '', '照着上面逐条改，改完再跑一次这条命令。']);
}

console.log(`OK  ${args.result} 符合 ${args.schema}`);
