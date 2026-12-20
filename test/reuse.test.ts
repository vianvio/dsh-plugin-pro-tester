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
  assert.equal(kept.length, REUSE_MAX, '超上限截断后名册应恰好保留 REUSE_MAX 个');
  assert.equal(keptChildren(session).length, 0, '收干净之后名册为空');
});

test('结果文件等待：出现了就读到；超时返回 undefined（调用方据此回落新起）', async () => {
  const { awaitDraft } = await import('../src/pro-tester/host/reuse.js');
  const { mkdirSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'reuse-draft-'));
  const rel = '.pro-tester/results/run_1/turn.json';
  const file = join(dir, rel);
  mkdirSync(join(dir, '.pro-tester', 'results', 'run_1'), { recursive: true });
  const run = { scope: { paths: [], repo: dir } };
  const since = Date.now();
  writeFileSync(file, '{"summary":"ok"}');
  assert.equal(await awaitDraft(rel, since - 1, 1000, undefined, run), '{"summary":"ok"}', '比 since 新就读到');
  assert.equal(await awaitDraft(rel, Date.now() + 60_000, 300, undefined, run), undefined, '比 since 旧（= 上一轮的文件）不算');
  assert.equal(await awaitDraft('.pro-tester/results/run_1/never.json', since, 300, undefined, run), undefined, '等不到就返回 undefined（不许挂死）');
  // 越出 .pro-tester/results/<runId>/ 边界的路径必须被拒绝
  writeFileSync(join(dir, 'outside.json'), '{"secret":1}');
  assert.equal(await awaitDraft('outside.json', since - 1, 200, undefined, run), undefined, '越界路径不得读取');
});

/** 0.2.1 `startActivation` 入参里测试关心的那一点。 */
interface ActivationSpecLike {
  provider?: string;
  label?: string;
  childId?: string;
  delivery?: string;
  request?: { parent?: unknown; prompt?: { text?: unknown }[] };
}

test('平台三项：能力缺失 / 调用失败都回落，不许抛；0.2.1 的 startActivation / drainChildren / messageId 也认', async () => {
  const { startResident, followup, drainResident } = await import('../src/pro-tester/host/resident.js');
  const signal = new AbortController().signal;
  assert.equal(await startResident({}, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal }), undefined, '没有 startContinuable / startActivation 就不起常驻');
  assert.deepEqual(await followup({}, 's', 'c', 'text', signal), { ok: false, error: '这台宿主不支持续话（没有 subagents.prompt）' });
  await drainResident({}, {}, ['c']); // 没这个方法：静默无操作（不算失败）

  // 起常驻成功：把平台给的 childId 带回来；抛错时回落 undefined
  const ok = await startResident({ startContinuable: async () => ({ childId: 'child-9' }) }, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal });
  assert.deepEqual(ok, { childId: 'child-9' });
  assert.equal(await startResident({ startContinuable: async () => { throw new Error('UNSUPPORTED_CAPABILITY'); } }, { provider: 'spawn', label: 'x', text: 'y', parent: {}, signal }), undefined);

  // 0.2.1：startActivation 起常驻（预留 childId、delivery caller），drainChildren 收
  const specs: ActivationSpecLike[] = [];
  const drains: { parent: unknown; ids: string[] }[] = [];
  let disposedByDrain = 0;
  const platform = {
    startActivation: async (spec: ActivationSpecLike) => {
      specs.push(spec);
      return { childId: String(spec.childId), result: Promise.resolve({}), dispose: async () => void (disposedByDrain += 1) };
    },
    drainChildren: async (parent: unknown, ids: string[]) => void drains.push({ parent, ids }),
  };
  const parent = { id: 'parent' };
  const started021 = await startResident(platform, { provider: 'spawn', label: '常驻', text: '正文', parent, signal });
  assert.ok(started021?.childId, '0.2.1 起常驻要回 childId');
  assert.equal(specs[0]?.provider, 'spawn');
  assert.equal(specs[0]?.label, '常驻');
  assert.equal(specs[0]?.delivery, 'caller');
  assert.equal(specs[0]?.request?.parent, parent);
  assert.equal(specs[0]?.request?.prompt?.[0]?.text, '正文');
  assert.equal(typeof specs[0]?.childId, 'string', 'childId 要预留（reserved 才是可续话的本地孩子）');
  await drainResident(platform, parent, [started021!.childId]);
  assert.equal(drains.length, 1);
  assert.deepEqual(drains[0], { parent, ids: [started021!.childId] });
  assert.equal(disposedByDrain, 0, 'drainChildren 负责释放，不重复 dispose');

  // 平台没有 drain 时，用 activation.dispose 兜底；缺 dispose 的 activation 不认（否则泄漏）
  let disposedByFallback = 0;
  const noDrain = {
    startActivation: async (spec: ActivationSpecLike) => ({ childId: String(spec.childId), result: Promise.resolve({}), dispose: async () => void (disposedByFallback += 1) }),
  };
  const fallback = await startResident(noDrain, { provider: 'spawn', label: 'x', text: 'y', parent, signal });
  await drainResident(noDrain, parent, [fallback!.childId]);
  assert.equal(disposedByFallback, 1, '没有 drain 的时候要自己释放 activation');
  assert.equal(await startResident({ startActivation: async () => ({ childId: 'x', result: Promise.resolve({}) }) }, { provider: 'spawn', label: 'x', text: 'y', parent, signal }), undefined, '缺 dispose 的 activation 不认');

  // 追问：受理 → ok；被拒 → 带原因；0.2.1 的 {messageId} 也算受理
  assert.deepEqual(await followup({ prompt: async () => ({ ok: true }) }, 's', 'c', 't', signal), { ok: true });
  assert.deepEqual(await followup({ prompt: async () => ({ messageId: 'm-1' }) }, 's', 'c', 't', signal), { ok: true });
  assert.deepEqual(await followup({ prompt: async () => ({ ok: false, error: { message: '父会话不在了' } }) }, 's', 'c', 't', signal), { ok: false, error: '父会话不在了' });
  assert.equal((await followup({ prompt: async () => { throw new Error('boom'); } }, 's', 'c', 't', signal)).ok, false);

  // 0.2.2：拍平 startActivation、不带已废弃字段的 prompt、且 drain 只释放自己的 activation（不误调 drainDescendants 清整棵树）
  const flatSpecs: Record<string, any>[] = [];
  const promptCalls: Record<string, any>[] = [];
  let treeDrained = 0;
  let disposed022 = 0;
  const platform022 = {
    getProvider: (name: string) => (name === 'spawn' ? { name } : undefined),
    startActivation: async (spec: Record<string, any>) => {
      flatSpecs.push(spec);
      return { childId: String(spec.childId), result: Promise.resolve({}), dispose: async () => void (disposed022 += 1) };
    },
    prompt: async (req: Record<string, any>) => {
      promptCalls.push(req);
      return { messageId: 'm-022' };
    },
    drainDescendants: async () => {
      treeDrained += 1;
    },
  };
  const started022 = await startResident(platform022, { provider: 'spawn', label: '常驻022', text: '正文022', parent, signal });
  assert.ok(started022?.childId);
  assert.equal(flatSpecs[0]?.request, undefined, '0.2.2 常驻 startActivation 必须拍平到顶层');
  assert.equal(flatSpecs[0]?.parent, parent);
  assert.equal(flatSpecs[0]?.prompt?.[0]?.text, '正文022');
  assert.deepEqual(await followup(platform022, 's', started022!.childId, '继续', signal), { ok: true });
  assert.equal(promptCalls[0]?.parentSessionId, undefined, '0.2.2 SubagentPromptRequest 不再带已移除的 parentSessionId');
  assert.equal(promptCalls[0]?.mode, undefined, '0.2.2 SubagentPromptRequest 不再带已移除的 mode');
  await drainResident(platform022, parent, [started022!.childId]);
  assert.equal(treeDrained, 0, '0.2.2 不可调用 drainDescendants 误伤父树上的其他子代理');
  assert.equal(disposed022, 1, '0.2.2 应通过对应 activation.dispose() 精准回收常驻孩子');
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
      // 常驻起法：首轮提示词里已经带上结果文件路径（不再起完立刻重复 followup 一整份 prompt）。
      startResident: async (request: { text: string }) => {
        children += 1;
        sent.push(`start:${request.text.includes('把最终 JSON') ? 'first-with-draft' : 'missing-draft'}`);
        return { childId: `child-${children}` };
      },
    },
  } as never);

  const task = (label: string) => ({ label, area: 'src', prompt: '按你的策略审这个范围', provider: 'spawn', strategy: 'duplication', strategyLabel: '重复代码' });
  // 第一次：新起（首轮即带结果文件路径，不再多发一次重复 followup），并留在名册里
  await dispatch(deps, { tasks: [task('重复代码（第一轮）')], wait: true });
  const firstKey = [...kept.keys()][0];
  assert.ok(firstKey?.startsWith('probe|run:'), `第一次应当把子代理留在名册里（键=${firstKey}）`);
  assert.equal(children, 1, '第一次起了一个常驻子代理');
  assert.equal(sent.length, 1, '首轮只在 startResident 里发一次（不重复 followup）');
  assert.match(sent[0]!, /first-with-draft/);

  // 第二次：同一个方向 → 走复用（不新起），并且回收它写在结果文件里的结论
  await dispatch(deps, { tasks: [task('重复代码（第二轮）')], wait: true });
  assert.equal(children, 1, '第二次**没有再起子代理**（复用那个常驻的）');
  assert.deepEqual(started, [], 'start 一次都没被调用');
  assert.equal(sent.length, 2, '第二次投了一条追问');
  assert.match(sent[1]!, /delta/, '追问里带着"自你上次分析以来变了什么"');
  assert.ok(run.events.some((event) => event.message.includes('复用了上次的子代理')), '时间线上要留一条（看得见它复用了）');
});

test('reuse-run 降级路径 + TTL 过期自动 drain + stopEverything 连常驻一并释放', async (t) => {
  const { dispatchDeps } = await import('./helpers/dispatch-deps.js');
  const { runViaReuse } = await import('../src/pro-tester/dispatch/reuse-run.js');
  const { keepChild, takeKept, REUSE_TTL_MS } = await import('../src/pro-tester/host/reuse.js');
  const { stopEverything } = await import('../src/pro-tester/host/panel-wiring.js');
  const { createRun } = await import('../src/pro-tester/persistence/mutations.js');

  const run = createRun('复用降级', { paths: ['src'], repo: '/tmp/demo' });
  const taskInput = { label: '重复代码', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'duplication' };
  const key = { key: 'probe|run:1|duplication', kind: 'probe' as const };
  const evicted: string[] = [];
  const baseDeps = (overrides: Partial<NonNullable<ReturnType<typeof dispatchDeps>['reuse']>>) =>
    dispatchDeps(run, {
      parent: { id: 'p' },
      log: () => undefined,
      reuse: {
        enabled: true,
        take: () => ({ childId: 'c_old' }),
        keep: () => undefined,
        evict: async (k: string) => { evicted.push(k); },
        followup: async () => ({ ok: true }),
        awaitDraft: async () => undefined,
        startResident: async () => undefined,
        ...overrides,
      },
    });

  const r1 = await runViaReuse(baseDeps({ followup: async () => ({ ok: false, error: 'gone' }) }), taskInput, key);
  assert.equal(r1, undefined);
  assert.equal(evicted.length, 1);

  const r2 = await runViaReuse(baseDeps({ awaitDraft: async () => undefined }), taskInput, key);
  assert.equal(r2, undefined);
  assert.equal(evicted.length, 2);

  const r3 = await runViaReuse(baseDeps({ awaitDraft: async () => '{not-json' }), taskInput, key);
  assert.equal(r3, undefined);
  assert.equal(evicted.length, 3);

  const drained: string[][] = [];
  const service = { drainChildren: async (_parent: unknown, ids: string[]) => { drained.push(ids); } };
  const session = `ttl-${Math.random().toString(36).slice(2)}`;
  const realNow = Date.now;
  let fakeNow = realNow();
  t.mock.method(Date, 'now', () => fakeNow);
  keepChild(session, 'k_ttl', 'child_ttl', { id: 'parent-1' }, service);
  fakeNow += REUSE_TTL_MS + 1000;
  assert.equal(takeKept(session, 'k_ttl', service), undefined, '超过 TTL 必须返回 undefined');
  assert.deepEqual(drained, [['child_ttl']], 'TTL 过期必须顺手 drain 释放常驻席位');

  keepChild(session, 'k_live', 'child_live', { id: 'parent-2' }, service);
  const stopped = await stopEverything(service, session, async () => ({ children: 1, errors: [] }));
  assert.equal(stopped.children, 2);
  assert.deepEqual(drained.at(-1), ['child_live']);
});
