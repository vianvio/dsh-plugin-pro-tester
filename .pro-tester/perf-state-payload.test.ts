/**
 * 性能：`pro-tester/state` 是**被轮询的**端点（有探针在跑时 1.5 秒一次）。它每次调用都
 * `snapshot(store.current())`（整份 run 的 JSON 深拷贝）并把结果原样送回浏览器。
 *
 * 断言的是**正确行为**：面板从不渲染 `tasks[].prompt`（探针提示词，只进旁路文件与探针上下文），
 * 它不该出现在每 1.5 秒一次的轮询负载里。这条跑失败 = 现象被抓住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps } from '../test/helpers/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { createRun, recordEvidence, startTask } from '../src/pro-tester/persistence/mutations.js';

const MARKER = 'PROBE-PROMPT-MARKER';
const PROMPT_CHARS = 30_000;

test('状态轮询的负载里不该带探针提示词（面板从不渲染 tasks[].prompt）', async () => {
  const d = panelDeps('perf-state-payload');
  const run = createRun('性能：状态负载', { paths: ['src'], files: [], root: '/tmp' });
  for (let i = 0; i < 40; i += 1) {
    startTask(run, { label: `探针 ${i}`, area: 'src', prompt: `${MARKER}${'x'.repeat(PROMPT_CHARS)}`, provider: 'spawn', strategyLabel: '性能' });
  }
  for (let i = 0; i < 60; i += 1) {
    recordEvidence(run, { command: `cmd ${i}`, output: 'y'.repeat(3000), exitCode: 0, source: 'host' });
  }
  d.store.set(run);

  const reply = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal(reply.ok, true);
  const payload = JSON.stringify(reply.value);
  const raw = JSON.stringify(run);
  const promptChars = run.tasks.reduce((sum, task) => sum + task.prompt.length, 0);

  const t0 = performance.now();
  for (let i = 0; i < 5; i += 1) JSON.stringify((await handlePanelEndpoint('pro-tester/state', {}, d)).value);
  const perPollMs = (performance.now() - t0) / 5;

  console.log(`run 有效负载 ${(raw.length / 1024).toFixed(0)}KB（其中提示词 ${(promptChars / 1024).toFixed(0)}KB）`);
  console.log(`一次轮询回给浏览器的负载 ${(payload.length / 1024).toFixed(0)}KB；宿主侧一次轮询 ${perPollMs.toFixed(2)}ms（1.5 秒一次）`);

  assert.doesNotMatch(payload, new RegExp(MARKER), '探针提示词不该跟着每次轮询回浏览器');
  assert.ok(payload.length < raw.length / 2, `轮询负载应远小于 run 的有效数据：实测 ${(payload.length / 1024).toFixed(0)}KB / ${(raw.length / 1024).toFixed(0)}KB`);
});
