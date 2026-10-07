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
import { EMPTY_RUN, buildScope, describeScope, formatMs, latestAttempts, phaseFor } from '../src/pro-tester/domain/run.js';
import { checkItemOf, checklistOf, checklistStats, fixRequestText, openChecks, verifyTargets } from '../src/pro-tester/domain/checklist.js';
import { settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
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

  // 正在核验的那一条要认得出来（面板的逐条 loading 读的就是这里）：
  // 复核任务派出去了但还没落定 → checking；它自己的结论仍没写。
  const runningCheck = startTask(run, { label: '复核：次要的一条', area: 'a.ts:1', prompt: 'p', provider: 'spawn', checkOf: 'f_a' });
  assert.equal(checkItemOf(run, minor).checking, true);
  assert.equal(checkItemOf(run, minor).checkTaskId, runningCheck.id);
  assert.equal(checkItemOf(run, minor).status, 'open', '在跑 ≠ 有结论');
  assert.equal(checkItemOf(run, blocker).checking, undefined, '没轮到的那条不该亮着');
  assert.equal(checklistStats(run).checking, 1);
  assert.equal(checklistStats(run).open, 2, '核验中仍是待检查（结论还没落）');

  // 复核没跑成：不再是"核验中"，但要说清"这次没验成"——它仍是待检查、可以重试；原因也要带出来。
  settleTask(run, runningCheck, { state: 'failed', error: '复核子代理挂了' });
  assert.equal(checkItemOf(run, minor).checking, undefined);
  assert.equal(checkItemOf(run, minor).checkFailed, true);
  assert.equal(checkItemOf(run, minor).checkError, '复核子代理挂了', '原因要能显示在卡片上，而不是让人去别处找');
  assert.equal(checkItemOf(run, minor).status, 'open');
  assert.equal(checklistStats(run).checking, 0);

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
  // 修复阶段的新纪律：多条问题可能共享同一个改动点——先归组、共享点只改一次，并说清覆盖/牵连了哪几条。
  assert.match(text, /共享同一个改动点[\s\S]*覆盖（或牵连）了哪几条/);
  run.checklist.results = { f_a: { status: 'fixed', at: 2 } };
  assert.match(fixRequestText(run), /0 条待检查项/, '已修复的不再打扰');

  // 已经有结论之后再复核、又挂了：状态保留上一次的结论，但必须标出"这一次没验成"——
  // 否则卡片静默显示旧结论，看着像"这次验过、结论没变"。
  const recheck = startTask(run, { label: '复核：次要的一条（第二次）', area: 'a.ts:1', prompt: 'p', provider: 'spawn', checkOf: 'f_a' });
  settleTask(run, recheck, { state: 'failed', error: '模型拒绝了这次复核' });
  assert.equal(checkItemOf(run, minor).status, 'fixed', '结论仍是更早那次的');
  assert.equal(checkItemOf(run, minor).checkFailed, true);
  assert.equal(checkItemOf(run, minor).checkError, '模型拒绝了这次复核');
});

test('「该复核的」= 待检查 + 仍未修复：修完之后按钮不能变灰', () => {
  // 真反馈："为什么我点不了校验完成情况的按钮了"：只认"待检查"的话，把仍未修复的修完再想复核，按钮恰好是灰的。
  const run = EMPTY_RUN('run_v', '复核目标', { paths: [] });
  run.findings.push(finding({ id: 'f_keep', title: '仍未修复的', severity: 'major' }), finding({ id: 'f_fresh', title: '待检查的', severity: 'minor' }), finding({ id: 'f_done', title: '已修复的', severity: 'nit' }));
  run.checklist = { dismissed: ['f_done'], results: { f_keep: { status: 'unfixed', at: 1 }, f_done: { status: 'fixed', at: 2 } } };
  assert.deepEqual(verifyTargets(run).map((item) => item.finding.id), ['f_keep', 'f_fresh'], '待检查 + 仍未修复；已修复与已移除都不算');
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

test('latestAttempts：每个方向只留最新一次（探针列表是策略状态，不是操作记录）', () => {
  const task = (patch: { id: string; strategy?: string; state: string; label?: string }) =>
    ({ label: patch.label ?? patch.strategy ?? patch.id, area: 'a', prompt: 'p', provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0, ...patch }) as never;

  const run = {
    tasks: [
      task({ id: 't1', strategy: 'test-gap', state: 'failed', label: '测试缺口' }),
      task({ id: 't2', strategy: 'architecture', state: 'ok', label: '架构' }),
      // 重跑：同一个方向又来了一次（这次在跑）——旧的那条不该再单独占一张卡。
      task({ id: 't3', strategy: 'test-gap', state: 'running', label: '测试缺口' }),
      // 自定义探针没有方向：各算一条，不合并。
      task({ id: 't4', state: 'ok', label: '自定义一' }),
      task({ id: 't5', state: 'failed', label: '自定义一' }),
    ],
  } as never;

  const attempts = latestAttempts(run);
  assert.deepEqual(
    attempts.map((item) => item.task.id),
    ['t3', 't2', 't4', 't5'],
    '每个方向给最新那次；自定义探针按任务分开',
  );
  assert.deepEqual(attempts.map((item) => item.attempts), [2, 1, 1, 1]);
  assert.equal(attempts[0]!.task.state, 'running', '方向的状态由最新那次决定');
  assert.equal(latestAttempts({ tasks: [] } as never).length, 0);
});

test('buildScope：工具与面板造同一种范围；工作区根总是有的，claim 不被描述覆盖', () => {
  // 两条入口共用这一份构造（原本各写一遍，很快就分叉了：claim 一边被覆盖、未知方向一边拒一边丢）。
  const panelLike = buildScope({ cwd: '/work/ws', claim: '整个仓库都查一下' });
  assert.equal(panelLike.mode, 'describe', '没给 targets 就是按描述');
  assert.equal(panelLike.repo, '/work/ws', '**必须**留下工作区根，否则事实一条都采不到');
  assert.equal(panelLike.claim, '整个仓库都查一下');
  assert.deepEqual(panelLike.targets, [], '形状只有一种：总是给数组');

  const toolLike = buildScope({ cwd: '/work/ws', claim: '显式给的声称', repo: '/work/repo', paths: ['src'] });
  assert.equal(toolLike.claim, '显式给的声称', 'claim 是显式意图，不被别的字段顶掉');
  assert.equal(toolLike.repo, '/work/repo', '给了 repo 就用它');
  assert.deepEqual(toolLike.paths, ['src']);

  const gitLike = buildScope({ cwd: '/work/ws', targets: [targetFixture()] });
  assert.equal(gitLike.mode, 'git', '有 targets 就是提交记录那条路');
});

function targetFixture() {
  return { repo: '/work/repo', name: 'repo', kind: 'commit' as const, label: '提交 abc', commits: [], files: ['a.ts'] };
}

test('两条"决定性证据"判据必须是同一件事（今天等价，靠测试钉住而不是靠注释）', () => {
  // `evidenceLevelOf`（记录发现时算等级）与 `isDecisive`（挑"支撑证据"时筛证据）是同一个判据的两个
  // 出口：命令 + 非空输出。它们分开写在两个函数里，注释里写着"用的是同一个判据"——那是靠自觉。
  // 这里逐例对一遍，哪天有人只改了一边，这条就红。
  const cases = [
    { command: 'echo hi', output: 'hi' },
    { command: 'echo hi', output: '   ' },
    { command: '  ', output: 'hi' },
    { command: '', output: '' },
    { command: undefined, output: 'hi' },
    { command: 'git status', output: 'fatal: not a git repository' },
  ];
  for (const item of cases) {
    const expected = evidenceLevelOf(item) === 'verified';
    assert.equal(isDecisive(item), expected, `${JSON.stringify(item)} 上两个判据给出的答案不一致`);
  }
  // `executed: false` 只用来拒：显式说"没跑过"时，就算带了命令与输出也不采信。
  assert.equal(evidenceLevelOf({ executed: false, command: 'echo x', output: 'x' }), 'static');
});
