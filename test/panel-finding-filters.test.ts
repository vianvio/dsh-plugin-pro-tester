/**
 * 「发现」页那四行筛选标签的判据：**状态 / 证据 / 类别 / 方向**。
 *
 * 用户拍过的样子（真反馈）："这里直接做成筛选标签即可，开头的发现(52)就不需要了，底下的已移除 52
 * （点开可恢复）也不用了，对应的回到清单按钮也不需要了，都可以通过筛选过滤实现"——于是：
 *
 * * 抬头那行只读统计（`已验证 0 · 仅静态 52 · 待检查 0 · 已移除 52`）变成**能点的标签**；
 * * "看被移除的"从一支独立清单 + 一颗切换按钮，变成状态那根轴上的一个取值（「已移除」/「清单」）。
 *
 * 这里钉的是这个模型的四条底线：默认不画被移除的、计数是分面的、证据轴的"有用例/抓住"与报告同口径、
 * 一个取值一条判据（不重复实现 domain 的判断）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN, directionOf } from '../src/pro-tester/domain/run.js';
import { checkItemOf } from '../src/pro-tester/domain/checklist.js';
import { activeLabels, directionEntries, evidenceEntries, kindEntries, matches, poolSize, stateEntries, visible, type FilterItem, type FilterPicks } from '../src/pro-tester/panel/finding-filters.js';
import { recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';

/**
 * 四条发现，把四根轴都铺开：
 *
 * 1. 一号：**已验证**（有证据）+ 复核成「已修复」+ 用例跑挂（**抓住**）—— 架构探针找出来的；
 * 2. 二号：仅静态 + 待检查 + 没有用例 —— 宿主自己记的；
 * 3. 三号：**被移除**（清单上不该再画它）+ 有可执行用例但**没跑过**（"有用例"算它、"抓住"不算）；
 * 4. 四号：有可执行用例且**跑通过** —— 通过不算抓住（那是"这条路径当前没问题"）。
 */
function runWithFour(): Run {
  const run = EMPTY_RUN('run_filters', '筛选', { paths: ['src'], mode: 'describe', targets: [] });
  const task = startTask(run, { label: '架构探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  const evidence = recordEvidence(run, { command: 'node probe.mjs', output: 'handoffAttached=false', exitCode: 1, source: task.id });
  // **at 显式给**：四条发现若挤在同一毫秒里（跑得快时常态），面板的排序（`at` 相同 → 按标题）就会交给
  // 默认 locale 的汉字排序（一二三四会排成二四一三），这条测试的期望序跟着变成掷骰子——
  // 一次真事故：它绿过一次、又在同一份代码上红过一次，问题不在产品而在"材料没定死"。
  recordFinding(run, { title: '一号：用例抓住了现象', kind: 'bug', severity: 'blocker', area: 'handoff', cause: 'c', source: task.id, evidenceIds: [evidence.id] }, 1_000);
  recordFinding(run, { title: '二号：只读过代码', kind: 'risk', severity: 'minor', area: 'lock', cause: 'c', source: 'host' }, 1_001);
  recordFinding(run, { title: '三号：已经移除的那条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host' }, 1_002);
  recordFinding(run, { title: '四号：用例跑通过了', kind: 'test-gap', severity: 'minor', area: 't', cause: 'c', source: 'host' }, 1_003);
  settleTask(run, task, { state: 'ok' });
  const [one, , three, four] = run.findings;
  one!.case = { code: 'test(1)', run: { at: 1, exitCode: 1, evidenceId: evidence.id, command: 'node --test x' } };
  three!.case = { code: 'test(2)' };
  four!.case = { code: 'test(3)', run: { at: 2, exitCode: 0, evidenceId: 'ev_pass', command: 'node --test y' } };
  run.checklist = { results: { [one!.id]: { status: 'fixed', at: 1 }, [three!.id]: { status: 'unfixed', at: 2 } }, dismissed: [three!.id] };
  return run;
}

/** 面板实际用的那份材料（判据在 domain：`checkItemOf` / `dismissed` / `directionOf`）。 */
function items(run: Run): FilterItem[] {
  const dismissed = new Set(run.checklist?.dismissed ?? []);
  return [...run.findings].sort((left, right) => left.at - right.at || left.title.localeCompare(right.title)).map((finding) => ({ ...checkItemOf(run, finding), dismissed: dismissed.has(finding.id), direction: directionOf(run, finding.source) }));
}

/** 一份 picks：默认就是面板打开时的样子（清单 / 其余三根轴不筛）。 */
const picks = (over: Partial<FilterPicks> = {}): FilterPicks => ({ state: 'checklist', evidence: null, kind: null, direction: null, ...over });
const titles = (list: FilterItem[]) => list.map((item) => item.finding.title);
const pairs = (entries: { label: string; count: number }[]) => entries.map((entry) => [entry.label, entry.count]);
const labels = (entries: { label: string }[]) => entries.map((entry) => entry.label);

test('状态那根轴：默认画清单（被移除的不占版面），点「已移除」才看它们——不再是另一支清单', () => {
  const run = runWithFour();
  const all = items(run);
  assert.deepEqual(titles(visible(all, picks())), ['一号：用例抓住了现象', '二号：只读过代码', '四号：用例跑通过了'], '默认 = 清单：被移除的三号不画');
  assert.deepEqual(titles(visible(all, picks({ state: 'dismissed' }))), ['三号：已经移除的那条'], '点「已移除」：只剩被移除的那一条（在那里逐条恢复）');
  assert.deepEqual(titles(visible(all, picks({ state: 'fixed' }))), ['一号：用例抓住了现象'], '点「已修复」：只剩复核成已修复的');

  // 行上的标签：清单（默认/复位那支）永远在；0 条的复核状态不画；一条都没移除时「已移除」也不画。
  assert.deepEqual(pairs(stateEntries(all, picks())), [['清单', 3], ['待检查', 2], ['已修复', 1], ['已移除', 1]], '各支加起来正好是这份清单：2 待检查 + 1 已修复 + 1 已移除');
  const clean = all.map((item) => ({ ...item, dismissed: false }));
  assert.deepEqual(labels(stateEntries(clean, picks())), ['清单', '待检查', '已修复', '仍未修复'], '没有一条被移除时「已移除」那颗标签不画（点了只会空热闹）');
  assert.deepEqual(labels(stateEntries(all, picks({ state: 'dismissed' }))), ['清单', '待检查', '已修复', '已移除'], '选着「已移除」时这一行照样是满的：自己那根轴放掉再数');
});

test('计数是分面的：别的轴筛掉的数跟着收窄，自己那根轴不会把自己数成 0', () => {
  const run = runWithFour();
  const all = items(run);
  // 方向筛到宿主那 2 条：状态行与证据行都只算这 2 条。
  const host = picks({ direction: '宿主' });
  assert.deepEqual(pairs(stateEntries(all, host)), [['清单', 2], ['待检查', 2], ['已移除', 1]], '方向筛过之后，状态行只剩这一批（+被移除的那条）');
  assert.deepEqual(pairs(evidenceEntries(all, host)), [['已验证', 0], ['仅静态', 2], ['有用例', 1], ['抓住', 0]], '同理：这一批里没有已验证的');
  // 「全部」上的数 = 这一根轴放掉之后还剩几条。
  assert.equal(poolSize(all, host, 'direction'), 3, '方向放掉 = 清单上的 3 条');
  assert.equal(poolSize(all, host, 'state'), 3, '状态放掉、方向照筛 = 宿主那 3 条（含被移除的那条）');
});

test('证据那根轴：有用例 / 抓住 与报告那行用例统计同口径（没代码的不算有用例，没跑过的不算抓住）', () => {
  const run = runWithFour();
  const all = items(run);
  assert.deepEqual(pairs(evidenceEntries(all, picks())), [['已验证', 1], ['仅静态', 2], ['有用例', 2], ['抓住', 1]], '清单上 3 条里：1 条验证过、2 条有可执行用例、只有 1 条真跑挂（跑通过的不算抓住）');
  assert.deepEqual(pairs(evidenceEntries(all, picks({ state: 'dismissed' }))), [['已验证', 0], ['仅静态', 1], ['有用例', 1], ['抓住', 0]], '被移除的那条有用例、但没跑过：算「有用例」，不算「抓住」');

  // 一根轴上的取值可以**同时**占几个（有代码 + 跑挂 = 有用例 + 抓住）：点哪颗都该看见它。
  const one = all.find((item) => item.finding.title.startsWith('一号'))!;
  assert.equal(matches(one, picks({ evidence: 'verified' })), true);
  assert.equal(matches(one, picks({ evidence: 'case' })), true);
  assert.equal(matches(one, picks({ evidence: 'caught' })), true);
  assert.equal(matches(one, picks({ evidence: 'static' })), false, '一条只会在两个等级里占一个（这里它是已验证）');
});

test('类别 / 方向那两行：词与卡片同一套、有条目的才画、顺序按方向表', () => {
  const run = runWithFour();
  const all = items(run);
  assert.deepEqual(pairs(kindEntries(all, picks())), [['实现错误', 1], ['测试缺口', 1], ['风险', 1]], '用 kindLabel 那套词、按 domain 的类别顺序、且只列真有条目的类别');
  assert.deepEqual(pairs(directionEntries(all, picks())), [['架构：分层与依赖', 1], ['宿主', 2]], '顺序按方向表：探针在前、宿主收尾');
  assert.deepEqual(titles(visible(all, picks({ kind: 'risk' }))), ['二号：只读过代码']);
  assert.deepEqual(titles(visible(all, picks({ direction: '宿主', kind: 'risk' }))), ['二号：只读过代码'], '两根轴叠加：都满足的才留下');
  assert.deepEqual(titles(visible(all, picks({ direction: '宿主', evidence: 'caught' }))), [], '叠出来是空的就是空的（不偷偷放宽）');
});

test('「筛选中：…」那行读的是同一份 picks（默认不筛时它是空的，一个数都不占）', () => {
  assert.deepEqual(activeLabels(picks()), []);
  assert.deepEqual(activeLabels(picks({ state: 'dismissed' })), ['已移除'], '「清单」是默认那支，不算"筛选中"');
  assert.deepEqual(activeLabels(picks({ state: 'unfixed', evidence: 'caught', kind: 'bug', direction: '宿主' })), ['仍未修复', '抓住', '实现错误', '宿主']);
});
