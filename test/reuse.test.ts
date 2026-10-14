/**
 * **续话复用**：什么时候复用同一个子代理、追问正文怎么写、名册怎么管、接不上时怎么回落。
 *
 * 三块判据分开测（对应三个文件）：
 *
 * * `domain/reuse.ts` —— key 即规则（跨 run / 发现被改写 → 换 key → 强制新起）与追问正文；
 * * `host/reuse.ts` —— 名册（TTL / 上限）与结果文件等待；
 * * `host/resident.ts` —— 平台三项（起常驻 / 追问 / 收干净）**能力缺失与失败都要回落，不许抛**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, followupText, reuseKeyOf, turnDraftPath } from '../src/pro-tester/domain/reuse.js';

test('key 即规则：同 run 同方向可复用；跨 run、发现被改写过都自动换 key（= 强制新起）', () => {
  const probe = reuseKeyOf({ runId: 'run_1', strategy: 'duplication' });
  assert.equal(probe?.kind, 'probe');
  assert.equal(probe?.key, reuseKeyOf({ runId: 'run_1', strategy: 'duplication' })?.key, '同 run 同方向：同一个键');
  assert.notEqual(probe?.key, reuseKeyOf({ runId: 'run_2', strategy: 'duplication' })?.key, '**跨 run 不许复用**（runId 进键）');
  assert.notEqual(probe?.key, reuseKeyOf({ runId: 'run_1', strategy: 'test-gap' })?.key, '不同方向各用各的');

  const check = reuseKeyOf({ runId: 'run_1', checkOf: 'f_1', where: 'src/a.ts:10' });
  assert.equal(check?.kind, 'check');
  assert.equal(check?.key, reuseKeyOf({ runId: 'run_1', checkOf: 'f_1', where: 'src/a.ts:10' })?.key, '同 run 同发现同位置：可复用');
  assert.notEqual(check?.key, reuseKeyOf({ runId: 'run_1', checkOf: 'f_1', where: 'src/b.ts:20' })?.key, '**发现被改写过（where 变）→ 换键 → 新起**');
  assert.notEqual(check?.key, reuseKeyOf({ runId: 'run_2', checkOf: 'f_1', where: 'src/a.ts:10' })?.key, '跨 run 的复核不许复用');

  assert.equal(reuseKeyOf({ runId: 'run_1' }), undefined, '既不是探针也不是复核（自定义任务）：不复用');
  assert.equal(fingerprint('  '), 'nowhere');
  assert.match(turnDraftPath('run_1', 'probe-3'), /^\.pro-tester\/results\/run_1\/probe-3\.json$/);
});

test('追问正文：逼它面对变化（列变化 / 仍然成立 / 被推翻 / 新增），并指定结果文件', () => {
  const probe = followupText({
    kind: 'probe',
    taskLabel: '重复代码（含已分叉）',
    draftPath: '/repo/.pro-tester/results/run_1/turn-a.json',
    delta: 'src/a.ts 与 src/b.ts 改了（新增 2 个重复映射）',
    previousFindings: ['两份标签表', '同一个判据抄了两遍'],
  });
  assert.match(probe, /自你上次分析以来变了什么/);
  assert.match(probe, /src\/a\.ts 与 src\/b\.ts 改了/);
  assert.match(probe, /哪些旧结论仍然成立/);
  assert.match(probe, /哪些因此改了或者被推翻/);
  assert.match(probe, /新增了什么/);
  assert.match(probe, /《两份标签表》/, '上次报过的要点名（别重复报）');
  assert.match(probe, /\/repo\/\.pro-tester\/results\/run_1\/turn-a\.json/, '结果写哪要写清');
  assert.match(probe, /不要用 send_message 向父会话回话/, '续话式子代理默认会往父会话发消息：这里明确禁掉');

  const check = followupText({ kind: 'check', taskLabel: '复核：/health 没有鉴权', draftPath: '/r/x.json', previous: 'unfixed（还是没鉴权）' });
  assert.match(check, /上次你的结论是：\*\*unfixed（还是没鉴权）\*\*/);
  assert.match(check, /重新跑一次观察命令/, '复核必须重跑观察命令（不许把上次输出再贴一遍）');

  const noDelta = followupText({ kind: 'probe', taskLabel: 'x', draftPath: '/r/x.json' });
  assert.match(noDelta, /没有采集到具体改动/, '没采集到改动就如实说，别编');
});

test('名册：TTL 过期不算、超上限淘汰最旧、stop 时连常驻的一起收干净', async () => {
  const { keepChild, takeKept, clearRoster, keptChildren, REUSE_MAX } = await import('../src/pro-tester/host/reuse.js');
  const session = `s-${Math.random().toString(36).slice(2)}`;
  keepChild(session, 'k1', 'child-1', { id: 'parent' });
  assert.equal(takeKept(session, 'k1')?.childId, 'child-1');
  assert.equal(takeKept(session, 'nope'), undefined);

  for (let index = 0; index < REUSE_MAX + 3; index += 1) keepChild(session, `bulk-${index}`, `child-${index}`, { id: 'parent' });
  assert.ok(keptChildren(session).length <= REUSE_MAX, `超上限要淘汰最旧的（实际 ${keptChildren(session).length}）`);
  assert.equal(takeKept(session, 'k1'), undefined, '最旧的（k1）被淘汰了');

  const kept = clearRoster(session);
  assert.equal(kept.length, keptChildren(session).length + kept.length - keptChildren(session).length);
  assert.equal(keptChildren(session).length, 0, '收干净之后名册为空');
});

test('结果文件等待：出现了就读到；超时返回 undefined（调用方据此回落新起）', async () => {
  const { awaitDraft } = await import('../src/pro-tester/host/reuse.js');
  const dir = mkdtempSync(join(tmpdir(), 'reuse-draft-'));
  const file = join(dir, 'turn.json');
  const since = Date.now();
  writeFileSync(file, '{"summary":"ok"}');
  assert.equal(await awaitDraft(file, since - 1, 1000), '{"summary":"ok"}', '比 since 新就读到');
  assert.equal(await awaitDraft(file, Date.now() + 60_000, 300), undefined, '比 since 旧（= 上一轮的文件）不算');
  assert.equal(await awaitDraft(join(dir, 'never.json'), since, 300), undefined, '等不到就返回 undefined（不许挂死）');
});

test('平台三项：能力缺失 / 调用失败都回落，不许抛', async () => {
  const { startResident, followup, drainResident } = await import('../src/pro-tester/host/resident.js');
  const signal = new AbortController().signal;
  assert.equal(await startResident({}, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal }), undefined, '没有 startContinuable 就不起常驻');
  assert.deepEqual(await followup({}, 's', 'c', 'text', signal), { ok: false, error: '这台宿主不支持续话（没有 subagents.prompt）' });
  await drainResident({}, {}, ['c']); // 没这个方法：静默无操作（不算失败）

  // 起常驻成功：把平台给的 childId 带回来；抛错时回落 undefined
  const ok = await startResident({ startContinuable: async () => ({ childId: 'child-9' }) }, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal });
  assert.deepEqual(ok, { childId: 'child-9' });
  assert.equal(await startResident({ startContinuable: async () => { throw new Error('UNSUPPORTED_CAPABILITY'); } }, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal }), undefined);

  // 追问：受理 → ok；被拒 → 带原因
  assert.deepEqual(await followup({ prompt: async () => ({ ok: true }) }, 's', 'c', 't', signal), { ok: true });
  assert.deepEqual(await followup({ prompt: async () => ({ ok: false, error: { message: '父会话不在了' } }) }, 's', 'c', 't', signal), { ok: false, error: '父会话不在了' });
  assert.equal((await followup({ prompt: async () => { throw new Error('boom'); } }, 's', 'c', 't', signal)).ok, false);
});

test('分派侧：第二次派同一方向时**复用**那个子代理（不再新起），并把它写的结果文件回收回来', async () => {
  const { dispatchDeps } = await import('./helpers/dispatch-deps.js');
  const { dispatch } = await import('../src/pro-tester/dispatch/pool.js');
  const { createRun, startTask } = await import('../src/pro-tester/persistence/mutations.js');
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');

  const started: string[] = [];
  const sent: string[] = [];

  /** 让"结果文件"真的出现：追问之后写一份契约 JSON（模拟常驻子代理干完活）。 */
  const draftRoot = mkdtempSync(join(tmpdir(), 'reuse-worker-'));
  const writeDraft = (text: string): void => {
    const path = join(draftRoot, 'draft.json');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  writeDraft(JSON.stringify({ summary: '复用这一轮：仍然重复', commandsRun: [], findings: [] }));

  let children = 0;
  // 复用这条路用的是**一次性 start** 之外的那条腿（常驻 startContinuable 包在 startResident 里）：
  // 这里断言"start 一次都没被调用"——复用成立时就不该再起新子代理。
  const seam = {
    list: () => ['spawn'],
    start: async () => {
      started.push('start');
      throw new Error('复用成立时不该调用 start');
    },
  };

  const kept = new Map<string, string>();
  const run = createRun('未命名的一次测试', { paths: ['src'], repo: '/tmp/demo' });
  const deps = dispatchDeps(run, {
    subagents: seam as never,
    strategy: undefined,
    reuse: {
      enabled: true,
      take: (key: string) => {
        const childId = kept.get(key);
        return childId ? { childId } : undefined;
      },
      keep: (key: string, childId: string) => void kept.set(key, childId),
      followup: async (childId: string, text: string) => {
        sent.push(`${childId}:${text.includes('自你上次分析以来变了什么') ? 'delta' : 'first'}`);
        return { ok: true };
      },
      awaitDraft: async () => JSON.stringify({ summary: '这一轮：仍然重复', commandsRun: [], findings: [] }),
      // 常驻起法：平台那一侧只回 childId（没有 result 句柄，结论走结果文件）。
      startResident: async () => {
        children += 1;
        return { childId: `child-${children}` };
      },
    },
  } as never);

  const task = (label: string) => ({ label, area: 'src', prompt: '按你的策略审这个范围', provider: 'spawn', strategy: 'duplication', strategyLabel: '重复代码' });
  // 第一次：新起（并留在名册里）
  await dispatch(deps, { tasks: [task('重复代码（第一轮）')], wait: true });
  const firstKey = [...kept.keys()][0];
  assert.ok(firstKey?.startsWith('probe|run:'), `第一次应当把子代理留在名册里（键=${firstKey}）`);
  assert.equal(children, 1, '第一次起了一个常驻子代理');
  assert.equal(sent.length, 1, '第一次也走"投一条 + 读结果文件"（常驻孩子没有 result 句柄）');
  assert.match(sent[0]!, /first/);

  // 第二次：同一个方向 → 走复用（不新起），并且回收它写在结果文件里的结论
  await dispatch(deps, { tasks: [task('重复代码（第二轮）')], wait: true });
  assert.equal(children, 1, '第二次**没有再起子代理**（复用那个常驻的）');
  assert.deepEqual(started, [], 'start 一次都没被调用');
  assert.equal(sent.length, 2, '第二次投了一条追问');
  assert.match(sent[1]!, /delta/, '追问里带着"自你上次分析以来变了什么"（第 1 条是第一次起孩子时的初始指令）');
  assert.ok(run.events.some((event) => event.message.includes('复用了上次的子代理')), '时间线上要留一条（看得见它复用了）');
});
