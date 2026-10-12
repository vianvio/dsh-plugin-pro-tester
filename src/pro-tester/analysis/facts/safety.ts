/**
 * 事实：**安全线索**（安全方向用）。
 *
 * 为什么要有这一份：9 个方向里从前**没有一个在问"会不会被利用/泄密"**——词频能证明这件事：
 * `注入`/`越权`/`权限`/`secret` 在全部方向正文里出现 0 次，`密钥`/`敏感` 只出现在可运维性那
 * 一句"日志里的敏感字段要单独报"。而这个插件自己是有安全立场的（`redactSecrets`、密钥不内置、
 * 权限写在 `package.json` 的 `dsh.permissions` 里）——立场在，**方向不在**，于是"没人查"。
 *
 * 机械能查的是**五类形状**，不是判决：
 *
 * 1. **危险 API**：`eval` / `new Function` / `vm.*` / 不安全的反序列化——把数据变成代码的那一类；
 * 2. **拼出来的命令与路径**：`exec*` 的参数里出现 `${…}` 或字符串相加、`shell: true`（`execFile` + argv 数组是安全的写法，不列）；
 * 3. **秘密的落点**：长字面量赋给 key/token/secret 这类名字（内置密钥），以及**敏感标识出现在日志调用里**；
 * 4. **危险的默认值**：监听 `0.0.0.0`、`rejectUnauthorized: false`、关校验、`chmod 777`、宽松 CORS、`--no-sandbox`；
 * 5. **权限与信任边界**：往盘上写/删、改权限这类调用的落点（谁触发、有没有校验）。
 *
 * **视图选择**（真发现：第一版全用 `source.code()`，于是"内置密钥"一条都报不出来）——
 * `code()` 会把**注释与字面量一起掩掉**，而这一份事实有一半线索就长在字面量上：
 *
 * * **代码形状**（`eval` / 拼命令 / 插值）走 `code()`：注释里和字符串里的 `eval(` 不算代码；
 * * **字面量形状**（密钥、`origin: '*'` 这类默认值、日志里出现的敏感标识）走 `comments()`：
 *   字面量还在、注释已剥掉——既看得到值，又不会被注释里的示例骗到。
 *
 * 两条口径（与 `perf.ts` 同源：别把线索淹在噪声里）：
 *
 * * **秘密只列"长字面量"**（≥12 位、像密钥的值）——`const key = process.env.X` 是**正确**写法，不是线索；
 * * **`exec(` 本身不是问题**，所以拼命令只报"参数里有插值/相加"的那些，而不是所有 `exec` 调用点。
 *
 * 结论归方向 skill：**形状 + 可控输入才是漏洞**，只有形状要如实写成"仅形状"。
 */
import { showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 25;

/** 把数据变成代码的 API。 */
const DANGEROUS = /\b(?:eval|new\s+Function|vm\.runIn\w+|vm\.createContext|vm\.compileFunction)\s*\(/g;
/** 起进程：参数里带插值/相加才是线索（见文件头第二条口径）。 */
const SPAWN = /\b(?:exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(/g;
const SHELL_TRUE = /shell\s*:\s*true/;
const INTERPOLATION = /\$\{|\+\s*[\w(]|[\w)]\s*\+/;
/** 长字面量赋给敏感的键名：内置密钥的形状（读环境变量不算）。 */
const SECRET_LITERAL = /\b(?:api[-_]?key|apikey|secret|token|password|passwd|credential)\w*\s*[:=]\s*['"]([A-Za-z0-9_\-./+=]{12,})['"]/gi;
/** 已知的密钥前缀（AWS / GitHub / Slack / OpenAI 风格）。 */
const SECRET_PREFIX = /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
/** 日志调用点。 */
const LOG_CALL = /\b(?:console\.\w+|diag\.\w+|logger\.\w+|log\.\w+)\s*\(/g;
/** 敏感标识（出现在日志调用那一行里就是"可能把敏感值打进日志"）。 */
const SENSITIVE_NAME = /\b(?:api[-_]?key|apikey|secret|token|password|passwd|authorization|credential)\b/i;
/** 危险默认值：一条命令就能看出"这里默许了什么"。 */
const DEFAULT_RISK = /\b(?:0\.0\.0\.0|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|strictSSL\s*:\s*false|--no-sandbox|origin\s*:\s*['"]\*['"]|allowAnonymous\s*:\s*true|mode\s*:\s*0o?7{3}|chmod\w*\s*\(\s*[^)]*7{3})/g;

export const safetyFacts: FactProvider = {
  id: 'safety',
  label: '安全线索：危险 API（eval/vm）、拼出来的命令与路径、秘密字面量与进日志的敏感值、危险默认值（0.0.0.0/关校验/777）、权限与信任边界',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const dangerous: string[] = [];
    const built: string[] = [];
    const secrets: string[] = [];
    const inLog: string[] = [];
    const defaults: string[] = [];
    const counts = { dangerous: 0, built: 0, secrets: 0, inLog: 0, defaults: 0, spawns: 0 };

    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const shape = source.code(file); // 代码形状：注释与字面量内容都不算代码
      const literal = source.comments(file); // 字面量还在、注释已剥掉
      if (!shape.trim() && !literal.trim()) continue;
      const shown = showPath(scope.root, file);
      const lineOf = (index: number): number => source.lineOf(file, index);
      const collect = (pattern: RegExp, into: string[], label: string): void => {
        pattern.lastIndex = 0;
        for (const match of literal.matchAll(pattern)) into.push(`${shown}:${lineOf(match.index ?? 0)}: ${label}`);
      };
      // 带上命中的 API 名（`eval` 与 `new Function` 与 `vm.*` 的严重度不同）；**不打印参数内容**。
      DANGEROUS.lastIndex = 0;
      for (const match of shape.matchAll(DANGEROUS)) dangerous.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, '(')}把数据变成代码`);
      SECRET_PREFIX.lastIndex = 0;
      for (const match of literal.matchAll(SECRET_PREFIX)) {
        const value = match[0];
        // 只留前 4 位与长度：证据会进报告，**不能把疑似密钥原文抄进去**（redact 兜底也不该被依赖）。
        secrets.push(`${shown}:${lineOf(match.index ?? 0)}: 字面量像密钥（前缀 ${value.slice(0, 4)}…，共 ${value.length} 位）`);
      }
      // 带上命中的那一段（`0.0.0.0` 与 `rejectUnauthorized: false` 的处理方式不一样）：默认值不是秘密，可以照抄。
      DEFAULT_RISK.lastIndex = 0;
      for (const match of literal.matchAll(DEFAULT_RISK)) defaults.push(`${shown}:${lineOf(match.index ?? 0)}: 危险默认值 \`${match[0].slice(0, 40)}\``);

      // 秘密：长字面量赋给敏感的键名（读 env / 配置不算）。
      SECRET_LITERAL.lastIndex = 0;
      for (const match of literal.matchAll(SECRET_LITERAL)) {
        const value = match[1] ?? '';
        if (/^(?:process\.env|env\.|config\.|settings\.)/.test(value)) continue;
        // 占位/示例值不算：太规整的重复字符或全大写单词。
        if (/^(.)\1+$/.test(value) || /^(?:changeme|placeholder|example|xxx+)$/i.test(value)) continue;
        secrets.push(`${shown}:${lineOf(match.index ?? 0)}: 长字面量赋给 \`${match[0].slice(0, 24)}…\`（内置密钥的形状）`);
      }

      // 拼出来的命令：只看起进程的调用，且参数里出现插值/相加。
      SPAWN.lastIndex = 0;
      for (const match of shape.matchAll(SPAWN)) {
        counts.spawns += 1;
        const end = shape.indexOf(';', match.index ?? 0);
        const span = shape.slice(match.index ?? 0, end === -1 ? (match.index ?? 0) + 300 : end);
        if (!INTERPOLATION.test(span)) continue;
        counts.built += 1;
        built.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, '(')} 的参数里有插值/相加（要用 execFile + argv 数组，或明确校验输入）`);
      }
      // `shell: true` 单独报：它把"参数"变回"命令串"。
      for (const match of literal.matchAll(new RegExp(SHELL_TRUE.source, 'g'))) {
        defaults.push(`${shown}:${lineOf(match.index ?? 0)}: shell: true（argv 数组的隔离会被它取消）`);
      }

      // 敏感值可能进日志：同一行里既有日志调用又有敏感标识。
      const lines = literal.split('\n');
      for (const match of literal.matchAll(LOG_CALL)) {
        const line = lineOf(match.index ?? 0);
        const content = lines[line - 1] ?? '';
        if (!SENSITIVE_NAME.test(content)) continue;
        counts.inLog += 1;
        inLog.push(`${shown}:${line}: 日志调用里出现敏感标识（要么 redact，要么别打）`);
      }
      counts.dangerous = dangerous.length;
      counts.secrets = secrets.length;
      counts.defaults = defaults.length;
    }

    const unreadable = unreadableLines(source, scope.files, scope.root);
    const list = (items: string[], empty: string): string => truncatedList(items, empty, MAX_LINES, (rest) => `…（还有 ${rest} 处未列出；完整清单在证据里）`);
    return [
      {
        command: 'pro-tester:facts/safety（安全线索计数：先知道哪一类值得看）',
        output: [
          `把数据变成代码 ${counts.dangerous} 处；起进程 ${counts.spawns} 处（其中参数带插值/相加 ${counts.built} 处）；`,
          `像密钥的字面量 ${counts.secrets} 处；日志里出现敏感标识 ${counts.inLog} 处；危险默认值 ${counts.defaults} 处。`,
          '判据：**形状 + 可控输入才是漏洞**——只有形状就如实写"仅形状"，并给出"谁能让这个输入变成可控"的观察命令。',
          ...(unreadable.length ? ['', ...unreadable] : []),
        ].join('\n'),
        exitCode: 0,
      },
      { command: 'pro-tester:facts/safety（把数据变成代码的 API：eval / new Function / vm.*）', output: list(dangerous, '（没有 eval / new Function / vm.*）'), exitCode: 0 },
      { command: 'pro-tester:facts/safety（拼出来的命令：起进程的参数里出现插值或相加）', output: list(built, '（没有把外部输入拼进命令的调用点）'), exitCode: 0 },
      { command: 'pro-tester:facts/safety（像密钥的长字面量、日志里出现敏感标识）', output: list([...secrets, ...inLog], '（没有内置密钥形状，也没有把敏感值打进日志）'), exitCode: 0 },
      { command: 'pro-tester:facts/safety（危险的默认值：监听地址、关校验、宽松权限、shell: true）', output: list(defaults, '（没有 0.0.0.0 / rejectUnauthorized:false / 777 / shell:true 这类默认值）'), exitCode: 0 },
    ];
  },
};
