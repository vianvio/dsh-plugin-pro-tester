// 事实提取器漏掉本仓错误路径的主力通道 logWarn：有留痕的 catch 被误报成"静默"。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logFacts } from '../../src/pro-tester/analysis/facts/logs.js';

test('日志事实：catch 里的 logWarn 是留痕（不是静默），也是一个日志调用点', async () => {
  const root = mkdtempSync(join(tmpdir(), 'probe6-logs-'));
  const files: string[] = [];
  const put = (name: string, text: string) => {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    files.push(full);
  };
  put('src/with-logwarn.ts', "export const run = () => {\n  try {\n    return JSON.parse('{');\n  } catch (error) {\n    deps.logWarn('读 run 失败（这次不动手）', { sessionId, error });\n    return undefined;\n  }\n};\n");
  put('src/really-silent.ts', "export const run = () => {\n  try {\n    return JSON.parse('{');\n  } catch (error) {\n  }\n};\n");

  const [calls, silent] = (await logFacts.collect({ root, repoRoot: root, files })).map((fact) => fact.output);
  assert.match(calls!, /日志调用点共 1 条/, '`logWarn(...)` 是一个真实调用点（本仓 8 个直接调用点 + 14 处 `deps.logWarn ?? deps.log`）');
  assert.match(calls!, /warn=1/, '级别分布要能看到 warn——它是本仓错误路径唯一的级别');
  assert.doesNotMatch(silent!, /with-logwarn\.ts/, 'catch 体里写了 logWarn 的不算静默');
  assert.match(silent!, /really-silent\.ts:4/, '真静默的那条要照旧点出来（别把口子开大）');
});
