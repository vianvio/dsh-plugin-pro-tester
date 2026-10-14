/**
 * 开关文件：`~/.agent-mesh/pro-tester/config.json`（环境变量是覆盖）。
 *
 * 这条测试盯的是"配置读不出来时**不许意外打开**"——一个依赖平台行为的新路径，绝对不能因为
 * 文件写坏了、或者路径上恰好有个同名目录就被打开。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFlag, configPath } from '../src/pro-tester/persistence/config.js';

/** 每个用例一个临时 home（`MESH_PRO_TESTER_HOME` 决定读哪个文件）。 */
function withHome(json?: string | null): { home: string; restore: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'cfg-'));
  const previous = process.env.MESH_PRO_TESTER_HOME;
  process.env.MESH_PRO_TESTER_HOME = home;
  if (json !== undefined && json !== null) writeFileSync(join(home, 'config.json'), json);
  return { home, restore: () => (previous === undefined ? delete process.env.MESH_PRO_TESTER_HOME : (process.env.MESH_PRO_TESTER_HOME = previous)) };
}

test('开关文件：true 才算开；缺文件 / 非布尔 / 坏 JSON 一律当关（不许意外打开）', () => {
  const env = 'DSH_PRO_TESTER_REUSE_CHILDREN';
  const previous = process.env[env];
  delete process.env[env];
  try {
    let ctx = withHome('{"reuseChildren": true}');
    assert.equal(configPath(), join(ctx.home, 'config.json'), '读的就是这个路径');
    assert.equal(configFlag(env, 'reuseChildren'), true);
    ctx.restore();

    ctx = withHome('{"reuseChildren": false}');
    assert.equal(configFlag(env, 'reuseChildren'), false, '显式 false 就是关');
    ctx.restore();

    ctx = withHome('{"reuseChildren": "yes"}');
    assert.equal(configFlag(env, 'reuseChildren'), false, '不是布尔 → 关（字符串 "yes" 不算开）');
    ctx.restore();

    ctx = withHome('{ 这不是 JSON');
    assert.equal(configFlag(env, 'reuseChildren'), false, '坏 JSON → 关');
    ctx.restore();

    ctx = withHome('["reuseChildren"]');
    assert.equal(configFlag(env, 'reuseChildren'), false, '数组 → 关');
    ctx.restore();

    ctx = withHome('{"other": true}');
    assert.equal(configFlag(env, 'reuseChildren'), false, '没有这个键 → 关');
    ctx.restore();

    ctx = withHome(undefined); // 没有 config.json
    assert.equal(configFlag(env, 'reuseChildren'), false, '没有文件 → 关');
    ctx.restore();
  } finally {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  }
});

test('环境变量优先：=1 能在文件没开时打开；=0 能在文件开着时关掉（排查"是不是复用在捣乱"）', () => {
  const env = 'DSH_PRO_TESTER_REUSE_CHILDREN';
  const previous = process.env[env];
  try {
    const off = withHome('{"reuseChildren": false}');
    process.env[env] = '1';
    assert.equal(configFlag(env, 'reuseChildren'), true, '环境变量 =1 覆盖文件');
    off.restore();

    const on = withHome('{"reuseChildren": true}');
    process.env[env] = '0';
    assert.equal(configFlag(env, 'reuseChildren'), false, '环境变量 =0 能临时否掉文件里的开');
    delete process.env[env];
    assert.equal(configFlag(env, 'reuseChildren'), true, '去掉环境变量又回到文件的设置');
    process.env[env] = 'maybe';
    assert.equal(configFlag(env, 'reuseChildren'), true, '不认识的值忽略（不当作关）');
    on.restore();
  } finally {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  }
});
