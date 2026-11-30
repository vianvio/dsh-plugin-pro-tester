/**
 * vendored 纯函数的单测：`src/utils` 下保留的纯函数都在"真事故"现场守过门，这里逐条把分支钉住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { describeRpcFailure } from '../src/utils/rpc-error.js';
import { describeHostBuild } from '../src/utils/host-build.js';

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
