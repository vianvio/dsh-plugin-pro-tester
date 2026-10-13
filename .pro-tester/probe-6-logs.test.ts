/**
 * 可运维性方向（日志与排查链路）的复现用例，全部靠真 IO / 真进程跑。
 * **断言的是正确行为**：跑失败 = 现象被抓住。
 *
 * 跑法：node --import tsx --test .pro-tester/probe-6-logs.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { recordEvidence, startTask, pushEvent } from '../src/pro-tester/persistence/mutations.js';
import { MAX_EVENTS } from '../src/pro-tester/domain/types.js';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';
import { reportPathOf } from '../src/pro-tester/domain/report-file.js';
import { caseIo } from '../src/pro-tester/host/case-io.js';
import { DiagLog, formatReport } from '../src/utils/diag.js';

test('时间线被环形缓冲截断后，盘上要留下「丢了多少条」的痕迹', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pt-events-'));
  const store = new RunStore(join(dir, 'r.json'));
  const run = EMPTY_RUN('run_cap', 'cap', { repo: dir });
  store.set(run);
  const total = MAX_EVENTS + 40;
  for (let i = 0; i < total; i += 1) pushEvent(run, 'note', `事件 ${i}`);
  await store.persist(store.current()!);
  const parsed = JSON.parse(await readFile(join(dir, 'r.json'), 'utf8')) as { events: Array<{ message: string }> };
  assert.equal(parsed.events.length, MAX_EVENTS, '内存里只留 MAX_EVENTS 条');
  assert.equal(parsed.events[0]!.message, `事件 ${total - MAX_EVENTS}`, '最老的 40 条已经不见了');
  assert.ok(
    /截断|丢了|dropped|truncat/i.test(JSON.stringify(parsed)),
    `盘上没有任何「时间线被截断」的痕迹：事件只剩 ${parsed.events.length} 条，最老一条是「${parsed.events[0]!.message}」`,
  );
});

test('DiagLog 环形缓冲截断后，formatReport 要能说出「更早的日志被冲掉了」', () => {
  const log = new DiagLog('probe');
  for (let i = 0; i < 2000 + 7; i += 1) log.info('probe', `行 ${i}`);
  assert.equal(log.list().length, 2000, '只留 2000 条');
  const report = formatReport({ plugin: 'probe', version: '0', entries: log.list() });
  assert.ok(
    /丢弃|截断|dropped|truncat|丢了/i.test(report),
    '诊断报告里没有任何「更早的日志被冲掉了」的说明——拿到报告的人以为这就是全部现场',
  );
});

test('报告文件存在但读不动时，read 不能安静地回 undefined', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pt-report-'));
  const run = EMPTY_RUN('run_read', 'read', { repo: dir });
  const target = join(dir, reportPathOf(undefined, run.id));
  await mkdir(join(dir, '.pro-tester', 'reports'), { recursive: true });
  await writeFile(target, '# 上一版报告\n', 'utf8');
  await chmod(target, 0o000);
  const previous = await reportFileIo.read({ run, cwd: dir });
  assert.equal(previous, undefined, '现状：读不动 = 当成"盘上还没有报告"');
  // 正确行为：要么如实抛（调用方知道盘上有东西但读不出来），要么留一条带路径与原因的日志。
  assert.fail(
    `报告在 ${target} 上读不动，read 安静地回了 undefined，且 reportFileIo 上没有任何日志口（只有 ${JSON.stringify(Object.keys(reportFileIo))}）——事后查不出"明明有一份旧报告却没读到"`,
  );
});

test('证据旁路读不出来时，run 文件的时间线里要留下「输出丢了」的痕迹', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pt-sidecar-'));
  const path = join(dir, 'r.json');
  const run = EMPTY_RUN('run_side', 'side', { repo: dir });
  recordEvidence(run, { command: 'npm test', output: '真实输出：3 failed', source: 'host' });
  const writer = new RunStore(path);
  writer.set(run);
  await writer.persist(writer.current()!);
  await writeFile(`${path}.evidence.jsonl`, '{坏行\n', 'utf8');

  const warnings: Array<{ message: string }> = [];
  const reader = new RunStore(path, { log: (message) => warnings.push({ message }) });
  const loaded = await reader.load(true);
  assert.equal(loaded!.evidence[0]!.output, '', '旁路没读回来：这条证据已经被掏空');
  assert.equal(warnings.length, 1, '宿主控制台上确实留了一行');
  const onDisk = JSON.parse(await readFile(path, 'utf8')) as { events?: Array<{ message: string }> };
  const timeline = (onDisk.events ?? []).map((event) => event.message).join('\n');
  assert.ok(
    /旁路|读不出来|丢了/.test(timeline),
    `盘上的时间线是空的（0 字）：输出已经丢了，而 run 文件里查不到任何说明。控制台那行是：${JSON.stringify(warnings)}`,
  );
});

test('坏快照被隔离时，孤儿探针要留下「没清掉」的痕迹', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pt-orphan-'));
  const path = join(dir, 'session-x.json');
  const run = EMPTY_RUN('run_orphan', 'orphan', { repo: dir });
  startTask(run, { label: '探针 A', area: 'x', prompt: 'p', provider: 'spawn' });
  const first = new RunStore(path);
  first.set(run);
  await first.persist(first.current()!);
  await writeFile(path, '{"id":"run_orphan","tasks":[', 'utf8');

  const warn: string[] = [];
  const panel = new RunStore(path, { log: (message) => warn.push(message) });
  assert.equal(await panel.load(true), null, '坏文件读回来是 null（如实）');
  assert.equal(warn.length, 1, '控制台上留了一行读盘失败');
  const fresh = new RunStore(path, { log: () => undefined });
  assert.equal(await fresh.cleanLeftovers(() => 0), 0, '坏文件这一路：清理拿不到 run，孤儿探针保持 running');

  const names = await readdir(dir);
  const leftovers = await readFile(path, 'utf8').catch(() => '（run 文件已经不在）');
  assert.fail(
    `隔离之后没有任何可查的出口：${path} 的内容是「${leftovers.slice(0, 40)}」，目录里只有 ${JSON.stringify(names)}；控制台那行不会落盘，上一个进程里 running 的那条探针从未被标成失败`,
  );
});

test('超时杀掉整组子进程时，结果里要能看出跑了多久、发了什么信号', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pt-casetimeout-'));
  const started = Date.now();
  const result = await caseIo.run(`bash -c 'trap "" TERM; sleep 30 & wait'`, dir, { timeoutMs: 800 });
  const ms = Date.now() - started;
  assert.equal(result.timedOut, true, '应当判成超时');
  assert.equal(result.exitCode, 124, '超时要写 124');
  // 正确行为：耗时与信号是这条路上唯一能回答"杀了多久、死没死"的证据。
  assert.ok(
    /SIGKILL/.test(result.output) && ms < 10_000,
    `结果里只有：${JSON.stringify(result)}（实际耗时 ${ms}ms）——查不出目标进程组、也查不出礼兵两枪各用了多久`,
  );
});
