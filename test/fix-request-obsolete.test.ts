/**
 * 「开始修复」要投出去的清单：**只给条数与报告路径，一行条目都不列**，而且那条路径必须真实存在。
 *
 * 两轮真反馈把这条消息削到现在的形状：
 *
 * 1. 先是"把所有诊断出的问题都插入对话，上下文过长还会被截断"——从前它逐条铺开位置/根因/复现/期望/实际；
 * 2. 改成"索引 + 路径"之后**仍然不够**：用户要的是只有路径（"59 条要处理的条目，想细报告：【路径】"）。
 *
 * 所以这一层钉的是：**判据只有 `fixTargets` 一份**（待检查 + 仍未修复 + 场景已变）、**正文里没有条目、
 * 没有根因复现**、**报的是真条数**、**路径是落盘之后的那一个**（由端点先把报告交付出去保证）。
 * 逐条的细节在报告里——它由 `tester_report` / 端点用同一个 `deliverReport` 落盘。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { fixTargets } from '../src/pro-tester/domain/checklist.js';
import { fixRequestText } from '../src/pro-tester/domain/fix-request.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { recordEvidence, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { panelDeps, type PanelTestDeps } from './helpers/panel-deps.js';
import { sourceText, stripComments } from './helpers/source-scan.js';
import type { CheckStatus, Finding, Run } from '../src/pro-tester/domain/types.js';

const finding = (patch: Partial<Finding>): Finding => ({
  id: `f_${Math.random().toString(36).slice(2, 8)}`,
  title: 't',
  kind: 'bug',
  severity: 'minor',
  area: 'a',
  evidenceLevel: 'static',
  repro: [],
  evidenceIds: [],
  at: 1,
  cause: 'c',
  source: 'probe',
  ...patch,
});

/**
 * 一个五条各占一种状态的清单：
 * `open`（还没验）、`unfixed`（验过仍然在）、`obsolete`（验过、原判据不在了）、`fixed`、`unclear`。
 */
function runWithEveryStatus(): Run {
  const run = EMPTY_RUN('run_fix', '开始修复的口径', { paths: [] });
  run.reportPath = '/repo/.pro-tester/reports/run_fix.md';
  run.findings.push(
    finding({ id: 'f_open', title: '还没验的', severity: 'major' }),
    finding({ id: 'f_unfixed', title: '验过还在的', severity: 'major' }),
    finding({ id: 'f_gone', title: '原判据不在了的', severity: 'blocker', where: 'src/handoff.ts:120', cause: '交接块没附上' }),
    finding({ id: 'f_fixed', title: '已经修好的', severity: 'nit' }),
    finding({ id: 'f_unclear', title: '复核没拿准的', severity: 'minor' }),
  );
  const evidence = recordEvidence(run, { command: 'grep -n "attachHandoff" src/handoff.ts', output: '没有匹配', exitCode: 1, source: 'host' });
  run.checklist = {
    results: {
      f_unfixed: { status: 'unfixed', at: 10, note: '还是坏的' },
      f_gone: { status: 'obsolete', at: 11, note: 'handoff.ts 已经拆掉了：交接块改成 session-handoff.ts 的 buildHandoff()', evidenceIds: [evidence.id] },
      f_fixed: { status: 'fixed', at: 12 },
      f_unclear: { status: 'unclear', at: 13, note: '命令跑不起来' },
    },
  };
  return run;
}

test('要投出去的集合 = 待检查 + 仍未修复 + 场景已变；已修复 / 说不清 / 已移除都不投', () => {
  const run = runWithEveryStatus();
  assert.deepEqual(fixTargets(run).map((item) => item.finding.id), ['f_gone', 'f_open', 'f_unfixed'], 'blocker 排在前面（严重度）——顺序与清单一致');
  run.checklist!.dismissed = ['f_gone'];
  assert.equal(fixTargets(run).some((item) => item.finding.id === 'f_gone'), false, '手动移除过的不再投（清单上已经没有了）');
});

test('工单正文 = 条数 + 报告路径 + 干什么：**一行条目都不列**', () => {
  const text = fixRequestText(runWithEveryStatus());
  // 抬头：条数（真数）与报告路径（细节的唯一出处）。
  assert.match(text, /有 3 条要处理的条目（其中 1 条已复核为「场景已变」）/);
  assert.match(text, /想细报告：\/repo\/\.pro-tester\/reports\/run_fix\.md/);
  // 正文里**没有**任何一条的标题 / 位置 / 根因 / 复现——那正是"贴原文"的形状。
  assert.doesNotMatch(text, /还没验的|验过还在的|原判据不在了的/, '标题一条都不列');
  assert.doesNotMatch(text, /src\/handoff\.ts:120/, '位置不列');
  assert.doesNotMatch(text, /根因：|复现：|场景如何改变：/, '根因 / 复现 / 场景说明都在报告里');
  // 「干什么」照旧：逐条修 + 先归组 + 别自吹。
  assert.match(text, /请逐条修复。/);
  assert.match(text, /共享同一个改动点[\s\S]*覆盖（或牵连）了哪几条/);
  assert.match(text, /修完不要自己宣布通过。/);
  // 体积：这条路存在的理由就是它小。
  assert.ok(text.length < 400, `工单要短（实际 ${text.length} 字符）——它每点一次就进一笔对话`);
});

test('还没出过报告时如实说"先落一份"，不编一个路径出来', () => {
  const run = runWithEveryStatus();
  run.reportPath = undefined;
  assert.match(fixRequestText(run), /还没出过报告——先 `tester_report` 落一份/);
});

test('复核成已修复 / 说不清的不打扰：条数只数该修的那批', () => {
  const run = runWithEveryStatus();
  assert.match(fixRequestText(run), /有 3 条要处理的条目/);
  run.checklist = { results: { ...run.checklist!.results, f_unfixed: { status: 'fixed', at: 2 }, f_gone: { status: 'fixed', at: 3 } } };
  assert.match(fixRequestText(run), /有 1 条要处理的条目/, '剩下那条仍是待检查');
});

test('宿主端点真投一次：先把报告落盘，投出去的正文带着那个路径', async () => {
  const d = panelDeps('fix-obsolete');
  const run = runWithEveryStatus();
  d.store.set(run);
  const sent: string[] = [];
  const withNotify: PanelTestDeps & { notifyMainSession: (sessionId: string | undefined, text: string) => { ok: boolean; woke?: boolean } } = {
    ...d,
    notifyMainSession: (_sessionId, text) => {
      sent.push(text);
      return { ok: true, woke: true };
    },
  };

  // 端点会把 run 的范围根指到临时仓库（`runWithEveryStatus` 没有 repo，落盘会落在夹具的工作区里）——
  // 这里只断言"投出去的那条正文与 run 上记的落点是同一个"。
  const reply = (await handlePanelEndpoint('pro-tester/fix', { sessionId: 's_1', cwd: d.cwd }, withNotify)) as unknown as { ok: boolean; value?: { items?: number; obsolete?: number; report?: string; woke?: boolean } };
  assert.equal(reply.ok, true);
  assert.equal(reply.value?.items, 3, '回话里的条数就是真投出去的条数');
  assert.equal(reply.value?.obsolete, 1, '回话里单独说清其中几条是"场景已变"');
  assert.equal(sent.length, 1);
  assert.ok(reply.value?.report, '回执要给报告落点');
  assert.ok(sent[0]!.includes(`想细报告：${reply.value!.report}`), `正文里的路径要与回执逐字一致（回执 ${reply.value!.report}）`);
  assert.ok(reply.value!.report!.startsWith('/'), '给的是绝对路径：消费者在别的 cwd 下干活，相对路径打不开');
  assert.equal(sent[0], fixRequestText(d.store.current()!), '投出去的正文与"此刻的 run"一致（含刚刚补上的落点）');
  assert.match(sent[0]!, /修完不要自己宣布通过/, '工单的收尾纪律照旧');
});

test('只剩"场景已变"的条目时也能投（从前这一刻按钮是灰的）', async () => {
  const d = panelDeps('fix-only-obsolete');
  const run = EMPTY_RUN('run_only', '只剩场景已变', { paths: [] });
  run.findings.push(finding({ id: 'f_gone', title: '原判据不在了的' }));
  run.checklist = { results: { f_gone: { status: 'obsolete' as CheckStatus, at: 1, note: '文件被删了' } } };
  d.store.set(run);
  const sent: string[] = [];
  const reply = (await handlePanelEndpoint('pro-tester/fix', { cwd: d.cwd }, { ...d, notifyMainSession: (_id: string | undefined, text: string) => { sent.push(text); return { ok: true }; } })) as unknown as { ok: boolean; value?: { items?: number } };
  assert.equal(reply.ok, true, '没有"待检查 + 仍未修复"时，场景已变的那条照样值得投');
  assert.equal(reply.value?.items, 1);
  assert.match(sent[0]!, /有 1 条要处理的条目（其中 1 条已复核为「场景已变」）/);
});

test('清单上只剩已修复 / 说不清时如实拒，不投一条空工单', async () => {
  const d = panelDeps('fix-nothing');
  const run = EMPTY_RUN('run_none', '没什么要处理的', { paths: [] });
  run.findings.push(finding({ id: 'f_fixed' }), finding({ id: 'f_unclear' }));
  run.checklist = { results: { f_fixed: { status: 'fixed', at: 1 }, f_unclear: { status: 'unclear', at: 2 } } };
  d.store.set(run);
  const reply = await handlePanelEndpoint('pro-tester/fix', { cwd: d.cwd }, { ...d, notifyMainSession: () => ({ ok: true }) });
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /没有要处理的条目/);
});

test('工单正文只消费 fixTargets；它连标题都不列，所以不存在"裁掉了谁"', () => {
  const source = stripComments(sourceText('pro-tester/domain/fix-request.ts'));
  assert.match(source, /const items = fixTargets\(run\);/, '投出去的那批只有一个来源');
  assert.doesNotMatch(source, /checklistOf|verifyTargets/, '正文这一层看不见整份清单');
  // 没有上限、没有裁剪：条数只用来说"有几条"，不决定列哪几条。
  assert.doesNotMatch(source, /capFixes|limit/, '列表没了，裁剪判据也就不该还在');
});

test('记录用的证据与复核说明都在**报告**里：报告渲染时必须带上「场景如何改变」', async () => {
  // 工单不列了，这条信息就不能跟着消失——它在报告的待检查项一节里（`checklistOf` + 复核说明）。
  const { renderReport } = await import('../src/pro-tester/reporting/markdown.js');
  const run = runWithEveryStatus();
  const report = renderReport(run, { generatedAt: 1_700_000_000_000 });
  assert.match(report, /原判据不在了的/, '待检查项一节要列出这条');
  assert.match(report, /场景已变/, '复核结论要在报告里');
  const oldEvidence = recordEvidence(run, { command: '旧的复现命令', output: 'x', exitCode: 0, source: 'host' });
  run.findings[2]!.evidenceIds = [oldEvidence.id];
  assert.doesNotMatch(renderReport(run, { generatedAt: 1_700_000_000_000 }), /旧的就成了依据/);
});
