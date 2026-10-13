/**
 * 「停止」：探测与校验共用的急停——**取消共享信号 + 显式关闭所有子代理 + 在跑的任务落成 aborted**。
 *
 * 这条测试盯的是三件最容易做错的事：
 *
 * 1. 信号要**共享**（从前面板那条路每次派探针都造一个永不中止的 signal，"停"没有着力点）；
 * 2. 子代理要**真的被 dispose**（只取消信号不够——用户说的是"把所有 subagent 都关闭"）；
 * 3. 停完要能**再派**（aborted 的 signal 永久有效，不换一份这个会话就废了）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { signalFor, trackChild, liveChildren, stopSession } from '../src/pro-tester/host/run-control.js';

test('停止：共享信号被取消、所有登记的子代理被 dispose、停完还能再派', async () => {
  const session = 'session-stop-1';
  const disposed: string[] = [];
  const child = (name: string) => ({ dispose: async () => void disposed.push(name) });

  const signal = signalFor(session);
  assert.equal(signal.aborted, false, '一开始没被取消');
  const untrackA = trackChild(session, child('a'));
  trackChild(session, child('b'));
  assert.equal(liveChildren(session), 2);

  const report = await stopSession(session);
  assert.equal(report.children, 2, '报告里要说清关了几个');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(disposed.sort(), ['a', 'b'], '每一个都要真的 dispose');
  assert.equal(signal.aborted, true, '共享信号被取消（驱动据此中断在跑的子代理）');
  assert.equal(liveChildren(session), 0, '停完名册清空');

  // 停完换一份新信号：这个会话还能继续派探针。
  const after = signalFor(session);
  assert.notEqual(after, signal);
  assert.equal(after.aborted, false, '换了一份没被取消的信号，停一次不会把这个会话废掉');

  // 注销过的（任务正常收尾）不再被关。
  const untrackC = trackChild(session, child('c'));
  untrackC();
  assert.equal(liveChildren(session), 0);
  untrackA();
});

test('停止：dispose 抛错要如实收集，不许吞（也不许因此漏关其它子代理）', async () => {
  const session = 'session-stop-2';
  const closed: string[] = [];
  trackChild(session, {
    dispose: async () => {
      throw new Error('这个关不掉：permission denied');
    },
  });
  trackChild(session, {
    dispose: async () => void closed.push('ok'),
  });
  const report = await stopSession(session);
  assert.equal(report.children, 2);
  assert.deepEqual(closed, ['ok'], '一个关不掉不影响另一个');
  assert.equal(report.errors.length, 1);
  assert.match(report.errors[0]!, /permission denied/, '失败原因原样带出来');
  // 出错也要换新信号（否则这个会话再也派不出探针）。
  assert.equal(signalFor(session).aborted, false);
});
