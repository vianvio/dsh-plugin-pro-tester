/**
 * **修复监督**：只有点过「开始修复」的那个会话会被拦；用户一中断/一说话就解除；别的会话不受影响。
 *
 * 这套机制是"程序化地保证任务不半途而废"，所以每条边界都要能被复现：
 *
 * * 装的是 `agent/turn-stopping`（这一轮要结束了）与 `agent/pre-step`（用户又说话了）；
 * * 拦的手段是 `agent.steer(...)`——它把消息塞进 `inbox.next-step`，那一轮就不会 break；
 * * 解除有四条路：用户又发消息、用户中断（abort）、全部有归宿、到上限。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFixWatch, onTurnStopping, onUserMessage, pendingFixItems } from '../src/pro-tester/domain/fix-loop.js';
import { nudgeText } from '../src/pro-tester/domain/nudge-text.js';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { createRun, pushEvent, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import type { Run } from '../src/pro-tester/domain/types.js';

/** 造一份带清单的 run：默认两条没有归宿的发现 + 一条已修复。 */
function runWithChecklist(): Run {
  const run = createRun('修复监督', { paths: ['src'], repo: '/tmp/demo' });
  for (const [id, title] of [['f_a', '第一条问题'], ['f_b', '第二条问题'], ['f_c', '已经修好的']] as const) {
    run.findings.push({ id, title, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  }
  run.checklist = { results: { f_c: { status: 'fixed', at: 1 } } };
  return run;
}

/** 一个够真的宿主 ctx：`on` 只是把处理器存下来，测试自己触发。 */
function fakeCtx() {
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  return {
    handlers,
    ctx: { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never,
  };
}

test('判据：武装之前一律不拦；武装之后"还剩几条"按清单算（不修/需人工确认都算有归宿）', () => {
  const run = runWithChecklist();
  const notWatching = onTurnStopping(run, { aborted: false, at: 1 });
  assert.equal(notWatching.kind, 'skip', '没开始盯：不该动手（不写状态、也不拦）');
  if (notWatching.kind === 'skip') assert.equal(notWatching.skip, 'not-watching');

  run.fixLoop = startFixWatch({ at: 2 });
  const pending = pendingFixItems(run);
  assert.deepEqual(pending.map((item) => item.id), ['f_a', 'f_b'], '已修复的不算待办');
  const decision = onTurnStopping(run, { aborted: false, at: 3 });
  assert.equal(decision.kind, 'steer');
  if (decision.kind !== 'steer') throw new Error('unreachable');
  assert.equal(decision.pending, 2);
  assert.match(decision.text, /清单里还有 2 条没归宿/);
  assert.match(decision.text, /tester_resolve/, '要告诉它写回用哪个工具');
  assert.match(decision.text, /wontfix/, '不修是合法出路（带理由）');
  assert.match(decision.text, /manual/, '需人工确认也是合法出路');
  assert.match(decision.text, /不是用户发的消息/, '要说明这是自动催办（否则模型去猜用户意图）');

  // 两条都写回结论（一条不修、一条需人工）→ 有归宿了，放行并关闭
  run.checklist!.results = { ...run.checklist!.results, f_a: { status: 'wontfix', at: 4, note: '不值得' }, f_b: { status: 'manual', at: 5, note: '要人拍板' } };
  const done = onTurnStopping(run, { aborted: false, at: 6 });
  assert.equal(done.kind, 'finish');
  assert.match(done.text, /可以收尾/);
});

test('解除：用户中断（abort）只解除不催；用户又发消息解除（但"开始修复"自己那条不算）', () => {
  const run = runWithChecklist();
  run.fixLoop = startFixWatch({ at: 2, ignoreMessageId: 'msg-fix' });

  const aborted = onTurnStopping(run, { aborted: true, at: 3 });
  assert.equal(aborted.kind, 'stop');
  assert.equal(aborted.kind, 'stop');
  if (aborted.kind === 'stop') assert.equal(aborted.reason, 'interrupted', '中断是结构化的原因，不靠解析一句话');

  // 「开始修复」自己投的那条（source.kind 是 user，但 id 是我们记下的那条）→ 不算用户又说话
  const own = onUserMessage(run, { id: 'msg-fix', role: 'user', source: { kind: 'user' } });
  assert.equal(own.kind, 'skip');
  if (own.kind === 'skip') assert.equal(own.skip, 'own-message', '"开始修复"自己那条：不该动手');
  // 我们自己的催办（自定义 kind）→ 也不算
  const nudge = onUserMessage(run, { id: 'msg-nudge', role: 'user', source: { kind: 'pro-tester-fix-loop' } });
  assert.equal(nudge.kind, 'skip');
  if (nudge.kind === 'skip') assert.equal(nudge.skip, 'not-user-message');
  // 用户真的又说话了 → 解除
  const user = onUserMessage(run, { id: 'msg-user', role: 'user', source: { kind: 'user' } });
  assert.equal(user.kind, 'stop');
  assert.equal(user.kind === 'stop' ? user.reason : '', 'user-message', '这是解除的主要路径，原因要机器可读');
});

test('没清空就一直推下一条（没有次数上限，也不看"进展"）：清单只会越来越短', () => {
  // 用户口径："清单给出之后一定会给出修复完成或者结论回写，2 选 1，都会更新条目状态，不存在写不回来"。
  // 所以这里不设"催满 N 次"或"连着几次没推进"之类的闸门：只要还有条目没结论，就接着推下一条。
  const run = runWithChecklist();
  run.fixLoop = { ...startFixWatch({ at: 1 }), nudges: 50 };
  const decision = onTurnStopping(run, { aborted: false, at: 2 });
  assert.equal(decision.kind, 'steer', '推了 50 次也照样接着推——次数不是判据');
  if (decision.kind === 'steer') {
    assert.equal(decision.pending, 2);
    assert.match(decision.text, /第一条问题/, '推的是清单里**下一条**（按主次排序的第一条）');
  }

  // 每写回一条，推进到下一条；全部有结论就收尾
  const half = runWithChecklist();
  half.fixLoop = startFixWatch({ at: 1 });
  half.checklist!.results = { ...half.checklist!.results, f_a: { status: 'wontfix', at: 3, note: '不修' } };
  const next = onTurnStopping(half, { aborted: false, at: 4 });
  assert.equal(next.kind, 'steer');
  if (next.kind === 'steer') assert.match(next.text, /第二条问题/, '第一条有结论了，就推第二条');
});

test('催办正文：**一次只推一条**（清单是一条一条走的，不是一次摊一堆）', () => {
  const next = { id: 'f_7', title: '第七条问题', where: 'src/7.ts:1' };
  const text = nudgeText(next, 12);
  assert.match(text, /清单里还有 12 条没归宿，\*\*先把这一条做完\*\*/);
  assert.match(text, /- 第七条问题（src\/7\.ts:1） · f_7/);
  assert.match(text, /写回之后接着做下一条/, '做完这条再往下，别把它丢下去干别的');
  assert.doesNotMatch(text, /f_0/, '只推这一条：不把整张清单摊进来');
});

test('宿主侧：只对**武装过的那一个会话**动手；别的会话、没武装的会话一律放行', async () => {
  const watchingStore = new RunStore(scratchPath(`fix-loop-armed-${Math.random().toString(36).slice(2)}.json`));
  const otherStore = new RunStore(scratchPath(`fix-loop-other-${Math.random().toString(36).slice(2)}.json`));
  const watching = runWithChecklist();
  watching.fixLoop = startFixWatch({ at: 1, ignoreMessageId: 'm1' });
  watchingStore.set(watching);
  const idle = runWithChecklist(); // 同样有待办，但**没武装**（用户自己正常聊天）
  otherStore.set(idle);

  const steered: { session: string; text: string }[] = [];
  const agents = new Map<string, { id: string; steer: (message: { content: { text: string }[] }) => void }>();
  const agentFor = (id: string) => {
    const known = agents.get(id);
    if (known) return known;
    const agent = { id, steer: (message: { content: { text: string }[] }) => void steered.push({ session: id, text: message.content[0]!.text }) };
    agents.set(id, agent);
    return agent;
  };

  const { ctx, handlers } = fakeCtx();
  const installed = installFixLoop(ctx, {
    storeFor: (sessionId) => (sessionId === 's-watching' ? watchingStore : otherStore),
    agents: () => ({ get: (id: string) => agentFor(id) }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });
  assert.equal(installed.registered, true);

  // ① 武装过的会话：结束这一轮时被拦下来催办
  await handlers.get('agent/turn-stopping')!({ agent: agentFor('s-watching'), signal: new AbortController().signal });
  assert.equal(steered.length, 1, '武装过的会话要被拦');
  assert.match(steered[0]!.text, /清单里还有 2 条没归宿/);
  assert.equal(watchingStore.current()!.fixLoop?.nudges, 1, '拦了几次要记在 run 上（面板看得见）');
  assert.ok(watchingStore.current()!.events.some((event) => event.message.includes('修复监督第 1 次拦截')));

  // ② 没武装的会话（同一台宿主、同一个处理器）：不动
  await handlers.get('agent/turn-stopping')!({ agent: agentFor('s-plain'), signal: new AbortController().signal });
  assert.equal(steered.length, 1, '没点过「开始修复」的会话不许被动到');

  // ③ 用户在武装过的会话里又发消息 → 解除，之后再结束这一轮就不拦了
  //
  // `admit` 模拟宿主内置的那一步决策（`{kind:'enter', messages}`）。pre-step 是 waterfall，
  // 监督必须先 `next()` 拿回决策、确认这一步**真被放行**了，才算"用户又说话了"——
  // 被拒（`kind:'reject'`）的消息根本没送达，不该解除监督。所以这里必须传 next。
  const admit = () => ({ kind: 'enter', messages: [] });
  await handlers.get('agent/pre-step')!({ agent: agentFor('s-watching'), messages: [{ id: 'm2', role: 'user', source: { kind: 'user' } }] }, admit);
  assert.equal(watchingStore.current()!.fixLoop?.state, 'stopped');
  assert.equal(watchingStore.current()!.fixLoop?.stopReason, 'user-message');
  await handlers.get('agent/turn-stopping')!({ agent: agentFor('s-watching'), signal: new AbortController().signal });
  assert.equal(steered.length, 1, '解除之后不许再拦');

  // ④ 「开始修复」自己那条消息不会把自己关掉（ignoreMessageId）
  const again = runWithChecklist();
  again.fixLoop = startFixWatch({ at: 1, ignoreMessageId: 'm-fix' });
  watchingStore.set(again);
  await handlers.get('agent/pre-step')!({ agent: agentFor('s-watching'), messages: [{ id: 'm-fix', role: 'user', source: { kind: 'user' } }] }, admit);
  assert.equal(watchingStore.current()!.fixLoop?.state, 'watching', '「开始修复」那条不算"用户又说话"');

  // ⑤ 用户中断：只解除，不催
  await handlers.get('agent/turn-stopping')!({ agent: agentFor('s-watching'), signal: { aborted: true } as AbortSignal });
  assert.equal(watchingStore.current()!.fixLoop?.state, 'stopped');
  assert.equal(watchingStore.current()!.fixLoop?.stopReason, 'interrupted');
  assert.equal(steered.length, 1, '中断的那一轮绝不再催');
});

test('宿主侧：开关关掉时什么都不做（设置页那个 fixLoop）', async () => {
  const store = new RunStore(scratchPath(`fix-loop-off-${Math.random().toString(36).slice(2)}.json`));
  const run = runWithChecklist();
  run.fixLoop = startFixWatch({ at: 1 });
  store.set(run);
  const steered: string[] = [];
  const { ctx, handlers } = fakeCtx();
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's', steer: () => void steered.push('x') }) }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => false,
  });
  await handlers.get('agent/turn-stopping')!({ agent: { id: 's' }, signal: new AbortController().signal });
  assert.deepEqual(steered, []);
});

test('面板那一行：进行中显示拦了几次/还剩几条；结束与关闭都带原因（否则分不清"没拦"是哪种）', async () => {
  const { fixLoopLabel } = await import('../src/pro-tester/domain/fix-loop.js');
  const run = runWithChecklist();
  assert.equal(fixLoopLabel(run), undefined, '从来没开过监督：不显示这一行');

  run.fixLoop = { ...startFixWatch({ at: 1 }), nudges: 3 };
  const label = fixLoopLabel(run) ?? '';
  assert.match(label, /修复进行中/);
  assert.match(label, /还剩 2 条没结论/);
  assert.match(label, /一条做完再做下一条/, '口径是"一条条做"，不是"我拦了几次"');


  run.fixLoop = { ...run.fixLoop, state: 'finished', stopReason: 'all-resolved', note: '所有条目都有归宿了：监督关闭' };
  // 界面显示的是**人话标签**（`all-resolved` → "修复完成"），代码只在逻辑里用。
  assert.match(fixLoopLabel(run) ?? '', /修复完成/, '界面显示人话标签，不显示代码');

  run.fixLoop = { ...run.fixLoop, state: 'stopped', stopReason: 'user-message', note: '用户又在同一个会话里发了消息：监督关闭（不再拦截）' };
  assert.match(fixLoopLabel(run) ?? '', /修复已停：会话收到新消息/, '文案是用户定的：会话收到新消息');
});

test('读盘正常化：只认 watching / finished / stopped，旧名字与坏形状一律当"没开监督"', async () => {
  const { normalizeFixLoop } = await import('../src/pro-tester/domain/fix-loop.js');
  assert.deepEqual(normalizeFixLoop({ state: 'watching', watchingSince: 9, nudges: 1, note: 'y', ignoreMessageId: 'm', stopReason: 'user-message' }), {
    state: 'watching',
    watchingSince: 9,
    nudges: 1,
    stopReason: 'user-message',
    note: 'y',
    ignoreMessageId: 'm',
  });
  assert.equal(normalizeFixLoop({ state: 'finished', watchingSince: 1, nudges: 0, note: 'x' })?.state, 'finished');
  assert.equal(normalizeFixLoop({ state: 'stopped', watchingSince: 1, nudges: 0, note: 'x' })?.state, 'stopped');
  // 改名前的旧值不兼容（用户口径：不用兼容）——直接当没开监督，面板不显示那一行，也不会拦人。
  assert.equal(normalizeFixLoop({ state: 'armed', watchingSince: 1, nudges: 0, note: 'x' }), undefined);
  assert.equal(normalizeFixLoop({ state: 'done' }), undefined);
  assert.equal(normalizeFixLoop({ state: 'off' }), undefined);
  assert.equal(normalizeFixLoop({ state: '乱七八糟' }), undefined);
  assert.equal(normalizeFixLoop({}), undefined, '缺 state 就是没有监督');
  assert.equal(normalizeFixLoop('watching'), undefined);
  assert.equal(normalizeFixLoop(null), undefined);
});
