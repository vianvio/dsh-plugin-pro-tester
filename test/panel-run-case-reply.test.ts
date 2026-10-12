/**
 * 面板「跑用例」的客户端半边：**请求体键名与回话文案都取 domain 那一份**。
 *
 * 真发现：这一半从前没有任何测试——面板把 payload 键名写错、或回话文案改坏，测试全绿，
 * 用户那边就是"点了没反应"。判词四种（抓住 / 通过 / 超时 / 没跑起来）各有各的说法，
 * 尤其是后两种**不许**说成"现象被抓住了"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { caseReplyNote, runCaseRequest, RUN_CASE_KEYS } from '../src/pro-tester/domain/panel-endpoints.js';
import { FindingCard } from '../src/pro-tester/panel/finding-card.js';
import { runWithFindings } from './helpers/panel-fixture.js';

test('请求体的键名来自共享常量：面板与端点不许各写一个字面串', () => {
  const body = runCaseRequest('s_1', 'f_abc');
  assert.deepEqual(Object.keys(body).sort(), [RUN_CASE_KEYS.finding, RUN_CASE_KEYS.session].sort());
  assert.equal(body[RUN_CASE_KEYS.session], 's_1');
  assert.equal(body[RUN_CASE_KEYS.finding], 'f_abc');
  // 没有会话 id 时不编一个空串出来（宿主按"没有会话"取默认那份 run），发现 id 照旧带着。
  assert.deepEqual(Object.keys(runCaseRequest(undefined, 'f_abc')), [RUN_CASE_KEYS.finding]);
});

test('四种判词的回话：抓住 / 通过不算坏消息，超时 / 没跑起来要显眼且不许说成"抓住"', () => {
  const caught = caseReplyNote({ outcome: 'caught', exitCode: 1 }, '加法坏了');
  assert.equal(caught.bad, false, '"抓住现象"是这条发现最硬的证据，不是报错');
  assert.match(caught.text, /抓住现象（exit 1）/);
  assert.match(caught.text, /现象被这条用例抓住了/);
  assert.match(caught.text, /加法坏了/, '回话里要点名是哪一条');

  const passed = caseReplyNote({ outcome: 'passed', exitCode: 0 }, '加法坏了');
  assert.equal(passed.bad, false);
  assert.match(passed.text, /通过（exit 0）/);
  assert.match(passed.text, /这条路径当前没问题/, '通过说的是"这次是好的"，不是"这条 bug 已被验证"');

  const timeout = caseReplyNote({ outcome: 'timeout', exitCode: 124 }, '加法坏了');
  assert.equal(timeout.bad, true, '超时不是结论，要显眼');
  assert.match(timeout.text, /超时（exit 124）/);
  assert.doesNotMatch(timeout.text, /抓住了/);

  const notRun = caseReplyNote({ outcome: 'not-run', exitCode: 127 }, '加法坏了');
  assert.equal(notRun.bad, true);
  assert.match(notRun.text, /没跑起来（exit 127）/);
  assert.match(notRun.text, /不构成任何证据/);
});

test('卡片上的回话真渲染出来：同一个回话对象，卡片显示同一句', () => {
  const run = runWithFindings();
  const finding = run.findings[0]!;
  finding.case = { code: "test('x', () => {});" };
  const note = caseReplyNote({ outcome: 'caught', exitCode: 1 }, finding.title.slice(0, 24));
  // 卡片是宿主（`tabs/findings.tsx`）把 `caseNotes[finding.id]` 传下来的：这里按同一个形状直接渲染卡片。
  const html = renderToStaticMarkup(
    createElement(FindingCard, {
      finding,
      evidence: run.evidence,
      open: true,
      onToggle: () => undefined,
      status: 'open',
      direction: '',
      busy: false,
      caseNote: note.text,
      caseNoteBad: note.bad,
    } as never),
  );
  assert.ok(html.includes('抓住现象（exit 1）'), `卡片要原样显示那句回话：${html.slice(0, 200)}`);
});
