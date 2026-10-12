/**
 * 面板读侧那条**载荷契约**：只送画得出来的字段。
 *
 * 真发现（性能方向）：`pro-tester/state` 是被轮询的端点（有探针在跑时 1.5 秒一次、约 2400 轮/小时），
 * 它每次把整份 run 深拷贝后原样回浏览器。真实 run 实测 1243KB，其中 `tasks[].prompt`（探针提示词）
 * 785KB = 63%，而面板从不渲染它（提示词只进旁路文件与探针上下文）。
 *
 * 这里钉三件事：
 * 1. 裁过的那份里**恰好**只有白名单字段，提示词一个字都不在里面（运行时证据）；
 * 2. 面板源码里读到的任务字段**全部**落在白名单里——白名单少了字段会红，面板读了没送的东西也会红；
 * 3. 面板真画的那几块（发现/证据/时间线/方案）一个不少，而且拿到的仍是**数据**（不是活的 run）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { relative } from 'node:path';
import { PANEL_TASK_FIELDS, panelRun, panelTask } from '../src/pro-tester/domain/panel-payload.js';
import { snapshot } from '../src/pro-tester/persistence/run-store.js';
import { createRun, recordEvidence, recordFinding, startTask } from '../src/pro-tester/persistence/mutations.js';
import { sourceFiles, sourceText, stripComments } from './helpers/source-scan.js';

const MARKER = 'PROBE-PROMPT-MARKER';
const PROMPT_CHARS = 30_000;

/** 一个"派过探针、收过发现与证据"的真形状 run（提示词很大，其余都是面板真的会画的东西）。 */
function bigRun() {
  const run = createRun('面板载荷', { paths: [] });
  for (let i = 0; i < 20; i += 1) {
    startTask(run, { label: `探针 ${i}`, area: 'src', prompt: `${MARKER}${'x'.repeat(PROMPT_CHARS)}`, provider: 'spawn', strategy: `s${i}`, strategyLabel: '性能' });
  }
  const task = run.tasks[0]!;
  recordFinding(run, { title: '一条发现', kind: 'bug', severity: 'major', area: 'src', cause: 'c', where: 'a.ts:1', fix: 'f', source: 'probe', evidenceIds: task.evidenceIds });
  recordEvidence(run, { command: 'npm test', output: 'y'.repeat(2000), exitCode: 0, source: 'host' });
  return run;
}

test('裁剪后的那份：只有白名单字段，提示词一个字都不在里面', () => {
  const run = bigRun();
  const payload = panelRun(run)!;
  const text = JSON.stringify(payload);
  const promptChars = run.tasks.reduce((sum, task) => sum + task.prompt.length, 0);

  assert.equal(text.includes(MARKER), false, '探针提示词不该在面板负载里');
  assert.ok(text.length < JSON.stringify(run).length / 10, `裁剪后的负载应远小于 run 的有效数据：实测 ${(text.length / 1024).toFixed(0)}KB / ${(JSON.stringify(run).length / 1024).toFixed(0)}KB（提示词 ${(promptChars / 1024).toFixed(0)}KB）`);
  // 一个都不许漏：字段集合与白名单**逐一相等**（多一个少一个都红）。
  assert.deepEqual([...Object.keys(payload.tasks[0]!)].sort(), [...PANEL_TASK_FIELDS].sort());
  assert.equal(payload.tasks.length, run.tasks.length, '任务数不能少：面板上每条探针都要看得见');
});

test('白名单里的字段值原样送过去，别处一个字都不断（面板画的就是这些）', () => {
  const run = bigRun();
  const payload = panelRun(run)!;
  const task = { ...run.tasks[1]!, summary: '自报的结论', error: '挂了的原因', endedAt: 1234 };

  const pruned = panelTask(task);
  for (const field of PANEL_TASK_FIELDS) assert.deepEqual(pruned[field], task[field], `${field} 要原样送过去`);
  // 面板真的会画的那几块：发现的用例代码、证据输出（展开能看）、时间线——都得留着。
  assert.equal(payload.findings.length, run.findings.length);
  assert.equal(payload.evidence[0]!.output, run.evidence[0]!.output, '证据输出面板要能展开看，不许裁');
  assert.deepEqual(payload.events, run.events);
  assert.deepEqual(payload.plan, run.plan);
});

test('面板拿到的仍是数据：改它不动内存里那份 run（只读快照契约）', () => {
  const run = bigRun();
  const payload = panelRun(run)!;
  assert.notEqual(payload.tasks, run.tasks);
  assert.notEqual(payload.tasks[0], run.tasks[0], '任务对象也要是副本，面板顺手改不能改到宿主内存');
  assert.notEqual(payload.findings[0], run.findings[0]);
  payload.tasks[0]!.label = '面板改的';
  payload.evidence[0]!.output = '面板改的';
  assert.notEqual(run.tasks[0]!.label, '面板改的');
  assert.notEqual(run.evidence[0]!.output, '面板改的');
  // 快照本身也是深拷贝（与 `panelRun` 同一条契约，只是不裁）：同值、不同引用。
  const copy = snapshot(run)!;
  assert.deepEqual(copy, run);
  assert.notEqual(copy.tasks[0], run.tasks[0]);
});

test('面板源码里读到的任务字段，全部落在白名单里（少一个就红）', () => {
  // 白名单是"面板读得到什么"的唯一一份：面板源码里读了没送的东西，这里必须拦住——否则表现为界面上
  // 那格永远是空的/undefined，而没人知道为什么。反方向（白名单里有面板不读的字段）由上面第一条钉。
  const read = new Set<string>();
  for (const file of sourceFiles()) {
    const rel = relative('src/pro-tester', file);
    if (!/^(panel|panel-rpc)\//.test(rel)) continue;
    // 注释里提到 `task.prompt` 不算读（这里要的是真的读了它）。
    for (const match of stripComments(sourceText(relative('src', file))).matchAll(/\btask\.([A-Za-z_]\w*)/g)) read.add(match[1]!);
  }
  const offenders = [...read].filter((field) => !(PANEL_TASK_FIELDS as readonly string[]).includes(field));
  assert.deepEqual(offenders, [], `面板读了不在白名单里的任务字段（要么登记进 PANEL_TASK_FIELDS，要么别读）：\n${offenders.join('\n')}`);
  assert.ok(read.size >= 10, `这个守卫本身要能看见东西：只扫到 ${read.size} 个字段，正则或路径可能已经失效`);
});
