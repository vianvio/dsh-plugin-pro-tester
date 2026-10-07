/**
 * 契约 JSON 的"捞回"测试：驱动只把结构化结果当**文本**交回来时，宿主不能把它当成"没回契约"。
 *
 * 真事故：一个跑 5m50s 的探针在最后一条消息里给出了完整的契约 JSON（summary/commandsRun/findings），
 * 驱动却按文本交回（`structured` 空、`stopReason=error`），于是宿主记成"探针没有按契约回结构化结果"、
 * 0 条命令 0 条发现——跑过的活白跑了，而且那句结论还是错的。
 *
 * 这一组钉住三件事：
 * 1. 文本里的契约能被捞回来（围栏 / 裸 JSON / 带前言后语 / 多稿取终稿）；
 * 2. 捞不到或形状不对时**不许硬塞**（宁可照旧记 failed，也不能把草稿当结论）；
 * 3. 回收走的是同一条路：捞回来的发现照样按证据定级、命令照样归档，并留一条"这是捞回来的"说明。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { salvageStructured } from '../src/pro-tester/dispatch/salvage.js';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

const probeContract = { summary: '跑完了', commandsRun: [{ command: 'echo hi', output: 'hi', exitCode: 0 }], findings: [{ title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', evidenceIndex: 0 }] };
const checkContract = { findingId: 'f_1', status: 'fixed', note: '不再出现', commandsRun: [{ command: 'echo hi', output: 'hi', exitCode: 0 }] };

test('捞回：围栏里的契约、裸 JSON、带前言后语都能认出来', () => {
  assert.deepEqual(salvageStructured('```json\n' + JSON.stringify(probeContract) + '\n```', 'probe'), probeContract);
  assert.deepEqual(salvageStructured(JSON.stringify(probeContract), 'probe'), probeContract);
  assert.deepEqual(
    salvageStructured(`我跑完了，结论如下：\n\n{ "summary": "s", "commandsRun": [], "findings": [] }\n\n以上。`, 'probe'),
    { summary: 's', commandsRun: [], findings: [] },
  );
  // 复核那条契约按 findingId + status 认。
  assert.deepEqual(salvageStructured('```json\n' + JSON.stringify(checkContract) + '\n```', 'check'), checkContract);
});

test('捞回：多稿取**最后一次**给出的（先打草稿再打终稿是常态）', () => {
  const draft = { summary: '草稿', commandsRun: [], findings: [] };
  const text = '```json\n' + JSON.stringify(draft) + '\n```\n……我再核对一下……\n```json\n' + JSON.stringify(probeContract) + '\n```';
  assert.deepEqual(salvageStructured(text, 'probe'), probeContract);
});

test('捞回：形状不对宁可不捞——草稿、别的 JSON、半个 JSON 都不算数', () => {
  // 有 findings 但不是数组 / 完全不是契约：不认。
  assert.equal(salvageStructured('```json\n{"summary":"只有摘要"}\n```', 'probe'), undefined);
  assert.equal(salvageStructured('```json\n{"findings":"两条"}\n```', 'probe'), undefined);
  // 复核契约缺 findingId：不认。
  assert.equal(salvageStructured('```json\n{"status":"fixed"}\n```', 'check'), undefined);
  // 半截 JSON：不认（别把截断的草稿当结论）。
  assert.equal(salvageStructured('```json\n{"findings":[{"title":"半截"', 'probe'), undefined);
  assert.equal(salvageStructured('我什么 JSON 都没给，只是聊了聊天。', 'probe'), undefined);
  // 字符串里的括号不该把配平算错：外层对象完整时，里面的 `{"a":"}"}"` 不能让它崩。
  const tricky = { summary: 's', commandsRun: [], findings: [], note: '花括号：{"a":"}"}' };
  assert.deepEqual(salvageStructured(`前言 {"summary":"s","commandsRun":[],"findings":[],"note":"花括号：{\\"a\\":\\"}\\"}"} 后语`, 'probe'), tricky);
});

test('回收：驱动只回了文本（stopReason=error）也照样收证据、按契约记发现', async () => {
  const run = createRun('捞回测试', { paths: ['src'], repo: '/tmp/repo' });
  const payload = findingsPayload('架构：分层与依赖');
  const fake = fakeSubagents(() => ({
    // 真事故的形状：驱动把契约当文本交回来，`structured` 是空的。
    text: `我跑完了，结论如下：\n\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`\n`,
  }));

  const result = await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), {
    tasks: [{ label: '架构：分层与依赖', area: 'src', prompt: '跑一遍' }],
    wait: true,
  });

  assert.deepEqual(
    result.settled.map((item) => item.state),
    ['ok'],
    '捞到契约就该记 ok，不能记 failed',
  );
  const task = run.tasks[0]!;
  assert.equal(task.state, 'ok');
  assert.equal(task.findingIds.length, 2, '两条发现都要收下来');
  assert.equal(task.commandsRun, 1, '命令也要归档');
  assert.equal(run.evidence.length, 1, '证据照旧进 run');
  assert.equal(run.findings.find((finding) => finding.title.includes('少了一层判断'))?.evidenceLevel, 'verified', '等级照旧由证据推，不由"捞回来"这件事决定');
  assert.equal(run.findings.find((finding) => finding.title.includes('读代码觉得有问题'))?.evidenceLevel, 'static');
  assert.ok(
    run.events.some((event) => /契约 JSON 是从它的文本输出里捞回来的/.test(event.message)),
    '捞回来的这件事要留痕，别让人以为驱动一直很乖',
  );
});

test('回收：文本里没有契约就照旧记 failed，并把"它最后说了什么"带出来', async () => {
  const run = createRun('没得捞', { paths: ['src'], repo: '/tmp/repo' });
  const fake = fakeSubagents(() => ({ text: '我还在想这个问题，先不急着下结论。' }));

  const result = await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), {
    tasks: [{ label: '架构：分层与依赖', area: 'src', prompt: '跑一遍' }],
    wait: true,
  });

  assert.deepEqual(result.settled.map((item) => item.state), ['failed']);
  const task = run.tasks[0]!;
  assert.match(task.error ?? '', /没有可回收的契约 JSON/);
  assert.match(task.error ?? '', /它最后说的是：「我还在想这个问题/);
  assert.equal(task.findingIds.length, 0, '没验收据就不许编发现');
});
