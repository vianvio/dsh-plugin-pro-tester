/**
 * 生成文档与商店展示用的面板截图：**真组件 + 真命令 + 真浏览器**。
 *
 * 每一步都真的执行，不是画的：
 * 1. 用唯一夹具构造器（`test/helpers/analysis-fixture.ts`）在临时目录建演示仓库；
 * 2. 用插件自己的**事实工具**采集客观事实（规模 / 依赖 / 重复 / 测试面等）；
 * 3. 真跑命令采证据，走 `absorbChildResult` 归档成发现（证据等级由宿主推）；
 * 4. 真的修一处 `round`，真重跑复核命令，同时演示「已修复 / 仍未修复 / 说不清 / 核验中 / 需人工确认」；
 * 5. 给两条发现各挂一段**可执行用例**并走 `dispatch/run-case.ts` 真跑一遍（抓住现象 vs 通过）；
 * 6. 用**最新版 v0.3.0 面板真实组件**以宽屏工作区（1080px · DSH 深色主题）渲染，
 *    无头 Chrome 先量内容高度、再按实际高度 2x 截图到 `docs/assets/`（零裁剪、零多余留白）。
 *
 * 运行：`npm run screenshots`（需要 Chrome 或 Chromium；可用 CHROME_BIN 指定）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs', 'assets');
const { ProTesterPanel } = await import(join(ROOT, 'src/pro-tester/panel/index.js'));
const { FindingsTab } = await import(join(ROOT, 'src/pro-tester/panel/tabs/findings.js'));
const { ProcessTab } = await import(join(ROOT, 'src/pro-tester/panel/tabs/process.js'));
const { GovernancePanel } = await import(join(ROOT, 'src/pro-tester/panel/governance.js'));
const { WORKSPACE_STYLE } = await import(join(ROOT, 'src/pro-tester/panel/workspace-style.js'));
const { PANEL_KEYFRAMES } = await import(join(ROOT, 'src/pro-tester/panel/parts.js'));
const { Icon } = await import(join(ROOT, 'src/pro-tester/panel/icons.js'));
const { COLORS } = await import(join(ROOT, 'src/pro-tester/panel/theme.js'));
const {
  createRun,
  pushEvent,
  recordCheckResult,
  recordEvidence,
  recordFinding,
  markReported,
  settleTask,
  startTask,
} = await import(join(ROOT, 'src/pro-tester/persistence/mutations.js'));
const { absorbCheckResult, absorbChildResult } = await import(join(ROOT, 'src/pro-tester/dispatch/absorb.js'));
const { collectFacts } = await import(join(ROOT, 'src/pro-tester/analysis/collect.js'));
const { scopesOfRun } = await import(join(ROOT, 'src/pro-tester/analysis/scope.js'));
const { strategyById } = await import(join(ROOT, 'src/pro-tester/analysis/registry.js'));
const { PROBE_STRATEGIES } = await import(join(ROOT, 'src/pro-tester/domain/strategy.js'));
const { checklistOf } = await import(join(ROOT, 'src/pro-tester/domain/checklist.js'));
const { makeAnalysisFixture } = await import(join(ROOT, 'test/helpers/analysis-fixture.js'));
const { RunStore } = await import(join(ROOT, 'src/pro-tester/persistence/run-store.js'));
const { runFindingCase } = await import(join(ROOT, 'src/pro-tester/dispatch/run-case.js'));
const { caseIo } = await import(join(ROOT, 'src/pro-tester/host/case-io.js'));

const sh = (command, cwd) => {
  try {
    const stdout = execFileSync('bash', ['-lc', command], { cwd, encoding: 'utf8' });
    return { command, cwd, output: stdout.trim(), exitCode: 0 };
  } catch (error) {
    return { command, cwd, output: `${error.stdout ?? ''}${error.stderr ?? ''}`.trim(), exitCode: error.status ?? 1 };
  }
};

// ── 1. 临时仓库：唯一构造器（test/helpers/analysis-fixture.ts）──────────────────
const demo = makeAnalysisFixture();
const fixture = demo.root;
const srcDir = demo.srcDir;

// ── 2. 真跑命令采证据 ─────────────────────────────────────────────────────────
const ROUND = 'node --input-type=module -e "const {round}=await import(\'./src/round.mjs\');console.log(round(1.005,2))"';
const evidenceBefore = {
  cycle: sh("grep -n \"from './a\" src/b.ts", fixture),
  labels: sh('grep -n "architecture:" src/maps-one.ts src/maps-two.ts', fixture),
  orphan: sh('grep -rn "orphan" test || echo "(没有任何测试引用)"', fixture),
  rounding: sh(ROUND, fixture),
};

// ── 3. run + 事实 + 任务 + 完整时间线事件 ──────────────────────────────────────
const run = createRun('示例审计：一次真实跑的测试 run', {
  repo: fixture,
  paths: [srcDir],
  mode: 'describe',
  claim: '两处类别标签是同一套；两位小数四舍五入正确',
});
const scopes = scopesOfRun(run);
let clock = Date.now() - 300_000;
const tick = (deltaMs = 4_000) => {
  clock += deltaMs;
  return clock;
};
const logEvent = (phase, message, data) => {
  pushEvent(run, phase, message, data);
  const last = run.events.at(-1);
  if (last) last.at = tick();
  return last;
};

for (const id of PROBE_STRATEGIES) {
  const strategy = strategyById(id);
  const { facts } = await collectFacts(strategy, scopes);
  for (const fact of facts) {
    recordEvidence(run, {
      command: fact.command,
      output: fact.output,
      ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }),
      source: `facts:${strategy.id}`,
    });
  }
  if (facts.length > 0 && ['architecture', 'duplication', 'test-gap'].includes(id)) {
    logEvent('recon', `已采集「${strategy.label}」客观事实（${facts.length} 条）`, { strategy: id, facts: facts.length });
  }
}

const probe = (id, summary, commandsRun, findings) => {
  const strategy = strategyById(id);
  const task = startTask(run, {
    label: strategy.label,
    area: 'src/',
    prompt: '(示例 run：探针提示词见 dispatch/prompt.ts)',
    provider: 'spawn',
    strategy: id,
    strategyLabel: strategy.label,
  });
  task.startedAt = tick(2_000);
  const absorbed = absorbChildResult(run, task, { summary, commandsRun, findings });
  settleTask(run, task, { state: 'ok', ...absorbed });
  task.endedAt = tick(8_000);
  const ev = logEvent('dispatch', `探针完成：${strategy.label}（${task.commandsRun} 条命令 / ${task.findingIds.length} 条发现）`, { task: task.id });
  return { task, ev };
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

{
  const strategy = strategyById('test-gap');
  const task = startTask(run, {
    label: strategy.label,
    area: 'src/',
    prompt: '(示例 run：探针提示词见 dispatch/prompt.ts)',
    provider: 'spawn',
    strategy: 'test-gap',
    strategyLabel: strategy.label,
  });
  task.startedAt = tick(2_000);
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
  task.endedAt = tick(8_000);
  logEvent('dispatch', `探针完成：${strategy.label}（${task.commandsRun} 条命令 / ${task.findingIds.length} 条发现）`, { task: task.id });
}

const behaviorProbe = probe('behavior', '真跑复现：round(1.005, 2) 得到 1', [{ command: evidenceBefore.rounding.command, output: evidenceBefore.rounding.output, exitCode: evidenceBefore.rounding.exitCode }], [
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

probe('contract', '检测到公开导出字段命名口径差异，建议人工确认是否保留兼容别名', [], [
  {
    title: '对外导出别名 roundMoney 与文档约定 round 需确认兼容性策略',
    kind: 'risk',
    severity: 'major',
    area: 'src/round.mjs',
    where: 'src/round.mjs:1',
    cause: 'src/round.mjs:1 仅导出 round，未提供历史调用方可能依赖的 roundMoney 别名；是否需要保留向后兼容需由维护者拍板',
    fix: '若外部调用方仍在使用旧名，补充 re-export 别名并标 @deprecated；否则在变更说明中明确移除',
    test: '断言 package 入口导出的公开符号集合与对外契约测试一致',
  },
]);

probe('security', '静态安全线索核对完成：未发现高危命令拼接或密钥外泄', [], []);
probe('lifecycle', '句柄与释放面检查完成：无常驻定时器或未注销监听', [], []);
{
  const perf = strategyById('performance');
  const failedTask = startTask(run, {
    label: perf.label,
    area: 'src/',
    prompt: '(示例 run：模拟单个探针超时失败以展示一键补跑)',
    provider: 'spawn',
    strategy: 'performance',
    strategyLabel: perf.label,
  });
  failedTask.startedAt = tick(2_000);
  settleTask(run, failedTask, { state: 'failed', error: '基准脚本超时（可在方向条一键补跑）' });
  failedTask.endedAt = tick(10_000);
  logEvent('dispatch', `探针失败：${perf.label}（基准脚本超时）`, { task: failedTask.id });
}

// ── 3.5 发现的用例：真跑一遍（走生产 dispatch/run-case.ts）─────────────────────
const caseStore = new RunStore(join(fixture, '.pro-tester-shot.json'));
caseStore.set(run);

const findingByTitle = (prefix) => {
  const found = run.findings.find((item) => item.title.startsWith(prefix));
  if (!found) throw new Error(`示例 run 里没有以「${prefix}」开头的发现`);
  return found;
};

const runCaseOf = async (finding, code) => {
  finding.case = { code };
  const result = await runFindingCase(caseStore, run.id, finding.id, { io: caseIo });
  if (!result.ok) throw new Error(`示例用例没跑起来：${result.reason}`);
  console.log(`  用例「${finding.title.slice(0, 24)}」exit ${result.exitCode} —— ${result.reproduced ? '失败：现象被抓住' : '通过：这条路径当前没问题'}`);
  return result;
};

await runCaseOf(
  findingByTitle('类别标签表两份'),
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\n\n// 两份表都从源码里读出来比：同一批键，值必须逐字相等（分叉一出现就红）。\nconst labels = (file) => [...readFileSync(file, 'utf8').matchAll(/^\\s*architecture: '([^']+)'/gm)].map((match) => match[1]);\n\ntest('两份类别表不分叉', () => {\n  assert.deepEqual(labels('src/maps-one.ts'), labels('src/maps-two.ts'));\n});\n",
);

// ── 4. 真修一处 + 机械复核 + 人工裁决示例 ─────────────────────────────────────
writeFileSync(
  demo.round,
  'export function round(value, digits) {\n  const scaled = Number(`${value}e${digits}`);\n  return Number(`${Math.round(scaled)}e-${digits}`);\n}\n',
);

const rerun = (finding) => {
  const evidence = run.evidence.filter((item) => finding.evidenceIds.includes(item.id));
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

const contractFinding = findingByTitle('对外导出别名');
recordCheckResult(run, contractFinding.id, {
  status: 'manual',
  note: '请确认是否需要为历史调用方保留 roundMoney 别名导出：点「确认要修」将放回修复队列，点「不修」保留现状。',
});

const checked = [];
for (const item of checklistOf(run)) {
  if (item.status !== 'open' || item.finding.kind === 'risk') continue;
  const task = startTask(run, {
    label: `复核：${item.finding.title.slice(0, 30)}`,
    area: item.finding.where ?? item.finding.area,
    prompt: '(示例 run：复核提示词见 dispatch/check.ts)',
    provider: 'spawn',
    checkOf: item.finding.id,
  });
  task.startedAt = tick(2_000);
  const result = rerun(item.finding);
  const absorbed = absorbCheckResult(run, task, {
    findingId: item.finding.id,
    status: result.status,
    note: result.note,
    commandsRun: result.rerunEvidence ? [{ command: result.rerunEvidence.command, output: result.rerunEvidence.output, exitCode: result.rerunEvidence.exitCode }] : [],
  });
  settleTask(run, task, { state: 'ok', ...absorbed });
  task.endedAt = tick(3_000);
  logEvent('verify', `复核完成：${item.finding.title.slice(0, 26)} → ${result.status}`, { task: task.id });
  checked.push(`${item.finding.title.slice(0, 26)} → ${result.status}`);
}

const stillOpen = checklistOf(run).find((item) => item.status === 'open');
if (stillOpen) {
  const runningCheck = startTask(run, {
    label: `复核：${stillOpen.finding.title.slice(0, 30)}`,
    area: stillOpen.finding.where ?? stillOpen.finding.area,
    prompt: '(示例 run：复核提示词见 dispatch/check.ts)',
    provider: 'spawn',
    checkOf: stillOpen.finding.id,
  });
  runningCheck.startedAt = tick(2_000);
}

await runCaseOf(
  findingByTitle('round(1.005, 2)'),
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { round } from '../../../src/round.mjs';\n\ntest('round(1.005, 2) 是 1.01', () => {\n  assert.equal(round(1.005, 2), 1.01);\n});\n\ntest('round(0.615, 2) 是 0.62', () => {\n  assert.equal(round(0.615, 2), 0.62);\n});\n",
);

markReported(run);

// ── 5. 场景与套件基线示例数据（供「场景与套件基线」抽屉截图）─────────────────
const baselineSnapshot = {
  repo: fixture,
  scenarios: [
    {
      id: 'sc_probe_flow',
      name: '按提交记录发起多方向探测并产出带证据报告',
      steps: ['勾选未提交改动', '并行采集事实与派探针', '按实跑输出分级', '报告落盘与回执'],
      expected: '已验证发现均绑定真实命令输出，报告自动写入 .pro-tester/reports/',
      status: 'confirmed',
      at: Date.now() - 86_400_000,
    },
    {
      id: 'sc_fix_verify',
      name: '人工裁决 + 逐条修复监督 + 自动分批复核闭环',
      steps: ['人工确认待修条目', '点开始修复唤醒主会话', '逐条推进直至落定', '分批复核写回结论'],
      expected: '清单条目全部具备明确归宿，复核阶段不混入新问题',
      status: 'confirmed',
      at: Date.now() - 43_200_000,
    },
    {
      id: 'sc_gov_gate',
      name: '测试套件治理：重复碎片合并与覆盖率门禁验收',
      steps: ['盘点 .pro-tester/cases/', '合并同模块碎片', '实跑覆盖率命令', '核验 E2E≥70% / 总≥85%'],
      expected: '覆盖率均达标且零野生残留文件',
      status: 'proposed',
      at: Date.now() - 3_600_000,
    },
  ],
  cases: [],
  suite: {
    cases: [
      {
        path: '.pro-tester/cases/e2e/probe-pipeline.test.ts',
        kind: 'e2e',
        purpose: '验证按提交记录并发探针、证据分级与报告落盘完整闭环',
        missingHeader: false,
        scenarioId: 'sc_probe_flow',
        command: 'node --import tsx --test .pro-tester/cases/e2e/probe-pipeline.test.ts',
        lines: 86,
        tests: 3,
        asserts: 11,
        modules: ['src/pro-tester/dispatch/pool.ts', 'src/pro-tester/reporting/markdown.ts'],
        fragment: false,
        zeroAsserts: false,
      },
      {
        path: '.pro-tester/cases/e2e/verify-lifecycle.test.ts',
        kind: 'e2e',
        purpose: '验证修复投递、人工裁决 pro-tester/resolve 与分批复核全生命周期',
        missingHeader: false,
        scenarioId: 'sc_fix_verify',
        command: 'node --import tsx --test .pro-tester/cases/e2e/verify-lifecycle.test.ts',
        lines: 112,
        tests: 4,
        asserts: 14,
        modules: ['src/pro-tester/panel-rpc/handlers.ts', 'src/pro-tester/domain/checklist.ts'],
        fragment: false,
        zeroAsserts: false,
      },
      {
        path: '.pro-tester/cases/unit/fix-loop.test.ts',
        kind: 'unit',
        purpose: '验证修复监督四条解除路径与逐条催办文案',
        missingHeader: false,
        command: 'node --import tsx --test .pro-tester/cases/unit/fix-loop.test.ts',
        lines: 64,
        tests: 6,
        asserts: 15,
        modules: ['src/pro-tester/domain/fix-loop.ts'],
        fragment: false,
        zeroAsserts: false,
      },
    ],
    e2e: 2,
    unit: 1,
    missingHeaders: 0,
    zeroAsserts: 0,
    fragments: 0,
    strayFiles: [],
    overlaps: [],
  },
  coverage: {
    e2e: 0.764,
    total: 0.882,
    command: "node --import tsx --test --experimental-test-coverage --test-coverage-include='src/**' test/*.test.ts .pro-tester/cases/e2e/*.test.ts .pro-tester/cases/unit/*.test.ts",
    output: 'all files | 88.24% | e2e 76.41%',
    at: Date.now() - 1_800_000,
  },
  updatedAt: Date.now() - 1_800_000,
};

// ── 6. 真组件渲染 + 无头 Chrome 自动贴合高度截图（1080px · DSH 深色主题）────────
const CHROME = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(CHROME)) {
  console.error(`找不到浏览器：${CHROME}（可以用 CHROME_BIN 指定 Chrome/Chromium 的路径）`);
  process.exit(1);
}
mkdirSync(OUT_DIR, { recursive: true });
rmSync(join(OUT_DIR, 'panel-plan.png'), { force: true });

const WIDTH = 1080;

const page = (body, height) => `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  html,body{margin:0;background:#151517;color:#f0f0f2;font:13px/1.6 -apple-system,'SF Pro Text','PingFang SC',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  #root{width:${WIDTH}px;height:${height}px;overflow:hidden;display:flex;flex-direction:column}
</style></head><body data-ds-dark-theme="true"><div id="root">${body}</div>
<script>
  window.addEventListener('load', () => {
    const root = document.getElementById('root');
    const main = root.querySelector('.pt-main');
    const topbar = root.querySelector('.pt-topbar');
    const content = root.querySelector('.pt-content');
    const wizardBody = root.querySelector('.pt-wizard-body');
    const extraWizard = wizardBody ? Math.max(0, wizardBody.scrollHeight - wizardBody.clientHeight) : 0;
    const contentHeight = Math.ceil((topbar ? topbar.offsetHeight : 0) + (content ? content.scrollHeight : (main ? main.scrollHeight : root.scrollHeight)) + extraWizard);
    const topbarDisplay = topbar ? getComputedStyle(topbar).display : 'missing';
    const styleBytes = [...root.querySelectorAll('style')].reduce((n, el) => n + (el.textContent?.length || 0), 0);
    const metrics = {
      width: ${WIDTH},
      viewport: ${height},
      contentHeight,
      clipped: contentHeight > ${height} + 4,
      topbarDisplay,
      styleBytes,
      findings: root.querySelectorAll('.pt-finding').length,
      events: root.querySelectorAll('.pt-event').length,
      directions: root.querySelectorAll('.pt-direction-row').length,
    };
    const out = document.createElement('div');
    out.id = 'metrics';
    out.textContent = JSON.stringify(metrics);
    document.body.appendChild(out);
  });
</script>
</body></html>`;

const wrapWorkspace = (content, { baselineOpen = false, title = '测试专家' } = {}) =>
  createElement(
    'div',
    { className: 'pt-app pt-embedded', 'aria-label': title },
    createElement('style', null, `${PANEL_KEYFRAMES}${WORKSPACE_STYLE}`),
    createElement(
      'header',
      { className: 'pt-topbar' },
      createElement(
        'div',
        { className: 'pt-topbar-left' },
        createElement('span', { className: 'pt-brand' }, createElement(Icon, { name: 'scan', size: 16 }), title),
        createElement(
          'button',
          { type: 'button', className: 'pt-nav-button', 'aria-expanded': baselineOpen, 'aria-pressed': baselineOpen },
          createElement(Icon, { name: 'layers', size: 15 }),
          '场景与套件基线',
        ),
      ),
      createElement(
        'div',
        { className: 'pt-connection', role: 'status' },
        createElement('span', { className: 'pt-dot', style: { background: COLORS.ok } }),
        '并行可用 · spawn',
      ),
    ),
    createElement('main', { className: 'pt-main' }, createElement('div', { className: 'pt-content' }, content)),
  );

const repos = [
  {
    root: fixture,
    name: 'demo-service',
    branch: 'feature/rounding-fix',
    uncommitted: { staged: 1, unstaged: 2, untracked: 1, files: 4, sample: ['src/round.mjs', 'src/maps-two.ts', 'src/b.ts', 'test/round.test.ts'] },
    branches: [
      { name: 'feature/rounding-fix', current: true, head: 'ab12cd3', subject: '修复十进制四舍五入与标签表对齐', date: '2026-11-30' },
      { name: 'main', current: false, head: '90ef12a', subject: 'chore: 初始化核心模块', date: '2026-11-28' },
    ],
    commits: [
      { sha: 'ab12cd34ef', short: 'ab12cd3', subject: 'feat: 统一类别映射表与导出契约', author: 'vian', date: '2026-11-30' },
      { sha: '78bc9012de', short: '78bc901', subject: 'fix: 调整金额四舍五入边界处理', author: 'vian', date: '2026-11-29' },
      { sha: '45aa6789bc', short: '45aa678', subject: 'refactor: 拆分模块依赖并补充测试', author: 'vian', date: '2026-11-28' },
    ],
  },
];

const noop = async () => ({ run: null, parallelism: { available: true, providers: ['spawn'] } });
const state = () => ({ run, parallelism: { available: true, providers: ['spawn'] } });

// 用例详情聚焦视图：只展示带可执行用例的两条（第一条展开看代码、判词与证据，第二条展示已通过）
const caseRun = {
  ...run,
  findings: [findingByTitle('类别标签表两份'), findingByTitle('round(1.005, 2)')],
};

// [文件名, React元素, 固定高度(null=自动贴合内容高度), allowClip]
const shots = [
  ['panel-new.png', createElement(ProTesterPanel, { call: noop, state: { run: null, parallelism: { available: true, providers: ['spawn'] } }, repos, cwd: fixture }), 980, false],
  ['panel-directions.png', createElement(ProTesterPanel, { call: async () => state(), state: state(), initialTab: 'directions' }), null, false],
  ['panel-findings.png', createElement(ProTesterPanel, { call: async () => state(), state: state(), initialTab: 'findings' }), null, false],
  [
    'panel-case.png',
    wrapWorkspace(
      createElement(FindingsTab, {
        run: caseRun,
        sessionId: 'shot',
        busy: false,
        act: noop,
        openFinding: findingByTitle('类别标签表两份').id,
        onToggle: () => undefined,
      }),
    ),
    null,
    false,
  ],
  [
    'panel-baseline.png',
    wrapWorkspace(
      createElement(
        'section',
        { className: 'pt-box pt-baseline-drawer', 'aria-label': '场景与套件基线' },
        createElement(GovernancePanel, {
          call: async () => baselineSnapshot,
          cwd: fixture,
          sessionId: 'shot',
          state: baselineSnapshot,
          onStartGovernance: () => undefined,
          onClose: () => undefined,
        }),
      ),
      { baselineOpen: true },
    ),
    null,
    false,
  ],
  [
    'panel-process.png',
    wrapWorkspace(
      createElement(ProcessTab, {
        run,
        initialOpen: behaviorProbe.ev?.at,
      }),
    ),
    null,
    false,
  ],
  [
    'panel-help.png',
    wrapWorkspace(
      createElement(FindingsTab, {
        run,
        sessionId: 'shot',
        busy: false,
        act: noop,
        openFinding: '',
        onToggle: () => undefined,
        initialHelp: true,
      }),
    ),
    760,
    true,
  ],
];

const chrome = (args) => execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', ...args], { stdio: 'pipe', encoding: 'utf8' });

for (const [file, element, fixedHeight, allowClip] of shots) {
  const htmlPath = join(fixture, file.replace('.png', '.html'));
  const markup = renderToStaticMarkup(element);
  let targetHeight = fixedHeight ?? 1800;
  if (fixedHeight === null) {
    // 第一轮先用充裕高度测量实际内容高度，再按实测高度精准截图，避免裁剪或底部大面积空白。
    writeFileSync(htmlPath, page(markup, 2400));
    const probeDom = chrome(['--virtual-time-budget=500', '--dump-dom', `file://${htmlPath}`]);
    const probeMetrics = /<div id="metrics">([^<]*)<\/div>/.exec(probeDom)?.[1];
    if (probeMetrics) {
      const measured = JSON.parse(probeMetrics).contentHeight;
      targetHeight = Math.max(520, Math.min(2200, measured + 20));
    }
  }
  writeFileSync(htmlPath, page(markup, targetHeight));
  chrome(['--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${WIDTH},${targetHeight}`, `--screenshot=${join(OUT_DIR, file)}`, `file://${htmlPath}`]);
  const dom = chrome(['--virtual-time-budget=500', '--dump-dom', `file://${htmlPath}`]);
  const metrics = /<div id="metrics">([^<]*)<\/div>/.exec(dom)?.[1];
  console.log(`docs/assets/${file}  ${metrics ?? '(没有读到自检数据)'}`);
  if (metrics) {
    const parsed = JSON.parse(metrics);
    if (parsed.topbarDisplay !== 'flex' || parsed.styleBytes < 5000) {
      throw new Error(`${file} 样式未生效（topbarDisplay=${parsed.topbarDisplay}, styleBytes=${parsed.styleBytes}）`);
    }
    if (parsed.clipped && !allowClip) console.warn(`  [警告] ${file} 内容超出视口，可能被裁`);
  }
}

console.log(`\n截图完成（${shots.length} 张）。复核结论（脚本机械化重跑取证）：`);
for (const line of checked) console.log(`  - ${line}`);
console.log(`\n临时仓库：${fixture}`);
