// @purpose 宿主诊断日志持久化落盘单测：验证 createHostLogSink 与 DiagLog 脱敏后写入 JSONL、大文件轮转及进程重启可读回（进程隔离）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/diag-sink.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostLogSink } from '../../../src/pro-tester/persistence/log-sink.js';
import { DiagLog } from '../../../src/utils/diag.js';
import { attachHostDiagnostics, diag } from '../../../src/pro-tester/host/diagnostics.js';
import { installRpcChannel } from '../../../src/utils/rpc-channel.js';

test('createHostLogSink 将脱敏后的诊断日志持久化为按日 JSONL 文件', () => {
  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'diag-sink-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  const sink = createHostLogSink({ buildMarker: 'test-build', version: '0.3.0' });
  const log = new DiagLog('test-host');
  const detach = log.addSink(sink);
  try {
    log.warn('rpc', 'Authorization: Bearer sk-1234567890abcdef token leaked', { url: 'https://user:supersecret@example.com/api' });
    const logsDir = join(home, 'logs');
    assert.equal(existsSync(logsDir), true);
    const files = readdirSync(logsDir).filter((f) => f.endsWith('.jsonl'));
    assert.equal(files.length, 1);
    const body = readFileSync(join(logsDir, files[0]!), 'utf8');
    assert.ok(!body.includes('sk-1234567890abcdef'), 'Bearer/sk- 密钥必须脱敏');
    assert.ok(!body.includes('supersecret'), 'URL userinfo 密码必须脱敏');
    const parsed = JSON.parse(body.trim()) as { level: string; scope: string };
    assert.equal(parsed.level, 'warn');
    assert.equal(parsed.scope, 'rpc');
  } finally {
    detach();
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
  }
});

test('createHostLogSink 超过 maxBytes 时自动轮转保留 .1 备份文件', () => {
  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'diag-rotate-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  try {
    const sink = createHostLogSink({ buildMarker: 'test-rot', version: '0.3.0', maxBytes: 256 });
    for (let i = 0; i < 6; i++) {
      sink({ at: Date.now(), level: 'info', scope: 'rot', message: `entry-${i}-${'x'.repeat(80)}` });
    }
    const files = readdirSync(join(home, 'logs')).sort();
    assert.ok(files.some((f) => f.endsWith('.jsonl.1')), `超过阈值应轮转出 .jsonl.1，实际：${files.join(', ')}`);
  } finally {
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
  }
});

test('DiagLog 在入缓冲前即抹除敏感凭据（含单引号键与前缀密钥）', () => {
  const log = new DiagLog('test-redact');
  log.error('auth', "failed with api_key='my_secret_value_123' and ghp_abcdefghijklmnopqrstuvwxyz123456");
  const text = JSON.stringify(log.list());
  assert.ok(!text.includes('my_secret_value_123'));
  assert.ok(!text.includes('ghp_abcdefghijklmnopqrstuvwxyz123456'));
  assert.match(text, /<redacted>/);
});

test('同步和异步注销失败均在日志出口关闭前落盘，每次注册仅清理一次', async (t) => {
  const prev = process.env.MESH_PRO_TESTER_HOME;
  const home = mkdtempSync(join(tmpdir(), 'pt-off-'));
  process.env.MESH_PRO_TESTER_HOME = home;
  t.after(() => {
    if (prev === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prev;
  });
  for (const mode of ['sync', 'async']) {
    const cleanups: (() => unknown)[] = [];
    const ctx = {
      effect(fn: () => () => unknown) { cleanups.push(fn()); },
      connection: { admit() {}, rpc: { handle: () => () => {
        const error = new Error(`off-${mode} token=private-value`);
        if (mode === 'sync') throw error;
        return new Promise((_, reject) => setImmediate(() => reject(error)));
      } } },
    };
    attachHostDiagnostics(ctx, () => close());
    const close = installRpcChannel({
      ctx, channel: '/test', label: 'test', log: diag, scopedToServices() {}, dispatch: async () => ({ok: true}),
    });
    await Promise.all(cleanups.map(off => off()));
  }
  const dir = join(home, 'logs');
  const entries = readdirSync(dir).flatMap(file => readFileSync(join(dir, file), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
  const warnings = entries.filter(entry => entry.level === 'warn' && entry.data?.stage === 'unregister');
  assert.deepEqual(warnings.map(row => row.data.mode), ['sync', 'async']);
  for (const row of warnings) {
    assert.equal(row.pid, process.pid);
    assert.equal(row.data.channel, '/test');
    assert.ok(row.data.ms >= 0);
    assert.doesNotMatch(JSON.stringify(row), /private-value/);
  }
});
