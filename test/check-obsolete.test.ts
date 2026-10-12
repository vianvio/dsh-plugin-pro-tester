/**
 * 复核的第四种结论：`obsolete`（场景已变）。
 *
 * 背景（用户要求）：修复之后代码与环境可能已经变了，原判据本身可能已不存在（文件/接口/调用点被重构掉）。
 * 复核阶段仍然**不提出新问题**，但也不能死板到只会答"还在 / 不在"——这一条要能演化成"原场景已变"，
 * 且必须在界面上看得见（卡片状态、统计行、复核说明、报告）。
 *
 * 这里的断言把四件事钉死：
 * 1. 提示词给的是可判定的第四种结论，不是逃生门（要有命令证明原判据不存在）；
 * 2. 回传 `obsolete` 能落进清单、命令归档成证据、并且**不再进"要动手 / 要复核"的集合**；
 * 3. 报告与面板都能看到「场景已变」（统计 + 卡片 + 说明）；
 * 4. 老 run 文件里的四种结论都合法，未知值仍归一化成"说不清"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkPrompt, CHECK_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/check.js';
import { absorbCheckResult } from '../src/pro-tester/dispatch/absorb.js';
import { checkStatusLabel, checklistStats, verifyTargets } from '../src/pro-tester/domain/checklist.js';
import { createRun, recordFinding, startTask } from '../src/pro-tester/persistence/mutations.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { nextActions } from '../src/pro-tester/reporting/status.js';
import { FindingsTab } from '../src/pro-tester/panel/tabs/findings.js';
import type { Finding, Run } from '../src/pro-tester/domain/types.js';

/** 一份 run + 一条发现 + 一条"场景已变"的复核结论（三个测试共用）。 */
function runWithObsolete(): { run: Run; finding: Finding } {
  const run = createRun('场景已变', { paths: ['src'], repo: '/repo' });
  const { finding } = recordFinding(run, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '判断写反',
    repro: ['node probe.mjs'],
    source: 'host',
  });
  const task = startTask(run, { label: '复核：切换后没有附交接块', area: 'handoff.ts:120', prompt: 'p', provider: 'spawn', checkOf: finding.id });
  absorbCheckResult(run, task, {
    findingId: finding.id,
    status: 'obsolete',
    note: '原 handoff.ts 已在重构中删除，git grep 找不到该符号——按原判据复核已无从谈起',
    commandsRun: [{ command: 'git grep -n "handoffAttached" -- . || echo "(没有匹配)"', output: '(没有匹配)', exitCode: 0 }],
  });
  return { run, finding };
}

test('复核提示词：obsolete 是可判定的第四种结论，不是逃生门', () => {
  const { run, finding } = runWithObsolete();
  const prompt = checkPrompt({ runTitle: run.title, scope: 'src', finding, evidence: [] });
  assert.match(prompt, /obsolete/, '提示词要写出第四种结论');
  assert.match(prompt, /原判据.*(已经)?变|原来的判据\/位置没有了/, '要说清它针对"原判据已不存在"');
  assert.match(prompt, /必须有|用命令证明/, '要说清这需要命令证明，不许空口');
  assert.match(prompt, /不要.*提出新问题/, '仍然不许提新问题');
  assert.match(prompt, /不是逃生门/, '要挡住"懒得跑就写场景已变"');
  assert.deepEqual(CHECK_OUTPUT_SCHEMA.properties.status.enum, ['fixed', 'unfixed', 'unclear', 'obsolete'], '结构化契约要收它');
});

test('回传 obsolete：落进清单、命令归档成证据、不再进"要动手 / 要复核"的集合', () => {
  const { run, finding } = runWithObsolete();
  const result = run.checklist?.results?.[finding.id];
  assert.equal(result?.status, 'obsolete');
  assert.match(result?.note ?? '', /重构中删除/, '说明要落盘（界面靠它解释原因）');
  assert.equal(result?.evidenceIds?.length, 1, 'obsolete 也要有证据：命令与输出进证据附录');
  assert.equal(checkStatusLabel('obsolete'), '场景已变');

  const stats = checklistStats(run);
  assert.equal(stats.obsolete, 1);
  assert.equal(stats.open, 0, '有结论了就不是待检查');
  assert.equal(stats.unfixed, 0, '它不是"仍未修复"');
  assert.equal(verifyTargets(run).length, 0, '场景已变是结论：不再进"要动手/要复核"的集合');
  assert.ok(nextActions(run).some((line) => /场景已变/.test(line)), '下一步建议要能说出这批条目的去向');
});

test('报告与面板都看得见「场景已变」：统计行、卡片状态、复核说明', () => {
  const { run, finding } = runWithObsolete();
  const report = renderReport(run, { generatedAt: 0 });
  assert.match(report, /场景已变 1/, '报告抬头的待检查项统计要有它');
  assert.match(report, /\[-\].*场景已变/, '清单里用一个明确的勾选状态（不是"还欠着"）');

  // 面板上「场景已变」怎么解释：统计行常驻，那段人话在说明弹窗里（`initialHelp` 是静态渲染的开箱开关）。
  const html = renderToStaticMarkup(
    createElement(FindingsTab, { run, sessionId: 's_1', busy: false, error: '', act: async () => undefined, openFinding: '', onToggle: () => undefined, initialHelp: true } as never),
  );
  assert.match(html, /场景已变 1/, '发现页签的统计行要能看到');
  assert.match(html, /其中 1 条复核为「场景已变」/, '要有一句人话解释这批条目为什么不再追');

  const opened = renderToStaticMarkup(
    createElement(FindingsTab, { run, sessionId: 's_1', busy: false, error: '', act: async () => undefined, openFinding: finding.id, onToggle: () => undefined } as never),
  );
  assert.match(opened, /场景已变/, '卡片上的状态 chip');
  assert.match(opened, /复核说明：/, '展开能看到说明');
  assert.match(opened, /重构中删除/, '说明正文（原判据为什么不存在）要看得见');
  assert.match(opened, /原场景已变/, 'chip 的悬浮说明要解释这是什么结论');
});

test('老 run 文件里的四种结论都合法；认不出来的值**丢掉并在时间线上说清**（不许顶替成"说不清"）', () => {
  const normalized = normalizeRun({
    id: 'run_legacy',
    title: '老文件',
    scope: { paths: [], targets: [] },
    tasks: [],
    findings: [],
    evidence: [],
    events: [],
    plan: { unit: [], e2e: [] },
    checklist: { results: { f_ok: { status: 'obsolete', at: 1 }, f_bad: { status: 'weird', at: 2 } } },
  });
  assert.equal(normalized.checklist?.results?.f_ok?.status, 'obsolete', '老文件里的场景已变要保留');
  // 真发现：从前认不出来的值会被**静默改写成 `unclear`**（"说不清"）。那是替复核者说话——读盘时
  // 多出的一条结论，形状和真结论一模一样，谁都看不出来它是编的。现在：丢掉 + 时间线上留一行。
  assert.equal(normalized.checklist?.results?.f_bad, undefined, '认不出来的值丢掉，不伪装成一条结论');
  const dropped = normalized.events.filter((event) => /待检查清单里有认不出来的复核结论/.test(event.message));
  assert.equal(dropped.length, 1, '丢掉这件事要留痕（否则用户只看到那条复核"又回到待检查了"）');
  assert.match(dropped[0]!.message, /f_bad/, '留痕要指得出是哪一条');
  // 再读一次不许重复记（读盘是反复发生的：每次打开面板都要 load）。
  const again = normalizeRun(normalized);
  assert.equal(again.events.filter((event) => /认不出来的复核结论/.test(event.message)).length, 1, '同一条只记一次');
});

test('磁盘上**全部**结论都认不出来时也要丢掉：不许从 `...checklist` 那一句漏回面板', () => {
  // 真发现：丢掉逻辑从前写成"有保留项时才重建表"（`...(kept.length ? {results} : {})`），于是
  // 全是未知值的那种 run 会把**原始结果表**整份 spread 回去——认不出来的状态原样回到面板，
  // 而 `checkStatusLabel` 对它给不出标签（面板上是一片空白，比"回到待检查"更糟）。
  const normalized = normalizeRun({
    id: 'run_all_bad',
    title: '全是未知结论',
    scope: { paths: [], targets: [] },
    tasks: [],
    findings: [],
    evidence: [],
    events: [],
    plan: { unit: [], e2e: [] },
    checklist: { results: { f_a: { status: 'weird', at: 1 }, f_b: { status: 'other', at: 2 } } },
  });
  assert.deepEqual(normalized.checklist?.results, {}, '一条都不留（不是原样漏回去）');
  const dropped = normalized.events.filter((event) => /待检查清单里有认不出来的复核结论/.test(event.message));
  assert.equal(dropped.length, 1);
  assert.match(dropped[0]!.message, /f_a/);
  assert.match(dropped[0]!.message, /f_b/);
});
