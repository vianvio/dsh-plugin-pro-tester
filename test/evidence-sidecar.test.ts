/**
 * 证据旁路文件（append-only JSONL）的契约：**run 主体不再随每次 mutate 重写证据输出**。
 *
 * 真发现 f_e2971854：40 探针规模实测「整份 run × mutate 次数」= 20.5× 写放大、累计 33.2MB。
 * 输出走旁路文件之后：
 *
 * * run 主体里证据的 `output` 置空（元数据仍在，面板/报告的顺序与计数不变）；
 * * 新证据只 append 一次；
 * * `load` 时按 id 把输出填回去——面板与报告读到的是同一条证据。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { scratchPath } from './helpers/scratch.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun, recordEvidence } from '../src/pro-tester/persistence/mutations.js';

test('证据输出落旁路文件：run 主体不随证据体积增长，load 时完整填回', async () => {
  const path = scratchPath('evidence-sidecar.json');
  const store = new RunStore(path);
  store.set(createRun('旁路', { paths: [] }));
  const big = 'x'.repeat(20_000);
  await store.mutate((run) => recordEvidence(run, { command: 'echo big', output: big, source: 'host' }));

  // 写进证据的是 clipOutput 之后的文本（真实存储形态），比对它而不是原始输入。
  const stored = store.current()!.evidence[0]!.output;
  assert.ok(stored.length > 1_000, '这条证据的输出足够大，能看出主体是否被它撑大');
  const main = readFileSync(path, 'utf8');
  assert.ok(main.length < stored.length, `run 主体不该带着证据输出（实际 ${main.length} 字节，证据输出 ${stored.length} 字节）`);
  assert.ok(existsSync(`${path}.evidence.jsonl`), '证据要落在旁路文件（append-only JSONL）里');

  // 读回来必须一模一样：面板、报告、复核读的都是 run.evidence。
  const reloaded = new RunStore(path);
  const run = await reloaded.load(true);
  assert.equal(run?.evidence.length, 1);
  assert.equal(run?.evidence[0]?.output, stored, 'load 时按 id 把输出填回来');
  assert.equal(run?.evidence[0]?.command, 'echo big');

  // 再加一条：只 append 新的，主体还是瘦的。
  const before = readFileSync(path, 'utf8').length;
  await store.mutate((current) => recordEvidence(current, { command: 'echo s', output: 'small', source: 'host' }));
  assert.ok(readFileSync(path, 'utf8').length - before < 2_000, '第二条证据不该让主体涨回输出体积');
  const again = new RunStore(path);
  assert.deepEqual((await again.load(true))?.evidence.map((item) => item.output), [stored, 'small']);
});

test('清空 run：旁路文件一并清掉，旧证据不会复活', async () => {
  const path = scratchPath('evidence-sidecar-clear.json');
  const store = new RunStore(path);
  store.set(createRun('清空', { paths: [] }));
  await store.mutate((run) => recordEvidence(run, { command: 'echo x', output: 'x', source: 'host' }));
  assert.ok(existsSync(`${path}.evidence.jsonl`));
  await store.clear();
  assert.equal(existsSync(`${path}.evidence.jsonl`), false, '清空之后旧证据不该留在旁路文件里');
});
