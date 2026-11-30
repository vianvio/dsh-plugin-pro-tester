// @purpose 端到端场景 sc_fix：点击「开始修复」落盘报告、投递工单唤醒主会话、触发 fix-loop 催办监督并同步状态栏摘要
// @scenario sc_fix
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/fix-dispatch-watch.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { installFixLoop } from '../../../src/pro-tester/host/fix-loop.js';
import { RunStores } from '../../../src/pro-tester/persistence/stores.js';
import { createRun, recordFinding } from '../../../src/pro-tester/persistence/mutations.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { segmentOf, type WatchSummary } from '../../../src/pro-tester/panel/watch-segment.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchMenu } from '../../../src/pro-tester/panel/watch-menu.js';

test('sc_fix：开始修复落盘报告 → 唤醒主对话 → fix-loop 催办未决项 → 写回归宿自动收尾', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-fix-'));
  const stores = new RunStores();
  const store = stores.for('sess-fix');
  const run = createRun('修复监督闭环', { paths: ['src'], repo });
  const f1 = recordFinding(run, { title: '空指针异常', kind: 'bug', severity: 'blocker', area: 'api', where: 'src/api.ts:12', cause: '未判空', source: 't1', evidence: { command: 'pwd', output: repo } }).finding;
  const f2 = recordFinding(run, { title: '日志漏脱敏', kind: 'risk', severity: 'major', area: 'log', where: 'src/log.ts:8', cause: '明文输出', source: 't2', evidence: { command: 'pwd', output: repo } }).finding;
  store.set(run);
  await store.persist();

  const deliveredMsgs: string[] = [];
  const deps = {
    storeFor: (sid?: string) => stores.for(sid),
    subagents: undefined,
    reportFile: reportFileIo,
    cwd: repo,
    log: () => undefined,
    logWarn: () => undefined,
    notifyMainSession: (_sid: string | undefined, text: string) => {
      deliveredMsgs.push(text);
      return { ok: true, woke: true, via: 'followup' };
    },
  };

  // 1) 点「开始修复」：先落盘报告，再投递工单并武装 fixLoop
  const fixed = await handlePanelEndpoint('pro-tester/fix', { sessionId: 'sess-fix' }, deps as never);
  assert.equal(fixed.ok, true, fixed.error?.message ?? '');
  assert.equal(deliveredMsgs.length, 1);
  assert.match(deliveredMsgs[0]!, /tester_resolve/);
  assert.ok(store.current()!.reportPath && existsSync(store.current()!.reportPath!));

  // 2) 状态栏摘要与菜单联动
  const watchReply = await handlePanelEndpoint('pro-tester/watch', { sessionId: 'sess-fix' }, deps as never);
  assert.equal(watchReply.ok, true);
  const summary = watchReply.value as WatchSummary;
  assert.equal(summary.state, 'watching');
  assert.equal(summary.pending, 2);
  assert.equal(segmentOf(summary, '', true)?.label, '修复中');
  const menuHtml = renderToStaticMarkup(createElement(FixWatchMenu, { call: async () => summary, initial: summary }));
  assert.match(menuHtml, /还没结论的 2 条/);
  assert.match(menuHtml, new RegExp(f1.id));

  // 3) 真实 Cordis 上挂入 fix-loop：本轮草草结束时 steer 催办；写回全部归宿后自动置 finished
  const ctx = new Context();
  const nudged: string[] = [];
  const fakeAgent = { id: 'sess-fix', steer: (text: string) => { nudged.push(text); } };
  const reg = installFixLoop(ctx, {
    storeFor: (sid) => stores.for(sid),
    agents: () => ({ get: (id: string) => (id === 'sess-fix' ? fakeAgent : undefined) }),
    enabled: () => true,
    log: () => undefined,
    logWarn: () => undefined,
  });
  assert.equal(reg.registered, true);
  await (ctx as any).serial('agent/turn-stopping', { agent: fakeAgent, signal: new AbortController().signal });
  assert.equal(nudged.length, 1, '尚有 2 条未归宿，必须 steer 催办');
  assert.equal(store.current()!.fixLoop?.nudges, 1);

  // 写回两条归宿后再次 turn-stopping：置 finished
  await store.mutate((r) => {
    r.checklist = { results: { [f1.id]: { status: 'fixed', at: Date.now() }, [f2.id]: { status: 'wontfix', at: Date.now(), note: '已确认' } } };
  });
  await (ctx as any).serial('agent/turn-stopping', { agent: fakeAgent, signal: new AbortController().signal });
  assert.equal(store.current()!.fixLoop?.state, 'finished');
});

test('sc_fix：主会话不可投递时如实报错且不武装监督', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-fix-fail-'));
  const stores = new RunStores();
  const store = stores.for('sess-fix-fail');
  const run = createRun('投递失败', { paths: ['src'], repo });
  recordFinding(run, { title: '问题', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1', source: 't1', evidence: { command: 'pwd', output: repo } });
  store.set(run);
  await store.persist();
  const deps = {
    storeFor: (sid?: string) => stores.for(sid),
    reportFile: reportFileIo,
    cwd: repo,
    log: () => undefined,
    notifyMainSession: () => ({ ok: false, woke: false, reason: '主会话不在线' }),
  };
  const reply = await handlePanelEndpoint('pro-tester/fix', { sessionId: 'sess-fix-fail' }, deps as never);
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /主会话不在线|投/);
  assert.equal(store.current()!.fixLoop, undefined);
});

test('sc_fix：清单全已移除时拒绝空工单投递', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-fix-empty-'));
  const stores = new RunStores();
  const store = stores.for('sess-fix-empty');
  store.set(createRun('空清单', { paths: ['src'], repo }));
  await store.persist();
  const deps = { storeFor: (sid?: string) => stores.for(sid), reportFile: reportFileIo, cwd: repo, log: () => undefined };
  const reply = await handlePanelEndpoint('pro-tester/fix', { sessionId: 'sess-fix-empty' }, deps as never);
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /没有要处理|没有要修|空的/);
});
