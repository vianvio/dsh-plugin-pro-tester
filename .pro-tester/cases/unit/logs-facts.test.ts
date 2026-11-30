// @purpose 日志事实采集器单测：验证 logFacts 识别 catch 里的 logWarn/diag.warn 为有效留痕，并准确抓出真正静默的空 catch 块
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/logs-facts.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logFacts } from '../../../src/pro-tester/analysis/facts/logs.js';

test('logFacts：catch 内调用 logWarn / diag.warn 计为日志调用点，不误报静默 catch', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'logs-fact-warn-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(
    join(repo, 'src', 'traced.ts'),
    [
      'export function run(deps: { logWarn: (m: string, d?: unknown) => void }) {',
      '  try { JSON.parse("{"); } catch (err) { deps.logWarn("parse failed", { err }); }',
      '}',
      '',
    ].join('\n'),
  );
  const facts = await logFacts.collect({ root: repo, repoRoot: repo, files: [join(repo, 'src', 'traced.ts')] });
  const silent = facts.find((f) => /静默/.test(f.command))?.output ?? '';
  assert.doesNotMatch(silent, /traced\.ts:2/, '带 deps.logWarn 的 catch 不得被误判为静默吞错');
});

test('logFacts：空 catch 或仅 return 的无日志 catch 必须被精准定位到文件与行号', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'logs-fact-silent-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(
    join(repo, 'src', 'swallow.ts'),
    [
      'export function parse(raw: string) {',
      '  try {',
      '    return JSON.parse(raw);',
      '  } catch {',
      '    return null;',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  const facts = await logFacts.collect({ root: repo, repoRoot: repo, files: [join(repo, 'src', 'swallow.ts')] });
  const silent = facts.find((f) => /静默/.test(f.command))?.output ?? '';
  assert.match(silent, /swallow\.ts:4/, '无日志回退的 catch 必须点到具体行号');
});

test('logFacts：含 IO 但零日志调用的源码文件被如实列出', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'logs-fact-io-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(
    join(repo, 'src', 'quiet-io.ts'),
    "import { readFileSync } from 'node:fs';\nexport const load = (p: string) => readFileSync(p, 'utf8');\n",
  );
  const facts = await logFacts.collect({ root: repo, repoRoot: repo, files: [join(repo, 'src', 'quiet-io.ts')] });
  const combined = facts.map((f) => f.output).join('\n');
  assert.match(combined, /quiet-io\.ts/);
});
