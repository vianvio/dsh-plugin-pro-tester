/**
 * `RunStore` 的落盘/读盘契约：坏文件留痕留档、形状校验、写合并、并发重读。
 *
 * 从 `test/persistence.test.ts` 拆出来的（预算 260 行）：那边管**记录纪律**（发现/证据/清单），
 * 这里管**文件与并发的契约**——它是这次审计里问题最密的一块。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratchPath } from './helpers/scratch.js';
import { createRun, pushEvent, recordEvidence, settleOrphans, startTask } from '../src/pro-tester/persistence/mutations.js';
import { FINDING_KINDS, MAX_EVIDENCE } from '../src/pro-tester/domain/types.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { scorecard } from '../src/pro-tester/domain/finding.js';

/** 收日志的口：`(message, data)`，与 `RunStores` / diag 同形。 */
function logSink(): { lines: { message: string; data?: Record<string, unknown> }[]; log: (message: string, data?: Record<string, unknown>) => void } {
  const lines: { message: string; data?: Record<string, unknown> }[] = [];
  return { lines, log: (message, data) => lines.push({ message, ...(data ? { data } : {}) }) };
}

test('run 落盘后能读回来；坏文件不炸（面板打开时不该因为一个坏文件整页报错）', async () => {
  const path = scratchPath('roundtrip.json');
  const store = new RunStore(path);
  const run = createRun('落盘', { paths: ['src'] });
  pushEvent(run, 'scout', '开始');
  store.set(run);
  await store.persist();

  const reloaded = new RunStore(path);
  const loaded = await reloaded.load();
  assert.equal(loaded?.title, '落盘');
  assert.equal(loaded?.scope.paths[0], 'src');

  const corruptPath = scratchPath('corrupt.json');
  writeFileSync(corruptPath, '{ not json');
  assert.equal(await new RunStore(corruptPath).load(), null);
});

test('坏 run 文件要留痕并留档：不能当成"还没有 run"悄悄过去（真发现 f_6b79e4e2）', async () => {
  const sink = logSink();
  const path = scratchPath('corrupt-logged.json');
  writeFileSync(path, '{ not json');
  const store = new RunStore(path, { log: sink.log });

  assert.equal(await store.load(), null, '读不出来就不该交出一份假 run');
  assert.equal(sink.lines.length, 1, '正好一条可定位的日志（路径 + 错误）');
  assert.equal(sink.lines[0]!.data?.path, path);
  assert.match(String(sink.lines[0]!.data?.reason), /文件内容|读文件/);
  assert.match(String(sink.lines[0]!.data?.error), /JSON|SyntaxError/i);

  // 坏文件被改名留档：下一次写盘不会把它直接覆盖，人还能捞回来。
  assert.equal(existsSync(path), false);
  const kept = readdirSync(dirname(path)).filter((name) => name.startsWith('corrupt-logged.json.broken-'));
  assert.equal(kept.length, 1, '留档文件只有一个');
  assert.equal(readFileSync(join(dirname(path), kept[0]!), 'utf8'), '{ not json');

  // 留痕 ≠ 把 store 废掉：修好之后照常能存能读。
  store.set(createRun('修好之后', { paths: [] }));
  await store.persist();
  assert.equal((await new RunStore(path).load())?.title, '修好之后');
});

test('合法 JSON 但不是 run（字符串/数组/空对象）：不当成一份 run（真发现 f_f30b2d82）', async () => {
  for (const [name, text] of [['string', '"just a string"'], ['array', '[]'], ['object', '{}']] as const) {
    const path = scratchPath(`not-a-run-${name}.json`);
    writeFileSync(path, text);
    const sink = logSink();
    const loaded = await new RunStore(path, { log: sink.log }).load(true);
    assert.equal(loaded, null, `${text} 不该被正常化成一份 run`);
    assert.equal(sink.lines.length, 1, `${text} 要留下一条"读不出来"的日志`);
    assert.match(String(sink.lines[0]!.data?.path), new RegExp(`not-a-run-${name}`));
  }
});

test('文件不存在是安静的；文件在但读不动（EACCES）要留痕并区分开', async () => {
  // 文件不存在：正常情况，不刷日志。
  const missingSink = logSink();
  assert.equal(await new RunStore(scratchPath('never-written.json'), { log: missingSink.log }).load(), null);
  assert.equal(missingSink.lines.length, 0, 'ENOENT 不配一条日志');

  if (process.getuid?.() === 0) return; // root 无视权限位，这条断言在这里没有意义
  const path = scratchPath('unreadable.json');
  writeFileSync(path, JSON.stringify(staleRun()));
  chmodSync(path, 0o000);
  const sink = logSink();
  assert.equal(await new RunStore(path, { log: sink.log }).load(), null);
  assert.equal(sink.lines.length, 1);
  assert.match(String(sink.lines[0]!.data?.reason), /读文件失败/);
  assert.match(String(sink.lines[0]!.data?.error), /EACCES|permission/i, '要给出错误种类（EACCES），不是一句"读不出来"');
  assert.equal(existsSync(path), false, '读不动的文件同样改名留档');
});

test('老文件里的枚举外 kind/severity 被归一化：scorecard 不出现 NaN（真发现 f_dd80bf00）', () => {
  const normalized = normalizeRun({
    id: 'run_old',
    title: '老文件',
    scope: { paths: [] },
    phase: 'scout',
    createdAt: 0,
    updatedAt: 0,
    plan: {},
    tasks: [{ id: 't1', label: 'x', area: 'a', prompt: 'p', state: 'legacy-state', provider: 'spawn' }],
    findings: [{ id: 'f1', title: 'x', kind: 'legacy-kind', severity: 'legacy-sev', area: 'a', cause: 'c', source: 'host', at: 1, evidenceLevel: 'unknown-level', repro: [] }],
  });
  assert.equal(normalized.findings[0]!.kind, 'risk', '枚举外的 kind 归一化成 risk');
  assert.equal(normalized.findings[0]!.severity, 'minor');
  assert.equal(normalized.findings[0]!.evidenceLevel, 'static');
  assert.equal(normalized.tasks[0]!.state, 'failed', '枚举外的任务状态归一化成失败（不留在"在跑"）');

  // 统计只落合法键：NaN 会序列化成 null，面板与报告跟着输出脏数据。
  const card = scorecard(normalized);
  assert.ok(Object.values(card.byKind).every(Number.isFinite), `byKind 有非有限数：${JSON.stringify(card.byKind)}`);
  assert.ok(Object.values(card.bySeverity).every(Number.isFinite), `bySeverity 有非有限数：${JSON.stringify(card.bySeverity)}`);
  assert.equal(card.byKind.risk, 1);
  assert.equal(card.bySeverity.minor, 1);
  assert.deepEqual(Object.keys(card.byKind).sort(), [...FINDING_KINDS].sort(), '合法键只有一份：domain/types.ts 的 FINDING_KINDS');
});

test('并发：写盘在飞时强制重读盘，不许把旧副本装回内存（30 条改动一条都不许丢）', async () => {
  // 真事故：探针自己会调 `tester_status` → `store.load(true)`，而分派/回收在不停地 mutate。
  // 读回来的是"写之前"的内容，而 version 检查会放行它（version 是 mutate 当时就顶上去的）——
  // 旧副本一旦被装回内存，下一次 mutate 就把它写回磁盘：30 条事件只活下来 15 条。
  const path = scratchPath('run-store-race.json');
  const store = new RunStore(path);
  store.set(createRun('并发落盘', { paths: ['src'] }));
  await store.persist();

  const rounds = 30;
  for (let index = 0; index < rounds; index += 1) {
    const writing = store.mutate((run) => pushEvent(run, 'scout', `第 ${index} 条`));
    await Promise.all([writing, store.load(true)]);
  }
  await store.load(true);

  assert.equal(store.current()!.events.length, rounds, '内存里每条改动都要活下来');
  // 盘上是"快照 + 增量"：用同一份文件重新读回来，必须一条不少（写回旧副本就是这里丢的）。
  const reread = new RunStore(path);
  assert.equal((await reread.load(true))?.events.length, rounds, '磁盘上也要是完整的（写回旧副本就是这里丢的）');
});

test('写盘失败必须让调用方知道：mutate 抛错（不再回"已经记上了"），startRun/clear 同理', async () => {
  // 真事故（blocker）：`persist` 用 `.catch(() => {})` 吞掉写盘错误，于是 `tester_finding` 回
  // "已记成已验证"、`tester_report` 照常出报告，而盘上什么都没有——宿主重启后整次测试消失。
  const { writeFileSync } = await import('node:fs');
  const blocker = scratchPath('blocked-dir');
  writeFileSync(blocker, 'x'); // 父路径是普通文件：写它下面必然失败（ENOTDIR/EEXIST）
  const store = new RunStore(join(blocker, 'run.json'));
  store.set(createRun('写盘失败', { paths: ['src'] }));

  await assert.rejects(() => store.mutate((run) => pushEvent(run, 'scout', '记一条')), /没有落盘/, 'mutate 必须抛：上层据此如实报错');
  assert.equal(existsSync(join(blocker, 'run.json')), false, '盘上确实什么都没写');
  assert.equal(store.current()!.events.length, 1, '内存里改动还在（这一点也要如实告诉调用方：那条错误信息就是"内存里改过了，重启就没了"）');
  await assert.rejects(() => store.persist(), /没有落盘/, 'persist 同样抛');

  // 一次失败不毒化后续的写：换个能写的位置再 persist 就该成功。
  const good = new RunStore(scratchPath('after-failure.json'));
  good.set(store.current()!);
  await good.persist();
  assert.equal((await new RunStore(good.path).load())?.title, '写盘失败');
});

test('启动清理不许冲掉期间新建的 run（读盘不覆盖更新的内存）', async () => {
  const path = scratchPath('leftovers-race.json');
  writeFileSync(path, JSON.stringify(staleRun()));
  const store = new RunStore(path);

  const pending = store.cleanLeftovers((run) => settleOrphans(run));
  const fresh = createRun('刚新建的', { paths: [] });
  store.set(fresh); // 读盘还没回来，用户已经点了「新建并开跑」

  assert.equal(await pending, 0, '期间有人动过内存 → 盘上那份不是遗留，什么都不清');
  assert.equal(store.current(), fresh, '内存里还是刚新建的那份');
  assert.equal(fresh.tasks.length, 0, '新 run 一个字都没被改过');

  // 反过来：没人动过，遗留就真的被清掉，并且**落盘**（面板接下来看到的就是清过的）。
  const clean = new RunStore(path);
  assert.equal(await clean.cleanLeftovers((run) => settleOrphans(run)), 1);
  assert.equal(clean.current()!.tasks[0]!.state, 'failed');
  const reread = new RunStore(path);
  await reread.load(true);
  assert.equal(reread.current()!.tasks[0]!.state, 'failed', '清完要落盘，不能只改内存');
});

/** 上一进程留下的一份 run：一个探针还在"在跑"。 */
function staleRun() {
  const run = createRun('重启前', { paths: [] });
  const task = startTask(run, { label: '架构', area: 'a', prompt: 'p', provider: 'spawn' });
  task.state = 'running';
  return run;
}
test('同一个 tick 的多次 mutate 合并成一次写；内容没变就完全不写（真发现 f_e2971854）', async () => {
  const path = scratchPath('write-coalesce.json');
  const store = new RunStore(path);
  store.set(createRun('合并写', { paths: [] }));
  await store.persist();

  // 并发分派里多个 worker 同时回收就是这个形状：同一个 tick 的多路 mutate。
  const before = store.writes;
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.mutate((run) => recordEvidence(run, { command: `echo ${index}`, output: 'x', source: 'host' }))));
  assert.equal(store.writes - before, 1, '20 路并发只写一次盘');
  assert.equal(store.current()!.evidence.length, 20, '每一条改动都在（合并的是 IO，不是状态）');
  const reread = new RunStore(path);
  const onDisk = await reread.load(true);
  assert.equal(onDisk?.evidence.length, 20, '盘上是最新状态：await 结束就意味着已经落盘（快照 + 增量 + 旁路读回来）');
  assert.equal(onDisk?.evidence[0]?.output, 'x', '证据输出走旁路文件，读回来也要原样');

  // 一字不差：连一次序列化+写盘都不做。
  const writes = store.writes;
  await store.persist();
  assert.equal(store.writes, writes, '内容没变不写盘');

  // 顺序的多次 mutate 仍然各自落盘（持久性优先于吞吐：await 回来就是已经在盘上）。
  const sequential = store.writes;
  for (let index = 0; index < 3; index += 1) await store.mutate((run) => pushEvent(run, 'scout', `顺序第 ${index} 条`));
  assert.equal(store.writes - sequential, 3);
  assert.equal((await new RunStore(path).load(true))?.events.length, 3);
});

test('run 文件有字节预算：证据到上限后不再无限长大（真发现 f_e2971854 的另一半）', async () => {
  const path = scratchPath('run-byte-budget.json');
  const store = new RunStore(path);
  store.set(createRun('预算', { paths: [] }));
  const big = 'x'.repeat(8000); // MAX_OUTPUT_CHARS：单条证据的留存上限
  await Promise.all(
    Array.from({ length: MAX_EVIDENCE + 50 }, (_, index) => store.mutate((current) => recordEvidence(current, { command: `echo ${index}`, output: big, source: 'host' }))),
  );
  assert.equal(store.current()!.evidence.length, MAX_EVIDENCE, '证据停在硬上限上');
  // 字节预算按**全部落盘产物**算：快照 + 增量 + 两个旁路文件（只量快照会让增量悄悄无限长）。
  const size = [path, `${path}.delta.jsonl`, `${path}.evidence.jsonl`, `${path}.prompts.jsonl`]
    .map((file) => (existsSync(file) ? statSync(file).size : 0))
    .reduce((sum, bytes) => sum + bytes, 0);
  assert.ok(size < 3 * 1024 * 1024, `落盘总量要有字节预算，实际 ${(size / 1024).toFixed(0)}KB`);
});
