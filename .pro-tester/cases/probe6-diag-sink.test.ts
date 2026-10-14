// 事后才显形的故障有没有落盘出口：诊断日志只有进程内环形缓冲 + console，进程一死现场就没了。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('诊断日志必须有落盘出口：重启之后还能在一个文件里读到出事那几行', async () => {
  const home = mkdtempSync(join(tmpdir(), 'probe6-sink-'));
  process.env.MESH_PRO_TESTER_HOME = home; // 插件自己的状态目录（runs/、config.json 都在这）
  const { sharedLog } = await import('../../src/utils/diag.js');
  const log = sharedLog('probe6-sink');
  log.error('rpc', '这条通道三种注册方式都失败', { channel: '/pro-tester', hint: '客户端会看到 HTTP 405' });
  log.warn('fix-loop', '催办投递失败', { sessionId: 's-1' });

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(home);
  const durable = files.filter((file) => /\.(?:log|jsonl)$/.test(file) && statSync(file).size > 0);
  assert.ok(durable.length > 0, `状态目录下一个日志文件都没有（只有 ${files.length} 个文件）：进程一死现场就没了，这类故障下一次连线索都没有`);
  assert.match(durable.map((file) => readFileSync(file, 'utf8')).join('\n'), /三种注册方式都失败/, '落盘的必须包含刚才那条 error');
});
