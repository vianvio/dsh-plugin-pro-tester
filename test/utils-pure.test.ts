/**
 * vendored 纯函数与探测逻辑的单测：`src/utils` 下这四个函数都在"真事故"现场守过门，但仓库里
 * 一条测试都没有——把它们改成恒等/常量，全量测试仍然全绿（真发现 f_38bad9ff / f_b49b41d6 /
 * f_51948b1a / f_b4716c5c）。这里逐条把分支钉住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { yieldRightPanelWith } from '../src/utils/right-panel.js';
import { dockRowFor } from '../src/utils/dock/dock-layout.js';
import { describeRpcFailure } from '../src/utils/rpc-error.js';
import { describeHostBuild } from '../src/utils/host-build.js';

test('yieldRightPanelWith：0.1.5 关活动标签页 → 否则 closeRightbar → 否则 closeDetails', () => {
  const calls: string[] = [];
  // 0.1.5：sidebarRight 有活动标签页且有 close → 只调它。
  yieldRightPanelWith({
    sidebarRight: { active: () => ({ id: 'tab-1' }), close: (id) => calls.push(`close:${String(id)}`) },
    layout: { closeRightbar: () => calls.push('closeRightbar'), closeDetails: () => calls.push('closeDetails') },
  });
  assert.deepEqual(calls, ['close:tab-1'], '能关活动标签页时不能退到 layout');

  // 0.1.5 的栏是空的（没有活动标签页）：退到 layout.closeRightbar。
  calls.length = 0;
  yieldRightPanelWith({
    sidebarRight: { active: () => undefined, close: () => calls.push('close') },
    layout: { closeRightbar: () => calls.push('closeRightbar'), closeDetails: () => calls.push('closeDetails') },
  });
  assert.deepEqual(calls, ['closeRightbar'], '没有活动标签页时调上报面的 closeRightbar');

  // 0.1.2：layout 没有 closeRightbar，只有 closeDetails（删掉这条路就是"点开面板即炸"）。
  calls.length = 0;
  yieldRightPanelWith({ layout: { closeDetails: () => calls.push('closeDetails') } });
  assert.deepEqual(calls, ['closeDetails']);

  // 什么都没有（老版本/服务缺失）：不抛异常——这是打开面板的第一步，炸在这里整个面板都出不来。
  assert.doesNotThrow(() => yieldRightPanelWith({}));
  assert.doesNotThrow(() => yieldRightPanelWith({ sidebarRight: { active: () => ({}) } }));
});

test('dockRowFor：取最高的那一行；并列取靠前（32px 表头缝那次真事故）', () => {
  assert.equal(dockRowFor('32px 917px'), 2, '32px 表头 + 内容行：面板必须落在第 2 行');
  assert.equal(dockRowFor('32px 1fr'), 2, '1fr 视为无限高（内容行一定是它）');
  assert.equal(dockRowFor('917px'), 1, '只有一行就落在第 1 行');
  assert.equal(dockRowFor('minmax(0,1fr) 32px'), 1, '并列取靠前');
  assert.equal(dockRowFor('32px auto 917px'), 2, 'auto 视为无限高，取最先出现的无限高轨道');
  assert.equal(dockRowFor(''), 1);
});

test('describeRpcFailure：宿主半没上线时给出人话；其它错误原样返回', () => {
  const hint = { label: '测试专家', channel: '/pro-tester', endpoint: 'pro-tester/state', marker: '[pro-tester-host ' };
  for (const text of ['transport failure for /pro-tester/state: HTTP 405', 'HTTP 404', 'HTTP 403']) {
    const translated = describeRpcFailure(new Error(text), hint);
    assert.match(translated.message, /宿主半没有上线/, `${text} 必须被翻译`);
    assert.match(translated.message, /\/pro-tester\/pro-tester\/state/, '通道与端点要写出来');
    assert.match(translated.message, /\[pro-tester-host /, '日志 marker 要写出来（去哪找原因）');
    assert.match(translated.message, new RegExp(text.replace(/[/.]/g, '\\$&')), '原始错误要保留，别把人话当唯一线索');
  }
  assert.match(describeRpcFailure(new Error('HTTP 405'), hint).message, /HTTP 405/, '状态码要带出来');

  const plain = new Error('boom');
  assert.equal(describeRpcFailure(plain, hint), plain, '不匹配的错误原样返回（同一引用）');
  const asString = describeRpcFailure('boom', hint);
  assert.ok(asString instanceof Error);
  assert.equal(asString.message, 'boom', '非 Error 也统一成 Error，不改文案');
});

test('describeHostBuild：磁盘比加载时新 1 秒以上才算 stale', () => {
  const base = { marker: 'pro-tester-host 2026-10-04T00:00:00Z', bundlePath: '/lib/index.js', loadedAt: 1_700_000_000_000, loadedMtime: 1_000_000 };
  const read = (value: number | null) => () => value;

  const fresh = describeHostBuild(base, read(1_000_000));
  assert.equal(fresh.stale, false, '相等 → 不是旧代码');
  assert.equal(fresh.diskMtime, 1_000_000);
  assert.equal(describeHostBuild(base, read(1_000_500)).stale, false, '1 秒宽容：刚落盘的构建不报旧');
  assert.equal(describeHostBuild(base, read(1_001_001)).stale, true, '超过 1 秒 → 面板要提示重启');
  assert.equal(describeHostBuild(base, read(null)).stale, false, '读不到磁盘 mtime 不是错误，也不报假警');
  assert.equal(describeHostBuild({ ...base, loadedMtime: null }, read(9_999_999)).stale, false, '不知道加载时间就不猜');
  assert.ok(describeHostBuild(base, read(1_000_000)).uptimeMs >= 0);
});
