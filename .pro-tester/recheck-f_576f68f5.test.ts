/**
 * 复核 f_576f68f5：报告抬头里「用例覆盖」那一句，在 cases.ran 为 0（没有任何用例跑过）时
 * 是不是残句（`- 可执行用例：0/2 条发现有；**2 条只有一句话（无用例）**`）。
 *
 * 断言的是**正确行为**：这条是给人读的交付物，无论跑没跑过，句子都要读得通。
 * ——如果它失败，说明残句现象还在；通过则说明当前渲染出的是一句完整的话。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';

/** 取报告抬头里那一行（「用例覆盖」/「可执行用例」两种叫法都认）。 */
function coverageLine(report: string): string {
  const line = report
    .split('\n')
    .find((item) => /^- .*(用例覆盖|可执行用例)/.test(item));
  assert.ok(line, '报告抬头里应该有「用例覆盖」这一行');
  return line;
}

test('有用例 0 条 / 跑过 0 条时，「用例覆盖」那句要读得通', () => {
  // 复现场景：2 条发现，都没有可执行用例，一条都没跑过（cases.runnable=0、cases.ran=0、cases.missing=2）。
  const run = createRun('用例覆盖这一句', { paths: ['src'], claim: '它声称报告是给人读的' });
  recordFinding(run, {
    title: '怀疑一',
    kind: 'risk',
    severity: 'minor',
    area: 'lock',
    cause: '读代码看不到加锁',
    source: 'host',
  });
  recordFinding(run, {
    title: '怀疑二',
    kind: 'risk',
    severity: 'minor',
    area: 'retry',
    cause: '读代码看不到重试上限',
    source: 'host',
  });

  const line = coverageLine(renderReport(run, { generatedAt: 0 }));

  // 1) 原现象的形状是「…条发现有；」——`有` 紧跟分号 = 半截话。
  assert.doesNotMatch(line, /有；/, `这一行是半截的："${line}"`);
  // 2) 「一条都没跑过」这件事必须显式说出来（缺了它，前半句就成了没有谓语的残句）。
  assert.match(line, /(一条都还没跑过|跑过 0 条)/, `这一行没说清"跑过几条"："${line}"`);
  // 3) 数字仍然要对：2 条发现、0 条带用例、2 条只有一句话。
  assert.match(line, /2 条发现/);
  assert.match(line, /0 条带可执行用例/);
  assert.match(line, /2 条只有一句话/);
});
