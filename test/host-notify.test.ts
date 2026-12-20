/**
 * 「开始修复」的投递：**必须能唤醒主对话**。
 *
 * 那次真事故：用户点「开始修复」，我们用 `agent.inject(message)` 投了——它只把消息挂进收件箱的
 * `next-step` 格子、**不唤醒**。会话闲着，于是消息静静躺着，直到用户自己发了一条消息（20 秒后）
 * 才被顺手带出来，并作为那一轮的一部分被消费掉。日志里看得清清楚楚：
 *
 * ```
 * 23:08:35  agent/inbox/spliced { target: 'next-step', inserted: [清单…] }   ← 点了按钮
 * 23:08:56  user/message（同一条清单）                                        ← 用户自己说话才被带出来
 * ```
 *
 * DSH 的投递口语义（见 dsh-agent 的 Agent 接口）：
 * `followup` = 排一个独立的后续回合并唤醒；`send(target, wakeup)` 显式；`inject` 不唤醒。
 * 所以这里钉住：优先 followup、真实调用的是会唤醒的那个、`inject` 只在别无选择时兜底且如实回报。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyMainSession } from '../src/pro-tester/host/notify.js';
import { liveAgentFor } from '../src/pro-tester/host/agents.js';

/** 一个假 ctx：`agents` 服务按 `ctx.get` 读（与生产同一条路）。 */
function ctxWith(agent: unknown, roots?: unknown[]) {
  return {
    get: (name: string) => (name === 'agents' ? { get: () => agent, roots: () => roots ?? [agent] } : undefined),
  } as never;
}

test('开始修复：用会唤醒主对话的投递口（followup），不是只挂不唤醒的 inject', () => {
  const calls: string[] = [];
  const sent: { source?: { kind?: string }; text: string }[] = [];
  const agent = {
    followup: (message: { content: { text: string }[]; source?: { kind?: string } }) => {
      calls.push(`followup:${message.content[0]?.text.slice(0, 4)}`);
      sent.push({ ...(message.source ? { source: message.source } : {}), text: message.content[0]?.text ?? '' });
    },
    inject: () => calls.push('inject'),
  };

  const result = notifyMainSession(ctxWith(agent), 'session-1', '【测试专家】33 条待检查项');
  assert.equal(result.ok, true);
  assert.equal(result.woke, true);
  assert.equal(typeof (result as { messageId?: string }).messageId, 'string', '消息 id 要带回去（修复监督靠它区分「开始修复」与用户又说话）');
  assert.equal(calls.length, 1, '只投一次');
  assert.match(calls[0] ?? '', /^followup:/, '用 followup（它会唤醒驱动、开一个自己的回合）');
  assert.ok(!calls.includes('inject'), 'inject 只挂不唤醒——那正是"点了没反应"');
  // **是一条用户消息**：`kind: 'plugin'` 会被渲染成折叠的「上下文注入」，用户看到的就不是
  // "让我开始干活"的输入（真反馈：点完只有上下文注入）。
  assert.equal(sent[0]?.source?.kind, 'user', '投出去的是用户消息，不是插件上下文注入');
});

test('宿主只有 send 时：用 send(next-turn, wakeup=true)，唤醒这件事不能丢', () => {
  const calls: string[] = [];
  const agent = { send: (message: unknown, target: string, wakeup: boolean) => calls.push(`send:${target}:${wakeup}`) };
  const sent = notifyMainSession(ctxWith(agent), undefined, '清单');
  assert.equal(sent.ok, true);
  assert.equal(sent.woke, true);
  assert.equal(typeof (sent as { messageId?: string }).messageId, 'string', '消息 id 要带回去（修复监督靠它区分「开始修复」与用户又说话）');
  assert.deepEqual(calls, ['send:next-turn:true']);
});

test('只剩 inject 时：话带到了，但如实说它不会自己醒', () => {
  const calls: string[] = [];
  const agent = { inject: () => calls.push('inject') };
  const injected = notifyMainSession(ctxWith(agent), undefined, '清单');
  assert.equal(injected.ok, true);
  assert.equal(injected.woke, false, 'inject 不唤醒：如实说它不会自己醒');
  assert.deepEqual(calls, ['inject']);
});

test('投不出去就如实说原因（没有 agents 服务 / 会话不在内存里 / 投递口全没有）', () => {
  const reason = (result: { ok: boolean; reason?: string }) => (result.ok ? '' : (result.reason ?? ''));
  assert.match(reason(notifyMainSession({ get: () => undefined } as never, 's', 'x')), /agents/);
  assert.match(reason(notifyMainSession(ctxWith(undefined, []), 's', 'x')), /不在内存里/);
  const noPorts = notifyMainSession(ctxWith({}), 's', 'x');
  assert.equal(noPorts.ok, false);
  assert.match(reason(noPorts), /投递口/);
});

test('投递口抛异常：如实回报，不让面板以为投成功了', () => {
  const agent = {
    followup: () => {
      throw new Error('session "s" was disposed during prompt admission');
    },
  };
  const result = notifyMainSession(ctxWith(agent), 's', 'x');
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /disposed during prompt admission/);
});

test('会话 → 活代理的找法：明确给了主会话 id 时，派探针与投消息都不许猜', () => {
  const session = { id: 'session-1' };
  const other = { id: 'session-2' };
  const ctx = {
    get: (name: string) =>
      name === 'agents' ? { get: (id: unknown) => (String(id) === 'session-1' ? session : undefined), roots: () => [other] } : undefined,
  } as never;

  // 派探针那条路：**不猜根 agent**——猜错就是把探针派到别的会话的工作区去跑。
  assert.equal(liveAgentFor(ctx, 'session-1'), session);
  assert.equal(liveAgentFor(ctx, 'session-1', { guessSoleRoot: true }), session);
  assert.equal(liveAgentFor(ctx, 'session-404'), undefined, '派探针：找不到就不找');

  assert.equal(liveAgentFor(ctx, 'session-404', { guessSoleRoot: true }), undefined, '绑定的主会话不可用时不能改投其它会话');
  assert.equal(notifyMainSession(ctx, 'session-404', '诊断消息').ok, false);
  // 兼容未提供 id 的旧调用，只有唯一根 agent 时才能退一步。
  assert.equal(liveAgentFor(ctx, undefined, { guessSoleRoot: true }), other);

  // 多个根 agent 时两边都不猜。
  const many = { get: (name: string) => (name === 'agents' ? { get: () => undefined, roots: () => [session, other] } : undefined) } as never;
  assert.equal(liveAgentFor(many, undefined, { guessSoleRoot: true }), undefined);

  // 没有 agents 服务：两边都是 undefined，让调用方去如实报"主对话不在内存里"。
  assert.equal(liveAgentFor({ get: () => undefined } as never, 'session-1'), undefined);
});

test('DSH 0.3.0（无 roots，仅有 list）：按 session header 筛顶层根代理，不误把子代理当主会话，且尊重 workingDirectory', async () => {
  const { panelAgentSeams, sessionCwdOf } = await import('../src/pro-tester/host/agents.js');
  const root = { id: 'root-1', session: { header: { cwd: '/repo/orig' } } };
  const rewind = { id: 'rewind-1', session: { header: { cwd: '/repo/orig', origin: 'rewind', parentSession: 'archived-0' } } };
  const childByOrigin = { id: 'child-1', session: { header: { cwd: '/repo/orig', origin: 'subagent', parentSession: 'root-1' } } };
  const childByDepth = { id: 'child-2', session: { header: { cwd: '/repo/orig', delegationDepth: 1 } } };

  const onlyOneRoot = {
    get: (name: string) =>
      name === 'agents' ? { get: (id: unknown) => (String(id) === 'root-1' ? root : undefined), list: () => [root, childByOrigin] } : undefined,
  } as never;
  assert.equal(liveAgentFor(onlyOneRoot, undefined, { guessSoleRoot: true }), root, '过滤掉 subagent 后仅剩唯一顶层会话时可命中');

  const withRewind = {
    get: (name: string) =>
      name === 'agents' ? { get: () => undefined, list: () => [root, rewind, childByOrigin] } : undefined,
  } as never;
  assert.equal(liveAgentFor(withRewind, undefined, { guessSoleRoot: true }), undefined, 'rewind 属于普通顶层会话，两个顶层并存时不猜');

  let inspected = 0;
  const later = { get session() { inspected++; return root.session; } };
  const agents = { get: () => undefined, list: () => [root, childByDepth, later] };
  const runtimeCtx = (rootOf?: (a: unknown) => unknown) => ({
    get: (name: string) => name === 'agents' ? agents : name === 'subagents' && rootOf ? { rootOf } : undefined,
  } as never);
  for (const ctx of [runtimeCtx(), runtimeCtx((a) => a), runtimeCtx(() => { throw new Error('unknown owner'); })]) {
    assert.equal(liveAgentFor(ctx, undefined, { guessSoleRoot: true }), undefined);
  }
  assert.equal(inspected, 0, '遇到第二个根即停止，不触碰后续会话头');
  assert.equal(liveAgentFor(runtimeCtx(() => root), undefined, { guessSoleRoot: true }), root);

  const withWorktree = {
    get: (name: string) => {
      if (name === 'agents') return { get: (id: unknown) => (String(id) === 'root-1' ? root : undefined), list: () => [root] };
      if (name === 'workingDirectory') return { get: (session: unknown) => (session === root.session ? '/repo/.worktrees/feat' : '/default') };
      return undefined;
    },
  } as never;
  assert.equal(panelAgentSeams(withWorktree).sessionCwd('root-1'), '/repo/.worktrees/feat', '存在 workingDirectory 服务时跟随 worktree 目录');
  const blank = { session: { header: {} } };
  assert.equal(sessionCwdOf(blank, { get: () => '/default' }), undefined, '无 header.cwd 的会话不误用 deployment defaultDirectory');
  const service = { get: () => '/default', defaultDirectory: '/default' };
  assert.equal(sessionCwdOf(blank, service), undefined);
  assert.equal(sessionCwdOf(blank, { ...service, get: () => '/worktree' }), '/worktree');
  const projections = { getProjections: () => ({ values: { workingDirectory: '/default' } }) };
  assert.equal(sessionCwdOf(blank, service, { projections }), '/default', '明确迁移至部署默认路径也应采用');
});

test('agents 服务的形状对着**真包**校一遍：get / list 都在（0.3.0 已移除 roots，由 list 兜底）', async () => {
  // 「开始修复」与「派探针」都靠这个形状：`liveAgentFor` 调 `get(id)`，0.2.x 退一步用 `roots()`、0.3.0 用 `list()`。
  // 替身比真实现宽容正是最危险的地方（`test/helpers/subagents.ts` 的注释自己就写着这句），
  // 所以这里 import 的是**真的** @deepseek-ai/dsh-agent。
  const { AgentRegistry } = await import('@deepseek-ai/dsh-agent');
  const proto = AgentRegistry.prototype as unknown as Record<string, unknown>;
  for (const method of ['get', 'list']) {
    assert.equal(typeof proto[method], 'function', `真包的 agents 服务必须有 ${method}()——我们读它`);
  }
});
