// @purpose 持久化配置故障隔离单测：独立临时 home 下验证坏 config.json 开关回落 false、留存错误且 writeConfigFlag 拒绝覆写保护旧键（进程隔离）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/config-fault.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFlag, configPath, lastConfigReadError, readConfig, writeConfigFlag } from '../../../src/pro-tester/persistence/config.js';

test('config.json 损坏时 configFlag 回落默认值并留存 lastConfigReadError', () => {
  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'cfg-fault-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(configPath(), '{not-valid-json');
    assert.equal(configFlag('DSH_PRO_TESTER_TEST_MISSING_ENV', 'reuseChildren', false), false);
    assert.ok(lastConfigReadError()?.reason, '损坏 JSON 必须留下错误留痕');
    assert.deepEqual(readConfig(), {});
  } finally {
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
  }
});

test('config.json 损坏时 writeConfigFlag 拒绝盲目覆写，保护原有配置项不丢失', async () => {
  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'cfg-protect-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    const file = configPath();
    mkdirSync(home, { recursive: true });
    writeFileSync(file, '{"keepTemp": true, broken');
    await assert.rejects(() => writeConfigFlag('autoRunCases', true), /损坏.*拒绝覆写/);
    assert.match(readFileSync(file, 'utf8'), /keepTemp/, '原损坏文件内容必须原封不动保留待修复');
  } finally {
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
  }
});

test('config.json 正常时并发 writeConfigFlag 串行排队合并，不互相覆盖丢失键', async () => {
  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'cfg-serial-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    rmSync(configPath(), { force: true });
    await Promise.all([
      writeConfigFlag('autoRunCases', true),
      writeConfigFlag('reuseChildren', true),
      writeConfigFlag('capProbeEffort', true),
    ]);
    const final = readConfig();
    assert.equal(final.autoRunCases, true);
    assert.equal(final.reuseChildren, true);
    assert.equal(final.capProbeEffort, true);
  } finally {
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
  }
});
