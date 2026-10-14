/**
 * 插件设置：**读**（值 + 来源 + 路径）、**存**（只认真布尔、合并不覆盖别的键）、**表单**（点一下就存）。
 *
 * 这条测试盯的是用户会真的踩到的三件事：
 *
 * 1. 在设置里关了却还开着——因为**环境变量优先**，所以"来源"必须如实回；
 * 2. 存一个开关把别的键覆盖掉（配置文件被写残，下一个开关读不出来）；
 * 3. 端点收了非法值（字符串 "true"）却当成功——配置从此坏掉，而没人知道为什么。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsHandlers } from '../src/pro-tester/panel-rpc/settings-handlers.js';
import { configPath } from '../src/pro-tester/persistence/config.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { fakeParent } from './helpers/subagents.js';
import { testWebRecipe } from './helpers/web-recipe.js';

/** 每个用例一个临时 home（`MESH_PRO_TESTER_HOME` 决定读写哪个文件）。 */
function home(json?: string): { dir: string; restore: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'settings-'));
  const previous = process.env.MESH_PRO_TESTER_HOME;
  process.env.MESH_PRO_TESTER_HOME = dir;
  if (json !== undefined) writeFileSync(join(dir, 'config.json'), json);
  return {
    dir,
    restore: () => (previous === undefined ? delete process.env.MESH_PRO_TESTER_HOME : (process.env.MESH_PRO_TESTER_HOME = previous)),
  };
}

const call = async (endpoint: 'pro-tester/settings' | 'pro-tester/settings-save', body: Record<string, unknown> = {}): Promise<any> =>
  settingsHandlers[endpoint]!(body as never, {
    storeFor: () => new RunStore(scratchPath(`settings-${Math.random().toString(36).slice(2)}.json`)),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
    hostBuild: () => ({ marker: 'build-abc', loadedAt: 1, bundlePath: '/x/lib/index.js', loadedMtime: 1, diskMtime: 1, stale: false }),
  } as never);

test('读设置：值、来源、路径都要如实（环境变量优先这件事必须在界面上看得出来）', async () => {
  const env = 'DSH_PRO_TESTER_REUSE_CHILDREN';
  const previous = process.env[env];
  delete process.env[env];
  const ctx = home('{"reuseChildren": true}');
  try {
    const snapshot = await call('pro-tester/settings');
    const reuse = snapshot.flags.find((flag: { key: string }) => flag.key === 'reuseChildren');
    assert.equal(reuse.value, true);
    assert.equal(reuse.source, 'file', '文件里设的：来源要说"开关文件"');
    const keep = snapshot.flags.find((flag: { key: string }) => flag.key === 'keepTemp');
    assert.equal(keep.value, false);
    assert.equal(keep.source, 'default', '没设过：来源是"默认"');
    assert.equal(snapshot.paths.configFile, configPath(), '面板要能显示"去改哪个文件"');
    assert.equal(snapshot.paths.home, ctx.dir);
    assert.match(snapshot.panelHint.where, /对话区/, '设置页要指明干活的界面在哪');
    assert.equal(snapshot.panelHint.hostBuild?.marker, 'build-abc');

    process.env[env] = '1';
    const envSnapshot = await call('pro-tester/settings');
    assert.equal(envSnapshot.flags.find((flag: { key: string }) => flag.key === 'reuseChildren').source, 'env', '环境变量压着时要标出来（否则"关了还开着"没法排查）');
  } finally {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
    ctx.restore();
  }
});

test('存设置：合并写入（不许覆盖别的键），只认真布尔，未知开关如实拒', async () => {
  const env = 'DSH_PRO_TESTER_REUSE_CHILDREN';
  const previous = process.env[env];
  delete process.env[env];
  const ctx = home('{"keepTemp": true, "futureKey": "别动我"}');
  try {
    const after = await call('pro-tester/settings-save', { key: 'reuseChildren', value: true });
    assert.equal(after.flags.find((flag: { key: string }) => flag.key === 'reuseChildren').value, true);
    const written = JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>;
    assert.equal(written.reuseChildren, true);
    assert.equal(written.keepTemp, true, '别的开关不许被覆盖');
    assert.equal(written.futureKey, '别动我', '不认识的键也不许被抹掉（可能是更新版本的插件写的）');

    // 关回去
    const off = await call('pro-tester/settings-save', { key: 'reuseChildren', value: false });
    assert.equal(off.flags.find((flag: { key: string }) => flag.key === 'reuseChildren').value, false);
    assert.equal((JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>).reuseChildren, false);

    await assert.rejects(() => call('pro-tester/settings-save', { key: 'reuseChildren', value: 'true' }), /只认真布尔/);
    await assert.rejects(() => call('pro-tester/settings-save', { key: 'reuseChildren' }), /只认真布尔/);
    await assert.rejects(() => call('pro-tester/settings-save', { key: '不存在的开关', value: true }), /没有这个开关/);
    await assert.rejects(() => call('pro-tester/settings-save', { key: '', value: true }), /没有这个开关/);
    // 拒了之后文件没被动过
    assert.equal((JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>).futureKey, '别动我');
  } finally {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
    ctx.restore();
  }
});
