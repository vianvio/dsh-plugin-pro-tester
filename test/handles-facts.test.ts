/**
 * 生命周期方向的事实工具：**常驻句柄与释放面**。
 *
 * 这份事实是为一次真实漏检补的：宿主收到 `shutdown` 后不调 `process.exit()`、靠事件循环自然空掉，
 * 而插件留了一个没有 `unref`、也没有 disposer 的常驻连接 → cronis 卸完插件树进程仍不退 → `ppid=1`
 * 的孤儿继续占着平台身份。八个方向里没有一个在问"谁在释放"，事实层也没数过 `setInterval`/`unref`/
 * `ctx.effect`，所以症状三次出现都被当成"测试卫生问题"。
 *
 * 夹具按"每条判据各一条正反面"摆，**噪声一条都不许有**（这份清单的价值全在信噪比上）：
 *
 * * `unref` 的两种写法（`.unref()` 与 `.unref?.()`）都要认出来——插件的看门狗就是后者，
 *   第一版判据把它误报成"未 unref"（真发现）；
 * * 函数里的 `setTimeout` 不算常驻，函数里的 `setInterval` 要算，而且提示词不一样；
 * * `ctx.effect` 不猜"返回的是不是清理函数"：把 body 打出来，只对"body 里没有任何返回"下判词
 *   （`ctx.effect(() => register() as () => void)` 这种写法被启发式误判过）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFacts } from '../src/pro-tester/analysis/facts/handles.js';

function repo(files: Record<string, string>): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'handles-facts-'));
  const paths: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    paths.push(full);
  }
  return { root, files: paths };
}

/** 事实输出按命令找一条（命令文本是契约的一部分：探针按它知道这行是什么）。 */
const factWith = (facts: { command: string; output: string }[], needle: string): string => facts.find((fact) => fact.command.includes(needle))?.output ?? '';

/** 第一条事实是"计数 + 定时器清单"（同一条事实里，探针一眼能对上数）。 */
const countsOf = (facts: { output: string }[]): string => facts[0]!.output;

test('常驻句柄：模块级定时器（含 unref 两种写法）、函数内区分、长连接与订阅都点到行', async () => {
  const { root, files } = repo({
    // 模块级 setInterval 未释放 —— 这次事故的形状
    'src/resident.ts': "export const timer = setInterval(() => {\n  void 0;\n}, 1000);\n",
    // `.unref?.()` 必须算已 unref（真发现：漏判成未 unref 的是插件自己的看门狗）
    'src/watchdog.ts': "let applied = false;\nsetTimeout(() => {\n  if (!applied) console.warn('not applied');\n}, 20_000).unref?.();\n",
    // 函数内的 setTimeout 不算常驻；函数内的 setInterval 要算（提示词不同）
    'src/in-function.ts': "export const schedule = () => {\n  const oneShot = setTimeout(() => void 0, 10);\n  const ticker = setInterval(() => void 0, 10);\n  return () => {\n    clearTimeout(oneShot);\n    clearInterval(ticker);\n  };\n};\n",
    // 长连接 / 子进程 / 文件监视
    'src/connect.ts': "import { spawn } from 'node:child_process';\nexport const open = (url: string) => {\n  const socket = new WebSocket(url);\n  const child = spawn('node', ['-e', '']);\n  return { socket, child };\n};\n",
    // 进程级订阅
    'src/signals.ts': "process.on('SIGTERM', () => process.exit(0));\n",
  });

  const facts = await handleFacts.collect({ root, repoRoot: root, files });
  const counts = countsOf(facts);
  const timers = counts; // 定时器清单与计数在同一条事实里
  // 命令文本里也有重叠词（计数那条同时提到"长连接""订阅"），所以用各自独有的词定位。
  const handles = factWith(facts, '创建点');
  const subscriptions = factWith(facts, '进程级与框架级订阅');

  // 计数要能被别人复算：2 处 setInterval（resident + in-function）、1 处模块级 setTimeout（watchdog）
  assert.match(counts, /定时器 2 处 setInterval（其中 0 处 unref）\+ 1 处模块级 setTimeout/);
  assert.match(timers, /resident\.ts:1: setInterval（模块级） — \*\*模块级常驻、未 unref\*\*/);
  assert.match(timers, /watchdog\.ts:2: 模块级 setTimeout（模块级） — 已 unref/, '`.unref?.()` 也是 unref（真发现）');
  assert.match(timers, /in-function\.ts:3: setInterval（函数内） — .*配对/, '函数内的 setInterval 要算，但提示词是"看配对清理"');
  assert.doesNotMatch(timers, /in-function\.ts:2/, '函数内的一次性 setTimeout 不算常驻（噪声）');
  assert.match(handles, /connect\.ts:3: new WebSocket/);
  assert.match(handles, /connect\.ts:4: spawn\(/);
  assert.match(subscriptions, /signals\.ts:1: process\.on\(/);
  assert.match(counts, /clear\/close\/dispose\/unref 调用点 2 处/, '释放面调用点要数出来（clearTimeout + clearInterval）');
});

test('ctx.effect：把 body 打出来（不猜返回值），只对"body 里没有任何返回"下判词', async () => {
  const { root, files } = repo({
    // 真发现：箭头直接返回一次调用的结果（register 的返回值才是 disposer）——不许误判成"没有 disposer"
    'src/register.ts': "export const install = (ctx: { effect: (fn: () => unknown) => void }, register: () => () => void) => {\n  ctx.effect(() => register() as () => void);\n};\n",
    // 明确没有返回任何东西：卸载时不会执行清理
    'src/leak.ts': "export const install = (ctx: { effect: (fn: () => unknown) => void }, close: () => void) => {\n  ctx.effect(() => {\n    close();\n  });\n};\n",
  });

  const facts = await handleFacts.collect({ root, repoRoot: root, files });
  const effects = factWith(facts, '列 ctx.effect');
  const counts = countsOf(facts);

  assert.match(effects, /register\.ts:2: ctx\.effect —— 卸载时会执行它的返回值/, '返回一次调用的结果也算"有返回值"');
  assert.match(effects, /body: \(\) => register\(\) as/);
  assert.match(effects, /leak\.ts:2: ctx\.effect —— \*\*body 里没有任何返回\*\*/, 'body 里连 => / return 都没有才是确定的漏');
  assert.match(counts, /ctx\.effect 2 处（1 处的 body 里有返回/);
});

test('读不了的文件如实列出来（句柄可能漏数），不静默跳过', async () => {
  const { root, files } = repo({ 'src/ok.ts': "export const t = setInterval(() => void 0, 5);\n" });
  const facts = await handleFacts.collect({ root, repoRoot: root, files: [...files, join(root, 'src/不存在.ts')] });
  const counts = countsOf(facts);
  assert.match(counts, /读不了，未计入：/);
  assert.match(counts, /常驻句柄可能漏数/);
});
