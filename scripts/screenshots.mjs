/**
 * 生成文档里的面板截图：**真组件 + 真命令 + 真浏览器**。
 *
 * 它做的事（每一步都真的执行，不是画的）：
 *
 * 1. 在临时目录建一个小仓库（循环依赖、两张分叉的标签表、没有人测的源文件、一处真的四舍五入 bug）；
 * 2. 用插件自己的**事实工具**在它上面采集事实（`wc -l`、import 解析、重复检测、测试清单）；
 * 3. 真跑 grep / node 采证据，走插件自己的 `absorbChildResult` 归档成发现（等级由证据推）；
 * 4. **真的修一处**（重写 buggy 的 round 实现），再**真的重跑复核命令**——输出变了就是"已修复"，
 *    输出没变就是"仍未修复"，重跑不了就是"说不清"（机械复核；模型复核走 tester_dispatch({checks})）；
 * 5. 给两条发现各挂一段**可执行用例**并**真的跑一遍**（走 `dispatch/run-case.ts` 那条真路径：落盘 →
 *    `node --test` → 输出按证据归档 → 结论写回发现）——一条跑失败（现象被抓住）、一条修完后跑通过；
 * 6. 用**面板真实组件**渲染成 HTML，再用无头 Chrome 截图到 `docs/assets/`。
 *
 * 运行：`npm run screenshots`（需要 Chrome 或 Chromium；可用 CHROME_BIN 指定）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs', 'assets');
const { ProTesterPanel } = await import(join(ROOT, 'src/pro-tester/panel/index.js'));
// 说明弹窗那张要直接渲染「发现」页：`initialHelp` 是它给静态渲染留的开关（ProTesterPanel 不暴露它）。
const { FindingsTab } = await import(join(ROOT, 'src/pro-tester/panel/tabs/findings.js'));
const { createRun, recordEvidence, recordFinding, markReported, settleTask, startTask } = await import(join(ROOT, 'src/pro-tester/persistence/mutations.js'));
const { absorbCheckResult, absorbChildResult } = await import(join(ROOT, 'src/pro-tester/dispatch/absorb.js'));
const { collectFacts } = await import(join(ROOT, 'src/pro-tester/analysis/collect.js'));
const { scopesOfRun } = await import(join(ROOT, 'src/pro-tester/analysis/scope.js'));
const { strategyById, strategyList } = await import(join(ROOT, 'src/pro-tester/analysis/registry.js'));
const { checklistOf } = await import(join(ROOT, 'src/pro-tester/domain/checklist.js'));
// 演示仓库的**唯一构造器**在 test/helpers 里：截图侧不再内联一份（真发现 f_f9ed0b16）。
const { makeAnalysisFixture } = await import(join(ROOT, 'test/helpers/analysis-fixture.js'));

const sh = (command, cwd) => {
  try {
    const stdout = execFileSync('bash', ['-lc', command], { cwd, encoding: 'utf8' });
    return { command, cwd, output: stdout.trim(), exitCode: 0 };
  } catch (error) {
    return { command, cwd, output: `${error.stdout ?? ''}${error.stderr ?? ''}`.trim(), exitCode: error.status ?? 1 };
  }
};

// ── 1. 临时仓库：唯一构造器（test/helpers/analysis-fixture.ts）──────────────────
// 从前这里内联了一份演示仓库、test/helpers 里又一份，两份已经分叉（截图侧缺"零断言的测试文件"、
// "单行映射成块"等信号；真发现 f_f9ed0b16）。现在只 import 那个构造器：夹具怎么变，截图跟着变。
const demo = makeAnalysisFixture();
const fixture = demo.root; // 下面沿用 fixture 作为仓库根路径（与旧脚本同名）
const srcDir = demo.srcDir;

// ── 2. 真跑命令采证据 ─────────────────────────────────────────────────────────
const ROUND = 'node --input-type=module -e "const {round}=await import(\'./src/round.mjs\');console.log(round(1.005,2))"';
const evidenceBefore = {
  cycle: sh("grep -n \"from './a\" src/b.ts", fixture),
  labels: sh('grep -n "architecture:" src/maps-one.ts src/maps-two.ts', fixture),
  // 用 `|| echo` 让"没有匹配"也产生**可见且可复跑**的输出——空输出重跑后仍然是空，
  // 拿它当证据会让"比输出"的复核分不清"没变"与"拿不到东西"。
  orphan: sh('grep -rn "orphan" test || echo "(没有任何测试引用)"', fixture),
  rounding: sh(ROUND, fixture),
};

// ── 3. run + 事实 + 任务（走插件自己的回收路径）────────────────────────────────
const run = createRun('示例审计：一次真实跑的测试 run', {
  repo: fixture,
  paths: [srcDir],
  mode: 'describe',
  claim: '两处类别标签是同一套；两位小数四舍五入正确',
});
const scopes = scopesOfRun(run);

for (const strategy of strategyList()) {
  const { facts } = await collectFacts(strategy, scopes);
  for (const fact of facts) {
    recordEvidence(run, { command: fact.command, output: fact.output, ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }), source: `facts:${strategy.id}` });
  }
}

const probe = (id, summary, commandsRun, findings) => {
  const strategy = strategyById(id);
  const task = startTask(run, { label: strategy.label, area: 'src/', prompt: '(示例 run：探针提示词见 dispatch/prompt.ts)', provider: 'spawn', strategy: id, strategyLabel: strategy.label });
  const absorbed = absorbChildResult(run, task, { summary, commandsRun, findings });
  settleTask(run, task, { state: 'ok', ...absorbed });
  return task;
};

probe('architecture', '依赖成环：a 与 b 互相 import', [{ command: evidenceBefore.cycle.command, output: evidenceBefore.cycle.output, exitCode: evidenceBefore.cycle.exitCode }], [
  {
    title: 'a.ts 与 b.ts 互相 import：依赖成环',
    kind: 'architecture',
    severity: 'major',
    area: 'src/',
    where: 'src/b.ts:1',
    cause: "b.ts:1 从 a.ts 取 a，a.ts:1 又从 b.ts 取 b——环一旦被模块初始化路径踩到就是 TDZ/半初始化；判据是两边都在顶层 import 对方",
    repro: ["cd <repo> && grep -n \"from './a\" src/b.ts"],
    expected: '依赖是单向的：b 不反向 import a（或把共享常量提到第三处）',
    observed: evidenceBefore.cycle.output,
    fix: '把 a、b 共用的常量抽到独立模块，或让一边改用具名参数的依赖注入',
    test: '加一条依赖方向断言：src/ 内不允许出现互相 import 的两文件',
    evidenceIndex: 0,
  },
]);

probe('duplication', '两张类别表键相同、值已分叉', [{ command: evidenceBefore.labels.command, output: evidenceBefore.labels.output, exitCode: evidenceBefore.labels.exitCode }], [
  {
    title: '类别标签表两份且已分叉（架构：抽象分层 vs 架构·分层）',
    kind: 'duplication',
    severity: 'major',
    area: 'src/',
    where: 'src/maps-two.ts:3',
    cause: "maps-one.ts:3 写 '架构：抽象分层'，maps-two.ts:3 写 '架构·分层'——两份看起来一样、判据已经不同；这是正在发生的分叉，不是将来的风险",
    repro: ['cd <repo> && grep -n "architecture:" src/maps-one.ts src/maps-two.ts'],
    expected: '同一套类别名只有一份定义，两处引用同一处',
    observed: evidenceBefore.labels.output,
    fix: '把标签表收进单一模块，另一处 import；并加重复检测守住',
    test: '断言两个模块导出的标签表完全相等（或只剩一份定义）',
    evidenceIndex: 0,
  },
]);

// test-gap 方向：一条引用事实工具的产出（复核时重跑不了 → 说不清），一条只读过代码（保持待检查）。
{
  const strategy = strategyById('test-gap');
  const task = startTask(run, { label: strategy.label, area: 'src/', prompt: '(示例 run：探针提示词见 dispatch/prompt.ts)', provider: 'spawn', strategy: 'test-gap', strategyLabel: strategy.label });
  const fact = run.evidence.find((item) => item.source === 'facts:test-gap' && item.command.includes('没有任何测试 import'));
  recordFinding(run, {
    title: 'orphan.ts 与 copy-of-orphan.ts 没有任何测试引用',
    kind: 'test-gap',
    severity: 'minor',
    area: 'src/',
    where: 'src/orphan.ts:1',
    cause: '测试清单事实（宿主工具产出）里，src/ 下只有 a.ts 被 test/a.test.ts 引用；orphan 与它的副本从未被触达',
    repro: ['cd <repo> && grep -rn "orphan" test || echo "(没有任何测试引用)"'],
    expected: '真实链路要么有测试，要么明确标注为不需要测试的入口/工具',
    observed: evidenceBefore.orphan.output,
    fix: '补一条最小测试，或在文件头注明"不对外使用"',
    test: '断言测试目录里至少有一个文件 import 了 orphan.ts',
    evidenceIds: fact ? [fact.id] : [],
    source: task.id,
  });
  const absorbed = absorbChildResult(run, task, {
    summary: '测试面：orphan 与副本没有任何测试引用',
    commandsRun: [],
    findings: [
      {
        title: 'b.ts 的 useA 分支没有测试覆盖（读代码得出的怀疑）',
        kind: 'risk',
        severity: 'minor',
        area: 'src/',
        where: 'src/b.ts:3',
        cause: '读代码看：唯一测试只走 a.ts 的常量，useA/useB 两个函数没有调用点；这条没有跑过，属于怀疑',
      },
    ],
  });
  settleTask(run, task, { state: 'ok', ...absorbed });
}

probe('implementation', '真跑复现：round(1.005, 2) 得到 1', [{ command: evidenceBefore.rounding.command, output: evidenceBefore.rounding.output, exitCode: evidenceBefore.rounding.exitCode }], [
  {
    title: 'round(1.005, 2) 得到 1，声称的两位小数四舍五入不成立',
    kind: 'bug',
    severity: 'blocker',
    area: 'src/round.mjs',
    where: 'src/round.mjs:2',
    cause: '1.005 在二进制里是 1.00499999…，Math.round(v*100)/100 直接把它舍向 1；判据是"乘除 + Math.round"这条写法本身',
    repro: [`cd <repo> && ${ROUND}`],
    expected: '1.01',
    observed: evidenceBefore.rounding.output,
    fix: '改用能表达十进制的写法（如按字符串放大后再四舍五入），并补边界用例',
    test: '断言 round(1.005, 2) === 1.01、round(0.615, 2) === 0.62',
    evidenceIndex: 0,
  },
]);

// ── 3.5 发现的用例：**真的跑一遍**（"每一个方向都要尽可能用真实的用例证明问题确实存在"）──
// 用的是生产那条真路径（`dispatch/run-case.ts`）：用例代码落进被测仓库、真起 `node --test`、
// 输出按证据归档、结论写回那条发现自己身上。面板截图上看到的"用例抓住现象 / 用例通过"就是这么来的。
const { RunStore } = await import(join(ROOT, 'src/pro-tester/persistence/run-store.js'));
const { runFindingCase } = await import(join(ROOT, 'src/pro-tester/dispatch/run-case.js'));
const { caseIo } = await import(join(ROOT, 'src/pro-tester/host/case-io.js'));
const caseStore = new RunStore(join(fixture, '.pro-tester-shot.json'));
caseStore.set(run);

const findingByTitle = (prefix) => {
  const found = run.findings.find((item) => item.title.startsWith(prefix));
  if (!found) throw new Error(`示例 run 里没有以「${prefix}」开头的发现——改数据时别忘了这条`);
  return found;
};

/** 真跑一条发现上的用例，并把结论打出来（脚本自己就是"跑过才说"的示范）。 */
const runCaseOf = async (finding, code) => {
  finding.case = { code };
  const result = await runFindingCase(caseStore, run.id, finding.id, { io: caseIo });
  if (!result.ok) throw new Error(`示例用例没跑起来：${result.reason}`);
  console.log(`  用例「${finding.title.slice(0, 24)}」exit ${result.exitCode} —— ${result.reproduced ? '失败：现象被抓住' : '通过：这条路径当前没问题'}`);
  return result;
};

// 类别表分叉这条：**现在就是失败的**——两份表真的不一致，跑出来就是"现象被抓住"。
await runCaseOf(
  findingByTitle('类别标签表两份'),
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\n\n// 两份表都从源码里读出来比：同一批键，值必须逐字相等（分叉一出现就红）。\nconst labels = (file) => [...readFileSync(file, 'utf8').matchAll(/^\\s*architecture: '([^']+)'/gm)].map((match) => match[1]);\n\ntest('两份类别表不分叉', () => {\n  assert.deepEqual(labels('src/maps-one.ts'), labels('src/maps-two.ts'));\n});\n",
);

// ── 4. 真修一处 + 机械复核（重跑当时的命令，比输出）────────────────────────────
writeFileSync(
  demo.round,
  'export function round(value, digits) {\n  const factor = 10 ** digits;\n  const scaled = Number(`${value}e${digits}`);\n  return Number(`${Math.round(scaled)}e-${digits}`);\n}\n',
);

const rerun = (finding) => {
  const evidence = run.evidence.filter((item) => finding.evidenceIds.includes(item.id));
  // 只重跑**真实 shell 命令**；工具产出的事实（`pro-tester:facts/…`）不是可复跑的 shell 命令。
  const runnable = evidence.find((item) => !item.command.startsWith('pro-tester:'));
  if (!runnable) return { status: 'unclear', note: '当时只留了工具产出的事实，没有可直接重跑的命令', rerunEvidence: null };
  const again = sh(runnable.command, runnable.cwd ?? fixture);
  const changed = again.output !== runnable.output;
  return {
    status: changed ? 'fixed' : 'unfixed',
    note: changed ? `复核输出已从「${runnable.output}」变成「${again.output}」` : `复核输出仍是「${again.output}」`,
    rerunEvidence: again,
  };
};

const checked = [];
// 只复核"非怀疑"的条目；怀疑保持"待检查"（它们本来就没有可复跑的判据）。
for (const item of checklistOf(run)) {
  if (item.status !== 'open' || item.finding.kind === 'risk') continue;
  const task = startTask(run, { label: `复核：${item.finding.title.slice(0, 30)}`, area: item.finding.where ?? item.finding.area, prompt: '(示例 run：复核提示词见 dispatch/check.ts)', provider: 'spawn', checkOf: item.finding.id });
  const result = rerun(item.finding);
  const absorbed = absorbCheckResult(run, task, {
    findingId: item.finding.id,
    status: result.status,
    note: result.note,
    // 复核跑过什么、拿到什么，原样进证据——这是"说不清"与"已修复"都站得住的凭据。
    commandsRun: result.rerunEvidence ? [{ command: result.rerunEvidence.command, output: result.rerunEvidence.output, exitCode: result.rerunEvidence.exitCode }] : [],
  });
  settleTask(run, task, { state: 'ok', ...absorbed });
  checked.push(`${item.finding.title.slice(0, 26)} → ${result.status}`);
}
// 方案：从这批发现推出来的一份可执行测试方案——面板「方案」页签就是这一份（单测 + 端到端）。
// 方案：每条都是**能落盘、能跑的测试用例代码**（面板上逐条可点「运行」）。
run.plan.unit.push(
  {
    id: 'plan_round',
    title: 'round：两位小数的边界（二进制无法精确表示的 1.005）',
    target: '.pro-tester/round.test.mjs',
    code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { round } from '../src/round.mjs';\n\ntest('round(1.005, 2) 是 1.01', () => {\n  assert.equal(round(1.005, 2), 1.01);\n});\n\ntest('round(0.615, 2) 是 0.62', () => {\n  assert.equal(round(0.615, 2), 0.62);\n});\n",
  },
  {
    id: 'plan_labels',
    title: '类别表：两份定义必须逐字相等（分叉一出现就红）',
    code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { LABELS as one } from '../src/maps-one.ts';\nimport { LABELS as two } from '../src/maps-two.ts';\n\ntest('两张类别表不分叉', () => {\n  assert.deepEqual(one, two);\n});\n",
  },
);
run.plan.e2e.push(
  {
    id: 'plan_panel',
    title: '从面板「按描述」开一次测试：事实 → 探针 → 报告里每条问题都能解析到证据',
    command: 'node --test .pro-tester/panel-flow.test.mjs',
    code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { openRun, dispatchProbes, buildReport } from './helpers/panel-flow.mjs';\n\ntest('报告里的每条可复现问题都指得到证据', async () => {\n  const run = await openRun({ description: '按描述测一次' });\n  await dispatchProbes(run);\n  const report = buildReport(run);\n  for (const line of report.reproducible) assert.ok(line.evidenceIds.length > 0, line.title);\n});\n",
  },
);
// 再派一条复核、**故意不结算**：截图要展示"正在核验的那条自己亮着"（发现页的逐条 loading）。
const stillOpen = checklistOf(run).find((item) => item.status === 'open');
if (stillOpen) {
  startTask(run, {
    label: `复核：${stillOpen.finding.title.slice(0, 30)}`,
    area: stillOpen.finding.where ?? stillOpen.finding.area,
    prompt: '(示例 run：复核提示词见 dispatch/check.ts)',
    provider: 'spawn',
    checkOf: stillOpen.finding.id,
  });
}

// round 这条：**修完之后**再跑用例——通过 = 这条路径当前没问题（等级不升级，如实显示）。
await runCaseOf(
  findingByTitle('round(1.005, 2)'),
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { round } from '../src/round.mjs';\n\ntest('round(1.005, 2) 是 1.01', () => {\n  assert.equal(round(1.005, 2), 1.01);\n});\n\ntest('round(0.615, 2) 是 0.62', () => {\n  assert.equal(round(0.615, 2), 0.62);\n});\n",
);

markReported(run);

// ── 5. 真组件渲染 + 无头 Chrome 截图 ───────────────────────────────────────────
const CHROME = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(CHROME)) {
  console.error(`找不到浏览器：${CHROME}（可以用 CHROME_BIN 指定 Chrome/Chromium 的路径）`);
  process.exit(1);
}
mkdirSync(OUT_DIR, { recursive: true });

const page = (body, height) => `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  html,body{margin:0;background:#1b1d21;color:#e6e6e6;font:13px -apple-system,'SF Pro Text','PingFang SC',sans-serif}
  #root{width:460px;height:${height}px;overflow:hidden}
</style></head><body><div id="root">${body}</div>
<!-- 自检：把布局度量写进 DOM，截图后用 --dump-dom 读回来核实"有没有被裁、控件在不在"。 -->
<script>
  window.addEventListener('load', () => {
    const root = document.getElementById('root');
    const scroller = [...root.querySelectorAll('div')].find((el) => el.style && el.style.overflow === 'auto');
    const metrics = {
      viewport: ${height},
      root: root.scrollHeight,
      clipped: root.scrollHeight > ${height} + 2,
      innerContent: scroller ? scroller.scrollHeight : 0,
      innerVisible: scroller ? scroller.clientHeight : 0,
      checked: root.querySelectorAll('input[type=checkbox]:checked').length,
      checkboxes: root.querySelectorAll('input[type=checkbox]').length,
      hasFix: root.innerText.includes('开始修复'),
      hasVerify: root.innerText.includes('校验完成情况'),
      hasRemove: root.innerText.includes('移除'),
      tabs: [...root.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean).slice(0, 8),
      textLength: root.innerText.length,
    };
    const out = document.createElement('div');
    out.id = 'metrics';
    out.textContent = JSON.stringify(metrics);
    document.body.appendChild(out);
  });
</script>
</body></html>`;

const repos = [
  {
    root: fixture,
    name: 'demo',
    branch: 'feature/rounding',
    uncommitted: { staged: 1, unstaged: 2, untracked: 1, files: 4, sample: ['src/round.mjs', 'src/maps-two.ts'] },
    branches: [{ name: 'feature/rounding', current: true, head: 'ab12cd3', subject: '修四舍五入', date: '2026-10-02' }],
    commits: [{ sha: 'ab12cd34ef', short: 'ab12cd3', subject: '抽公共常量', author: 'T', date: '2026-10-01' }],
  },
];
const noop = async () => ({ run: null, parallelism: { available: true, providers: ['spawn'] } });
const state = () => ({ run, parallelism: { available: true, providers: ['spawn'] } });
const shots = [
  ['panel-new.png', createElement(ProTesterPanel, { call: noop, state: { run: null, parallelism: { available: true, providers: ['spawn'] } }, repos, cwd: fixture }), 980, false],
  ['panel-process.png', createElement(ProTesterPanel, { call: async () => state(), state: state(), initialTab: 'process' }), 1120, false],
  // 发现页就是"发现 + 待检查"合起来的那一份：等级、复核状态、三个动作、逐条移除都在这里。
  ['panel-findings.png', createElement(ProTesterPanel, { call: async () => state(), state: state(), initialTab: 'findings' }), 1520, false],
  // 说明那颗 ⓘ 点开的样子：**全局弹窗**（遮罩 + 居中对话框），解释文案都在这里，清单上不再铺一段。
  [
    'panel-help.png',
    createElement('div', { style: { padding: 12 } }, createElement(FindingsTab, { run, sessionId: 'shot', busy: false, act: noop, openFinding: '', onToggle: () => undefined, initialHelp: true })),
    760,
    true, // 弹窗是 fixed 的：它盖住整屏，身后那份清单本来就比视口长——这张图要的就是弹窗本身。
  ],
  // 展开一条带用例的发现：代码、落点、跑法与「跑用例」按钮都在卡片里（用例**跟着发现走**）。
  [
    'panel-case.png',
    createElement(FindingsTab, { run, sessionId: 'shot', busy: false, act: noop, openFinding: findingByTitle('类别标签表两份').id, onToggle: () => undefined }),
    // 高度跟着卡片长：这张图要的是**一条带用例的发现整卡**（等级 chip、用例块、回话都在里面），
    // 裁掉一半就正好把这张图要说的事裁掉了——脚本会在内容超出视口时自己警告，这里一次给够。
    1700,
    false,
  ],
  // 「方案」页签：功能先清掉了（用户拍的决定）——这张图拍的就是它现在的样子（说明 + TODO），不是漏做。
  ['panel-plan.png', createElement(ProTesterPanel, { call: async () => state(), state: state(), initialTab: 'plan' }), 620, false],
];

const chrome = (args) => execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', ...args], { stdio: 'pipe', encoding: 'utf8' });

for (const [file, element, height, allowClip] of shots) {
  const htmlPath = join(fixture, file.replace('.png', '.html'));
  writeFileSync(htmlPath, page(renderToStaticMarkup(element), height));
  chrome(['--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=460,${height}`, `--screenshot=${join(OUT_DIR, file)}`, `file://${htmlPath}`]);
  // 自检：读回布局度量，确认没有裁掉内容、关键控件都在。
  const dom = chrome(['--virtual-time-budget=500', '--dump-dom', `file://${htmlPath}`]);
  const metrics = /<div id="metrics">([^<]*)<\/div>/.exec(dom)?.[1];
  console.log(`docs/assets/${file}  ${metrics ?? '(没有读到自检数据)'}`);
  if (metrics && JSON.parse(metrics).clipped && !allowClip) console.warn(`  [警告] ${file} 内容超出视口，可能被裁——调大 height 再跑`);
}

console.log(`\n截图完成（${shots.length} 张）。复核结论（脚本机械化重跑取证）：`);
for (const line of checked) console.log(`  - ${line}`);
console.log(`\n临时仓库：${fixture}（保留，方便对照；截图脚本每次重建）`);
