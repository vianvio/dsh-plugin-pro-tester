/**
 * domain 层单测：证据纪律、标签与排序、范围摘要、阶段推导。
 *
 * 这一层是纯函数，所以测试也最直接——它们钉住的是这个插件的**宪法**：
 * 一条发现凭什么算"已验证"、范围怎么说得出来、阶段从什么推出来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { clipOutput, evidenceLevelOf, isDecisive, isReproducible } from '../src/pro-tester/domain/evidence.js';
import { compareFindings, kindLabel, scorecard, severityLabel } from '../src/pro-tester/domain/finding.js';
import { EMPTY_RUN, describeScope, formatMs, phaseFor } from '../src/pro-tester/domain/run.js';
import { checklistOf, checklistStats, fixRequestText, openChecks } from '../src/pro-tester/domain/checklist.js';
import type { Finding } from '../src/pro-tester/domain/types.js';

const finding = (patch: Partial<Finding> = {}): Finding => ({
  id: `f_${Math.random().toString(36).slice(2, 8)}`,
  title: 't',
  kind: 'bug',
  severity: 'minor',
  area: 'a',
  evidenceLevel: 'static',
  repro: [],
  cause: 'c',
  evidenceIds: [],
  source: 'host',
  at: 0,
  ...patch,
});

test('证据等级由证据推：命令 + 输出才算跑过', () => {
  assert.equal(evidenceLevelOf({ command: 'npm test', output: 'ok' }), 'verified');
  // 只说"我跑了"、没有输出：仍然是仅静态——声称不构成证据。
  assert.equal(evidenceLevelOf({ command: 'npm test', output: '' }), 'static');
  assert.equal(evidenceLevelOf({ command: '', output: '有一行输出但没有命令' }), 'static');
  // 显式说没跑过，即使带了文本也不是已验证。
  assert.equal(evidenceLevelOf({ executed: false, command: 'x', output: 'y' }), 'static');
  assert.equal(evidenceLevelOf({}), 'static');
});

test('判据是同一个：isDecisive 与 isReproducible', () => {
  assert.equal(isDecisive({ command: 'pwd', output: '/tmp' }), true);
  assert.equal(isDecisive({ command: 'pwd', output: '  ' }), false);
  // 可复现 = 已验证 + 有归档证据：证据里那条命令本身就是复现路径。
  assert.equal(isReproducible(finding({ evidenceLevel: 'verified', evidenceIds: ['e1'] })), true);
  assert.equal(isReproducible(finding({ evidenceLevel: 'verified', evidenceIds: [] })), false);
  assert.equal(isReproducible(finding({ evidenceLevel: 'static', repro: ['x'], evidenceIds: ['e1'] })), false);
});

test('输出截断：头尾都留，并如实标注截断', () => {
  const short = clipOutput('短');
  assert.deepEqual(short, { text: '短', truncated: false });

  const long = clipOutput('a'.repeat(100), 20);
  assert.equal(long.truncated, true);
  assert.match(long.text, /中间省略 80 字符/);
  assert.ok(long.text.startsWith('a'.repeat(12)), '头部要留着（那是"跑了什么"）');
  assert.ok(long.text.endsWith('a'.repeat(8)), '尾部要留着（失败现场常在最后几行）');
});

test('排序：阻塞在前，然后已验证在前——能复现的先说', () => {
  const blocker = finding({ severity: 'blocker', evidenceLevel: 'static', at: 3 });
  const verifiedMajor = finding({ severity: 'major', evidenceLevel: 'verified', at: 2 });
  const staticMajor = finding({ severity: 'major', evidenceLevel: 'static', at: 1 });
  const sorted = [staticMajor, blocker, verifiedMajor].sort(compareFindings);
  assert.deepEqual(sorted.map((item) => item.id), [blocker.id, verifiedMajor.id, staticMajor.id]);
});

test('记分卡：空 run 不算低分；等级统计只认真实验证', () => {
  assert.equal(scorecard({ findings: [] }).verifiedShare, 1);
  const cards = scorecard({ findings: [finding({ evidenceLevel: 'verified' }), finding({ evidenceLevel: 'static' }), finding({ severity: 'blocker' })] });
  assert.equal(cards.total, 3);
  assert.equal(cards.verified, 1);
  assert.equal(cards.static, 2);
  assert.equal(cards.blockers, 1);
  assert.equal(cards.byKind.bug, 3);
});

test('标签只有一份定义（面板与报告读的是它）', () => {
  assert.equal(kindLabel('architecture'), '架构：抽象分层');
  assert.equal(kindLabel('test-gap'), '测试缺口');
  assert.equal(severityLabel('blocker'), '阻塞');
  assert.equal(severityLabel('nit'), '细节');
});

test('describeScope：提交记录那条路必须说得出来', () => {
  // 回归：git 模式的 run 里 scope.paths 是空的，逐字读 paths 会显示"（未指定）"。
  const gitScope = {
    paths: [],
    mode: 'git' as const,
    targets: [{ repo: '/work/alpha', name: 'alpha', kind: 'branch' as const, ref: 'feature/x', label: '分支 feature/x 相对 main（3 个提交 / 7 个文件）', commits: [], files: ['a.ts'] }],
  };
  assert.equal(describeScope(gitScope), '分支 feature/x 相对 main（3 个提交 / 7 个文件）');
  // 展开失败也要如实说，不能显示成一个正常范围。
  assert.match(describeScope({ paths: [], mode: 'git', targets: [{ repo: '/w', name: 'alpha', kind: 'commit', label: '提交 abc', commits: [], files: [], error: 'bad revision' }] }), /展开失败：bad revision/);
  assert.equal(describeScope({ paths: ['src/a.ts', 'src/b.ts'] }), 'src/a.ts · src/b.ts');
  assert.equal(describeScope({ paths: [], repo: '/work/alpha' }), '仓库 /work/alpha');
  // 按描述那条路：描述就是范围；留空才是"模型自行判断"。
  assert.equal(describeScope({ paths: [], mode: 'describe', claim: '换座席时的上下文交接' }), '换座席时的上下文交接');
  assert.equal(describeScope({ paths: [], mode: 'describe' }), '模型自行判断');
  assert.equal(describeScope({ paths: [] }), '未指定');
});

test('phaseFor：阶段从状态推，不是谁记得写的一笔账', () => {
  const base = { tasks: [], findings: [], reportAt: undefined };
  assert.equal(phaseFor(base), 'scout');
  // 有探针在跑（或排队）就是分派阶段。
  assert.equal(phaseFor({ ...base, tasks: [{ state: 'running' } as never] }), 'dispatch');
  assert.equal(phaseFor({ ...base, tasks: [{ state: 'queued' } as never] }), 'dispatch');
  // 都回收了、还没出报告 → 验证。
  assert.equal(phaseFor({ ...base, tasks: [{ state: 'ok' } as never] }), 'verify');
  // 出过报告 → 完成。
  assert.equal(phaseFor({ ...base, tasks: [{ state: 'ok' } as never], reportAt: 1 }), 'done');
  // 没有探针但有发现（宿主自己记的）→ 至少已经过了侦察。
  assert.equal(phaseFor({ ...base, findings: [{} as never] }), 'verify');
});

test('待检查清单：按主次排序、可移除、状态统计、修复请求文本', () => {
  const run = EMPTY_RUN('run_c', '清单', { paths: [] });
  const minor = finding({ id: 'f_a', title: '次要的一条', severity: 'minor', where: 'a.ts:1' });
  const blocker = finding({ id: 'f_b', title: '阻塞的一条', severity: 'blocker', where: 'b.ts:2' });
  run.findings.push(minor, blocker);

  assert.deepEqual(checklistOf(run).map((item) => item.finding.id), ['f_b', 'f_a'], '清单顺序 = 报告顺序（阻塞在前）');
  assert.equal(checklistStats(run).open, 2);
  assert.equal(openChecks(run).length, 2);

  // 移除只动清单；复核结果写进状态。
  run.checklist = { dismissed: ['f_b'] };
  assert.deepEqual(checklistOf(run).map((item) => item.finding.id), ['f_a']);
  assert.equal(checklistStats(run).dismissed, 1);
  run.checklist.results = { f_a: { status: 'unfixed', at: 1, note: '还是坏的' } };
  assert.equal(checklistStats(run).unfixed, 1);
  assert.equal(openChecks(run).length, 0, '复核过的条目不再算"待检查"');

  run.checklist.results = { f_a: { status: 'unfixed', at: 1, note: '还是坏的' } };
  assert.equal(checklistStats(run).unfixed, 1, '复核结论进统计');
  const text = fixRequestText(run);
  assert.match(text, /1 条待检查项/);
  assert.match(text, /次要的一条/, '仍未修复的要列进修复请求');
  assert.match(text, /不要自己宣布通过/);
  run.checklist.results = { f_a: { status: 'fixed', at: 2 } };
  assert.match(fixRequestText(run), /0 条待检查项/, '已修复的不再打扰');
});

test('EMPTY_RUN 与 formatMs 的基本形状', () => {
  const run = EMPTY_RUN('run_1', '标题', { paths: ['src'] });
  assert.equal(run.phase, 'scout');
  assert.deepEqual(run.tasks, []);
  assert.deepEqual(run.plan, { unit: [], e2e: [] });
  assert.equal(formatMs(0), '0s');
  assert.equal(formatMs(59_000), '59s');
  assert.equal(formatMs(65_000), '1m05s');
  assert.equal(formatMs(3_700_000), '1h01m');
});
