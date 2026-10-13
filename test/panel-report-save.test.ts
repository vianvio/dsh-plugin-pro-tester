/**
 * **面板「复制报告」那条交付路径**（与 `tester_report` 共用 `dispatch/deliver-report.ts` 的一份编排）。
 *
 * 为什么单独一份：这条路从前只有"返回值对不对"的断言——没人比过**盘上那份与 run 的渲染**，
 * 于是它和工具那条路分叉（抬头时间取两次、复用 `markReported` 把阶段推成 done 却不在时间线留痕）时，
 * 测试全绿。这里钉住两条不变量：盘上那份 == `renderReport(run)`；只落盘、不改阶段。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from './helpers/scratch.js';
import { reportFileIo } from './helpers/report-io.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { REPORT_DIR } from '../src/pro-tester/domain/report-file.js';
import { deliverReport } from '../src/pro-tester/dispatch/deliver-report.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { panelDeps } from './helpers/panel-deps.js';

/** 面板那条路：`advancePhase: false`。失败时**抛**（端点把它收成 `saved.error`），这里包一层读两种结局。 */
const panel = async (store: RunStore, repo: string) => {
  try {
    return { delivery: await deliverReport({ store, file: reportFileIo, cwd: repo, advancePhase: false }) };
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error) };
  }
};

test('面板「复制报告」走的是同一份编排：盘上那份 == run 的渲染，且**不改阶段**', async () => {
  // 这两条正是"两条入口各写一遍"时当场分叉的地方（真发现）：
  // 抬头时间被 renderReport 与 markReported 各取一次 → 盘上那份 ≠ renderReport(run)、第二次点击永远"内容变了"；
  // 复用 markReported 记落点 → 一次点击把阶段从 verify 推到 done，时间线里却一笔都没有。
  const repo = mkdtempSync(join(tmpdir(), 'report-panel-'));
  const store = new RunStore(scratchPath(`report-panel-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('面板复制', { paths: [] }));
  await store.mutate((run) => {
    run.scope = { ...run.scope, repo };
    // 走**真的记录口**：等级由证据推、阶段由 `syncPhase` 跟着状态推（手工 push 一条会漏掉这两件事，
    // 阶段就停在 scout，"看阶段变没变"这条断言也就成了假的）。
    recordFinding(run, { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host', evidence: { command: 'pwd', output: '/tmp' } });
  });
  const before = store.current()!;
  assert.equal(before.findings.length, 1);
  assert.equal(before.phase, 'verify', '有一条发现但还没出报告 → verify');

  const first = await panel(store, repo);
  assert.ok(first.delivery, `面板落盘不该失败：${first.failure ?? ''}`);
  const path = store.current()!.reportPath!;
  assert.equal(path, join(repo, REPORT_DIR, `${before.id}.md`), '落点在范围根下（`.pro-tester/reports/<run id>.md`）');
  assert.equal(readFileSync(path, 'utf8'), renderReport(store.current()!), '**盘上那份必须等于 renderReport(run)**——面板与工具读的是同一份');
  assert.equal(store.current()!.phase, 'verify', '「复制报告」不改阶段：它没把报告交给模型，也没在时间线里留痕');
  assert.equal(store.current()!.reportAt, undefined, 'reportAt 是"出过报告"的语义，面板这条路不写它');
  assert.ok(store.current()!.reportWrittenAt, '抬头那份时间要记下来（否则老 run 的渲染永远退回 Date.now()）');
  assert.equal(store.current()!.events.filter((event) => event.message.startsWith('生成了报告')).length, 0, '面板这条路不留"生成了报告"（阶段没动，留了就自相矛盾）');

  // 第二次点击：内容一字不差 → 不重写、也不再报"覆盖了上一版"。
  const second = await panel(store, repo);
  assert.ok(second.delivery, `第二次点击不该失败：${second.failure ?? ''}`);
  assert.equal(second.delivery!.unchanged, true, '同一份 run 反复点「复制报告」不该反复写盘');
  assert.equal(second.delivery!.replaced, false, '没覆盖谁，就别报"覆盖了上一版"');
  assert.equal(store.current()!.reportWrittenAt, first.delivery!.writtenAt, '时间不动');
});

test('面板「复制报告」：写不进去时如实带原因（复制照旧可用），且**不许把已落盘的说成没落盘**', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'report-panel-bad-'));
  const store = new RunStore(scratchPath(`report-panel-bad-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('写不进去', { paths: [] }));
  const warnings: string[] = [];
  // 落点不可写：范围根是个普通文件，`mkdir` 必然失败。
  const blocked = join(repo, 'file-not-dir');
  writeFileSync(blocked, 'x');
  await store.mutate((run) => {
    run.scope = { ...run.scope, repo: blocked };
  });
  const failed = await deliverReport({ store, file: reportFileIo, cwd: repo, advancePhase: false, log: (message: string) => void warnings.push(message) }).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  assert.ok('error' in failed && failed.error, '写不进去要抛（端点把它收成 saved.error，面板据此显示"没落盘"）');
  assert.equal(store.current()!.reportPath, undefined, '没写成就别记落点——记了就等于让人去读一个不存在的文件');

  // 对照组：**报告写得出来、只有 run 记不回去**时，不许说成"没落盘"（真发现：两者曾被折叠成同一个结局）。
  const okRepo = mkdtempSync(join(tmpdir(), 'report-panel-ok-'));
  const okStore = new RunStore(scratchPath(`report-panel-ok-${Math.random().toString(36).slice(2)}.json`));
  okStore.set(createRun('记得回去', { paths: [] }));
  await okStore.mutate((run) => {
    run.scope = { ...run.scope, repo: okRepo };
  });
  const broken = Object.create(okStore) as RunStore; // 只有 persist 坏掉：文件写得出来
  broken.persist = async () => {
    throw new Error('磁盘满了');
  };
  const remembered = await deliverReport({ store: broken, file: reportFileIo, cwd: okRepo, advancePhase: false }).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  assert.match(String((remembered as { error?: string }).error), /磁盘满了/, '如实说"落点没记上"');
  assert.match(String((remembered as { error?: string }).error), /报告写出来了/, '但**不许**说成"报告没能落盘"');
  assert.equal(existsSync(join(okRepo, REPORT_DIR, `${okStore.current()!.id}.md`)), true, '盘上那份确实在');
});

test('点「开始修复」：先落报告，工单里带着**真实存在**的路径；细节不在正文里', async () => {
  // 真反馈："还是没把诊断结论的文件路径插进对话，还是直接贴了原文"。根因是这条路**不确保报告存在**：
  // run 还没出过报告时，工单里只有 40 行索引、没有任何路径——细节无处可去，看起来就是"贴了原文"。
  const repo = mkdtempSync(join(tmpdir(), 'fix-report-'));
  const d = panelDeps('fix-report');
  const run = d.store.current() ?? createRun('要点开始修复', { paths: [] });
  d.store.set(run);
  await d.store.mutate((current: Run) => {
    current.scope = { ...current.scope, repo };
    recordFinding(current, {
      title: '切换后没有附交接块', kind: 'bug', severity: 'blocker', area: 'handoff',
      where: 'handoff.ts:120', cause: '判断写反', repro: ['node probe.mjs'], expected: '附上交接块',
      observed: '没附', source: 'host', evidence: { command: 'node probe.mjs', output: 'handoffAttached=false' },
    });
  });
  assert.equal(d.store.current()!.reportPath, undefined, '前提：这条 run 还没出过报告');

  const sent: string[] = [];
  const reply = (await handlePanelEndpoint('pro-tester/fix', { sessionId: 's_1', cwd: d.cwd }, {
    ...d,
    reportFile: reportFileIo,
    notifyMainSession: (_id: string | undefined, text: string) => {
      sent.push(text);
      return { ok: true, woke: true };
    },
  } as never)) as unknown as { ok: boolean; value?: { items?: number; report?: string }; error?: { message?: string } };

  assert.equal(reply.ok, true, reply.error?.message ?? '');
  const path = d.store.current()!.reportPath!;
  assert.ok(path, '点一次「开始修复」就该把报告落下来（工单的细节全指着它）');
  assert.equal(existsSync(path), true, `工单给的路径必须真的在盘上：${path}`);
  assert.match(reply.value?.report ?? '', /\.pro-tester\/reports\//, '回执里也要说清报告落在哪');
  // 投出去的那条消息：**有路径**，且逐条的细节不在正文里。
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.includes(path), '工单正文里必须有报告文件的路径');
  assert.match(sent[0]!, /想细报告：\S*\.pro-tester\/reports\//, '正文里有报告路径');
  assert.doesNotMatch(sent[0]!, /根因：/, '逐条的根因在报告里，不抄进对话');
  assert.doesNotMatch(sent[0]!, /复现：/, '复现步骤同理');
  assert.doesNotMatch(sent[0]!, /还是直接贴/, '（自检：正文里不该出现任何"原文搬运")');
  // 阶段不许被这一步推走（出报告是 `tester_report` 的语义）。
  assert.equal(d.store.current()!.reportAt, undefined, '工单不改"出过报告"这件事');
});

test('报告写不出来时**不投工单**：如实拒绝并说清原因（绝不投一条指不到文件的清单）', async () => {
  const d = panelDeps('fix-no-report');
  d.store.set(createRun('落不下报告', { paths: [] }));
  const blocked = join(mkdtempSync(join(tmpdir(), 'fix-blocked-')), 'a-file');
  writeFileSync(blocked, 'x');
  await d.store.mutate((current: Run) => {
    current.scope = { ...current.scope, repo: blocked }; // 范围根是个文件 → 落盘必然失败
    recordFinding(current, { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host' });
  });
  const sent: string[] = [];
  const reply = (await handlePanelEndpoint('pro-tester/fix', { sessionId: 's_1', cwd: d.cwd }, {
    ...d, reportFile: reportFileIo, notifyMainSession: (_id: string | undefined, text: string) => { sent.push(text); return { ok: true }; },
  } as never)) as unknown as { ok: boolean; error?: { message?: string } };
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /报告没能落盘，工单没投/);
  assert.equal(sent.length, 0, '没路径的工单一条都不许投出去');
});
