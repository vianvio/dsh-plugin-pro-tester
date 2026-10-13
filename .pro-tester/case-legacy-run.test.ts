// 发现：这次改动之前存下来的 run（只有 reportAt、没有 reportWrittenAt）不合流 ——
// renderReport 的默认值是 `run.reportWrittenAt ?? Date.now()`，而面板那条路的 markReported(..., refreshed=false)
// 在 reportAt 已有值时**不补** reportWrittenAt，于是每渲染一次都算「内容变了」，反复点「复制报告」反复写盘。
// 跑失败 = 现象被抓住。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRun, markReported } from '../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';

test('老 run（只有 reportAt）：两次渲染必须逐字节相同', async () => {
  const run = createRun('老 run', { paths: [] });
  run.reportAt = Date.now() - 60_000; // 旧版本 markReported(run) 落下的形状（没有 reportWrittenAt）
  const first = renderReport(run);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(renderReport(run), first, '同一份 run 两次渲染必须逐字节相同，否则"内容一样就不重写"永远不成立');
});

test('老 run 落一次盘之后：抬头时间必须留下唯一来源（reportWrittenAt）', () => {
  const run = createRun('老 run', { paths: [] });
  run.reportAt = Date.now() - 60_000;
  markReported(run, '/tmp/case-legacy/report.md', false); // read-handlers.ts:70 的调用形状
  assert.equal(run.reportPath, '/tmp/case-legacy/report.md');
  assert.notEqual(run.reportWrittenAt, undefined, '落过盘之后 reportWrittenAt 就该有值（renderReport 的默认值读它）');
});
