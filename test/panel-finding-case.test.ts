/**
 * 发现卡片上的「用例」：**chip 说清跑到哪一步、展开能看见代码、按钮真能把它跑起来**。
 *
 * 真反馈是"每一个方向都应该尽可能写出测试用例，而不只是描述"——所以这一块的显示必须诚实：
 * 有用例 / 没用例要一眼分开；跑失败 = 现象被抓住（红）、跑通过 = 这条路径当前没问题（绿）；
 * 没有代码就**不画按钮**（点了什么都不发生的按钮比没有更糟）。
 *
 * 数据与渲染材料在 `helpers/panel-fixture.ts`；页签与卡片本身在 `panel-tabs.test.ts`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderFindings, runWithFindings } from './helpers/panel-fixture.js';

test('发现卡片：带用例的显示「跑用例」，跑过的显示结论（失败 = 抓住现象）', () => {
  const run = runWithFindings();
  const finding = run.findings[0]!;
  finding.case = { code: "test('首轮带交接块', () => { assert.ok(false); });", target: 'test/handoff.test.ts' };
  // 未跑过：按钮是「跑用例」，标题旁标出"有用例 · 未跑"。
  const fresh = renderFindings(run, { openFinding: finding.id });
  assert.match(fresh, /有用例 · 未跑/);
  assert.match(fresh, /跑用例/);
  assert.match(fresh, /用例（可执行）/);
  assert.match(fresh, /test\/handoff\.test\.ts/);
  assert.match(fresh, /assert\.ok\(false\)/, '用例代码要能看见（展开即见）');

  // 跑过且失败：现象被抓住了——卡片上说得明明白白。
  finding.case.run = { at: Date.now(), exitCode: 1, evidenceId: 'ev_x', command: 'node --test test/handoff.test.ts' };
  const caught = renderFindings(run, { openFinding: finding.id });
  assert.match(caught, /用例抓住现象/);
  assert.match(caught, /抓住现象（exit 1/);
  assert.match(caught, /再跑一次/);

  // 跑过且通过：这条路径当前没问题（不是"这条 bug 被验证了"）。
  finding.case.run = { at: Date.now(), exitCode: 0, evidenceId: 'ev_x', command: 'node --test test/handoff.test.ts' };
  assert.match(renderFindings(run, { openFinding: finding.id }), /用例通过/);
});

test('超时 / 没跑起来不算"抓住现象"：chip 与那句话都取同一份判词（真发现）', () => {
  // 从前面板自己看 `exitCode !== 0` 判，于是 exit 124（超时）与 exit 127（命令不存在）都被写成
  // "用例抓住现象"并升成已验证——同一份报告里既写"超时"又写"现象被抓住"。
  const run = runWithFindings();
  const finding = run.findings[0]!;
  finding.case = { code: "test('x', () => {});", run: { at: 1, exitCode: 124, outcome: 'timeout', evidenceId: 'ev_t', command: 'node --test x' } };
  const timeout = renderFindings(run, { openFinding: finding.id });
  assert.match(timeout, /用例超时/, '超时就是超时');
  assert.doesNotMatch(timeout, /用例抓住现象/, '超时不许说成"抓住现象"');
  assert.match(timeout, /没给出结论/, '超时那句话要说清这不是证据');

  finding.case.run = { at: 1, exitCode: 127, outcome: 'not-run', evidenceId: 'ev_n', command: 'nope' };
  const notRun = renderFindings(run, { openFinding: finding.id });
  assert.match(notRun, /用例没跑起来/);
  assert.doesNotMatch(notRun, /用例抓住现象/);
});

test('等级 chip 回来了：单条发现一眼看得出"已验证 / 仅静态"（与「用例」chip 并存）', () => {
  // 真发现：用例 chip 占了那一格之后，卡片上再也看不出这条有多硬——而 README/架构文档都说"两者分区"。
  const run = runWithFindings();
  const verified = renderFindings(run, { openFinding: run.findings[0]!.id });
  assert.match(verified, />已验证</);
  const staticOne = renderFindings(run, { openFinding: run.findings[1]!.id });
  assert.match(staticOne, />仅静态</);
  assert.match(staticOne, /这条还没有跑过的证据/, '光一颗 chip 不够：展开时也要说清该怎么办');
});

test('发现卡片：没有用例的那条要标出来（"只有一句话"必须看得见）', () => {
  const run = runWithFindings();
  const html = renderFindings(run, { openFinding: run.findings[1]!.id });
  assert.match(html, /无用例/);
  assert.match(html, /这条发现没有可执行用例/);
  assert.match(html, /tester_finding/, '要告诉人怎么补');
  assert.doesNotMatch(html, /跑用例/, '没有代码就不画按钮——点了什么都不会发生的按钮比没有更糟');
});

test('发现页签抬头：用例覆盖是能点的标签（几条有、几条真抓住了）', () => {
  const run = runWithFindings();
  run.findings[0]!.case = { code: 'test(1)', run: { at: 1, exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' } };
  const html = renderFindings(run);
  // 判据与报告那行用例统计同一份（`caseStats` 的口径）：没用例的那条不进「有用例」，跑挂了的才算「抓住」。
  assert.match(html, /有用例 1/, '没有用例的那条不进这个数——"有用例"和"只有一句话"要能一眼分开');
  assert.match(html, /抓住 1/, '跑挂了的才是抓住（exit≠0）');
  // 点它只剩带用例的那条：空代码的那一条当场消失。
  assert.match(renderFindings(run, { initialEvidence: 'case' }), /切换后没有附交接块/);
  assert.doesNotMatch(renderFindings(run, { initialEvidence: 'case' }), /怀疑这里没加锁/);
});
