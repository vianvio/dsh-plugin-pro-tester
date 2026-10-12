/**
 * 「开始修复」要投出去的清单：**待检查 + 仍未修复 + 场景已变**，而且"场景已变"的那几条必须带上
 * **场景怎么变的**（复核说明 + 当初跑的命令）。
 *
 * 用户拍的口径：复核发现"场景已变"的条目，开始修复时也要一起发送，并且带上场景如何改变的具体说明。
 * 从前那条路把它们整个丢掉了（`fixRequestText` 只筛 `open | unfixed`），于是"判据搬了家"和"问题没了"
 * 在工单上长得一模一样——它们连一句说明都没进过主对话。
 *
 * 这里钉三层：domain 的集合判据（`fixTargets`）、工单正文（`domain/fix-request.ts` 的 `fixRequestText`
 * 与上限取法 `capFixes`）、宿主端点（`pro-tester/fix` 真投一次，回话里的条数与正文都对得上）。
 *
 * 正文原来住在 `domain/checklist.ts`，它自己写过一份 `open | unfixed` 的筛选——**判据在家门口被抄了
 * 第二份**，所以那边再也没有正文代码（拆分理由见 `test/domain.test.ts` 的测试名与 `domain/fix-request.ts` 顶部）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { fixTargets } from '../src/pro-tester/domain/checklist.js';
import { capFixes, fixRequestText } from '../src/pro-tester/domain/fix-request.js';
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

test('场景已变的条目进工单，并带上"场景如何改变"的说明与当初那几条命令', () => {
  const text = fixRequestText(runWithEveryStatus());
  assert.match(text, /3 条要处理的条目/);
  assert.match(text, /其中 1 条已复核为「场景已变」/);
  assert.match(text, /原判据不在了的（复核结论：场景已变）/, '标题后要标出复核结论——工单里能一眼看出哪几条是"验过一遍"的');
  assert.match(text, /场景如何改变：handoff\.ts 已经拆掉了：交接块改成 session-handoff\.ts 的 buildHandoff\(\)/, '说明原样带上：修的人据此按新场景判断');
  assert.match(text, /复核依据（当时的命令）：grep -n "attachHandoff" src\/handoff\.ts/, '凭什么说它变了也要带上');
  assert.match(text, /原判据\/位置已经不在了：按上面的新场景重新判断[\s\S]*就按新位置修，不在就说明依据/, '要说清这批该怎么处理');
  assert.match(text, /验过还在的（复核结论：仍未修复）/, '仍未修复的也标结论');
  assert.doesNotMatch(text, /已经修好的/, '已修复的不再打扰');
  assert.doesNotMatch(text, /复核没拿准的/, '说不清的不投：它什么都没证明，投出去等于把"没验成"当成工单');
  assert.doesNotMatch(text, /还没验的（复核结论/, '待检查的没有复核结论可标');
});

test('仍要照旧说清"干什么、别自吹"：仍未修复的在正文里、已修复的不再打扰（原来在 domain.test.ts）', () => {
  const text = fixRequestText(runWithEveryStatus());
  assert.match(text, /3 条要处理的条目/, '待检查 + 仍未修复 + 场景已变（说不清那条不投）');
  assert.match(text, /还没验的/);
  assert.match(text, /不要自己宣布通过/);
  // 修复阶段的新纪律：多条问题可能共享同一个改动点——先归组、共享点只改一次，并说清覆盖/牵连了哪几条。
  assert.match(text, /共享同一个改动点[\s\S]*覆盖（或牵连）了哪几条/);

  const allFixed = runWithEveryStatus();
  allFixed.checklist = { results: { ...allFixed.checklist!.results, f_unfixed: { status: 'fixed', at: 2 }, f_gone: { status: 'fixed', at: 3 } } };
  assert.match(fixRequestText(allFixed), /1 条要处理的条目/, '复核成已修复的不再打扰（剩下那条仍是待检查）');
});

test('复核那次的说明缺失时如实说缺，不替它编一句（更早的结论可能没写 note）', () => {
  const run = runWithEveryStatus();
  run.checklist!.results!.f_gone = { status: 'obsolete', at: 11 };
  const text = fixRequestText(run);
  assert.match(text, /场景如何改变：那条复核没写说明/);
  assert.match(text, /原判据不在了的/, '条目本身照旧要投出去');
});

test('宿主端点真投一次：回话说几条、正文里就有那几条（含场景已变那条的说明）', async () => {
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

  const reply = (await handlePanelEndpoint('pro-tester/fix', { sessionId: 's_1' }, withNotify)) as unknown as { ok: boolean; value?: { items?: number; obsolete?: number; woke?: boolean } };
  assert.equal(reply.ok, true);
  assert.equal(reply.value?.items, 3, '回话里的条数就是真投出去的条数');
  assert.equal(reply.value?.obsolete, 1, '回话里单独说清其中几条是"场景已变"');
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /场景如何改变：handoff\.ts 已经拆掉了/);
  assert.match(sent[0]!, /修完不要自己宣布通过/, '工单的收尾纪律照旧');
});

test('只剩"场景已变"的条目时也能投（从前这一刻按钮是灰的）', async () => {
  const d = panelDeps('fix-only-obsolete');
  const run = EMPTY_RUN('run_only', '只剩场景已变', { paths: [] });
  run.findings.push(finding({ id: 'f_gone', title: '原判据不在了的' }));
  run.checklist = { results: { f_gone: { status: 'obsolete' as CheckStatus, at: 1, note: '文件被删了' } } };
  d.store.set(run);
  const sent: string[] = [];
  const reply = (await handlePanelEndpoint('pro-tester/fix', {}, { ...d, notifyMainSession: (_id, text) => { sent.push(text); return { ok: true }; } })) as unknown as { ok: boolean; value?: { items?: number } };
  assert.equal(reply.ok, true, '没有"待检查 + 仍未修复"时，场景已变的那条照样值得投');
  assert.equal(reply.value?.items, 1);
  assert.match(sent[0]!, /场景如何改变：文件被删了/);
});

test('清单上只剩已修复 / 说不清时如实拒，不投一条空工单', async () => {
  const d = panelDeps('fix-nothing');
  const run = EMPTY_RUN('run_none', '没什么要处理的', { paths: [] });
  run.findings.push(finding({ id: 'f_fixed' }), finding({ id: 'f_unclear' }));
  run.checklist = { results: { f_fixed: { status: 'fixed', at: 1 }, f_unclear: { status: 'unclear', at: 2 } } };
  d.store.set(run);
  const reply = await handlePanelEndpoint('pro-tester/fix', {}, { ...d, notifyMainSession: () => ({ ok: true }) });
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /没有要处理的条目/);
});

test('记录用的证据命令取自复核结果指向的那几条（不是那条发现当时的证据）', () => {
  const run = runWithEveryStatus();
  const oldEvidence = recordEvidence(run, { command: '旧的复现命令', output: 'x', exitCode: 0, source: 'host' });
  run.findings[2]!.evidenceIds = [oldEvidence.id];
  const text = fixRequestText(run);
  assert.match(text, /grep -n "attachHandoff"/, '带的是复核那次跑的命令');
  assert.doesNotMatch(text, /旧的就成了依据/, '不许拿旧证据充当复核依据');
});

test('工单正文只消费 fixTargets，自己手里根本没有"整份清单"可筛（这就是它当初漏掉"场景已变"的机制）', () => {
  const source = stripComments(sourceText('pro-tester/domain/fix-request.ts'));
  assert.match(source, /const items = fixTargets\(run\);/, '投出去的那批只有一个来源');
  assert.doesNotMatch(source, /checklistOf|verifyTargets/, '正文这一层看不见整份清单——想自己再筛一份都没有原料（判据的家只有 checklist.ts）');
});

test('条数超过上限时，"场景已变"的不许被裁掉（它常常排在后面，被裁就等于又变回"一句话都没说清"）', () => {
  const run = EMPTY_RUN('run_long', '四十三条的长清单', { paths: [] });
  const ids: string[] = [];
  for (let i = 0; i < 43; i += 1) {
    const item = finding({ id: `f_${i}`, title: `第 ${i} 条`, severity: i === 0 ? 'blocker' : 'nit' });
    run.findings.push(item);
    ids.push(item.id);
  }
  // 排最后的那条是"场景已变"（严重度最低 → 按 compareFindings 排到第 43 位，正是会被裁掉的位置）。
  run.checklist = { results: { [ids[42]!]: { status: 'obsolete', at: 5, note: '原判据所在的文件已经拆开了' } } };

  const capped = capFixes(fixTargets(run), 40);
  assert.equal(capped.length, 41, '40 条 + 补回来的那 1 条');
  assert.equal(capped.filter((item) => item.status === 'obsolete').length, 1);
  const text = fixRequestText(run);
  assert.match(text, /有 43 条要处理的条目/);
  assert.match(text, /这里列出前 40 条，另外把排序靠后被裁掉的 1 条「场景已变」补了回来/);
  assert.match(text, /场景如何改变：原判据所在的文件已经拆开了/, '被裁掉的那条也带着说明进来了');

  // 对照组：没有"场景已变"要救时，如实说还有几条没列（不许装作"就这些"）。
  const plain = EMPTY_RUN('run_plain', '没有要救的', { paths: [] });
  for (let i = 0; i < 43; i += 1) plain.findings.push(finding({ id: `f_${i}`, title: `第 ${i} 条`, severity: 'nit' }));
  assert.match(fixRequestText(plain), /这里列出前 40 条（还有 3 条没列，用「复制报告」看全部）/);
});
