/**
 * 增量日志的回归：**落盘代价与这次改了什么成正比**（真发现 f_e2971854）。
 *
 * 这些断言在"每次 mutate 整份重写"的旧实现上是红的：
 * * 200 次顺序 mutate 会让快照文件跟着长大/被反复重写；
 * * 落盘总量 ≈ 整份 run × mutate 次数；
 * * 盘上看不到"最新状态"（现在它在增量里，要读回来才组装）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun, pushEvent } from '../src/pro-tester/persistence/mutations.js';

const fresh = (): { store: RunStore; path: string } => {
  const path = join(mkdtempSync(join(tmpdir(), 'run-journal-')), 'run.json');
  const store = new RunStore(path);
  store.set(createRun('增量', { paths: ['src'], repo: '/tmp/repo' }));
  return { store, path };
};

test('200 次顺序 mutate：快照不再被反复重写，落盘量与改动成正比', async () => {
  const { store, path } = fresh();
  await store.persist();
  const snapshotBefore = statSync(path).size;
  const deltaPath = `${path}.delta.jsonl`;
  const totalBefore = (await import('node:fs')).existsSync(deltaPath) ? statSync(deltaPath).size : 0;

  for (let index = 0; index < 200; index += 1) await store.mutate((run) => pushEvent(run, 'scout', `第 ${index} 条`));

  const deltaAfter = existsSync(deltaPath) ? statSync(deltaPath).size : 0;
  const appended = deltaAfter - totalBefore;
  // 每条事件一条增量：200 条 × 一两百字节。旧实现是 200 次整份重写（数量级完全不同）。
  assert.ok(appended < 200 * 1024, `200 次顺序 mutate 的增量不该超过 200KB（实际 ${appended} 字节）`);
  assert.ok(statSync(path).size <= snapshotBefore * 2, `快照不该被每次 mutate 重写（${snapshotBefore} → ${statSync(path).size}）`);

  // 盘上读回来必须一条不少（快照 + 增量重放）。
  const back = await new RunStore(path).load(true);
  assert.equal(back?.events.length, 200, '磁盘上要能组装出完整状态');
});

test('增量是绝对值补丁：快照 + 增量重放 = 内存那份（任务/发现/checklist 都在）', async () => {
  const { store, path } = fresh();
  await store.persist();
  await store.mutate((run) => {
    run.phase = 'verify';
    run.checklist = { dismissed: ['f_1'] };
    run.tasks.push({
      id: 't_1',
      label: '探针',
      area: 'a',
      prompt: '',
      state: 'failed',
      provider: 'spawn',
      startedAt: 1,
      endedAt: 2,
      findingIds: [],
      evidenceIds: [],
      commandsRun: 3,
      error: '挂了',
    });
    pushEvent(run, 'note', '一条备注');
  });
  const back = await new RunStore(path).load(true);
  assert.equal(back?.phase, 'verify');
  assert.deepEqual(back?.checklist?.dismissed, ['f_1']);
  assert.equal(back?.tasks[0]?.error, '挂了');
  assert.equal(back?.events.at(-1)?.message, '一条备注');
});

test('事件环形缓冲从头丢：增量带"丢几条 + 追加几条"，不是每次整段换', async () => {
  const { store, path } = fresh();
  // 先攒一批事件，再让缓冲超过上限触发从头丢。
  for (let index = 0; index < 320; index += 1) await store.mutate((run) => pushEvent(run, 'scout', `第 ${index} 条`));
  const reread = await new RunStore(path).load(true);
  assert.equal(reread?.events.at(-1)?.message, '第 319 条');
  assert.equal(reread?.events.length, 300, '事件上限仍是 300');
});

test('别的 run 的增量 / 过期的增量都不会被重放（rev 与 runId 两把锁）', async () => {
  const { store, path } = fresh();
  await store.persist();
  await store.mutate((run) => pushEvent(run, 'scout', '真正的改动'));
  const deltaPath = `${path}.delta.jsonl`;
  const revLine = JSON.parse(readFileSync(deltaPath, 'utf8').trim().split('\n').at(-1)!) as { rev: number };
  // 伪造一条"别的 run"的增量与一条"比快照还旧"的增量：都不该生效。
  appendFileSync(deltaPath, `${JSON.stringify({ runId: 'run_other', rev: revLine.rev + 5, set: { title: '投毒' } })}\n`);
  appendFileSync(deltaPath, `${JSON.stringify({ runId: store.current()!.id, rev: revLine.rev, set: { title: '回退' } })}\n`);
  const back = await new RunStore(path).load(true);
  assert.equal(back?.title, '增量', 'runId 不匹配 / rev 不前进的增量都要被忽略');
  assert.equal(back?.events.at(-1)?.message, '真正的改动');
});

test('增量坏行只跳过那一行，其余照常重放，并留一行日志', async () => {
  const { store, path } = fresh();
  const logs: string[] = [];
  const watched = new RunStore(path, { log: (message) => logs.push(message) });
  watched.set(store.current()!);
  await watched.persist();
  await watched.mutate((run) => pushEvent(run, 'scout', '第一条'));
  appendFileSync(`${path}.delta.jsonl`, '{ 这不是 JSON\n');
  await watched.mutate((run) => pushEvent(run, 'scout', '第二条'));
  const back = await new RunStore(path, { log: (message) => logs.push(message) }).load(true);
  assert.deepEqual(back?.events.map((event) => event.message), ['第一条', '第二条'], '坏行不该带走前后两条');
  assert.ok(logs.some((line) => /坏行/.test(line)), `坏行要留痕，实际日志：${JSON.stringify(logs)}`);
});
