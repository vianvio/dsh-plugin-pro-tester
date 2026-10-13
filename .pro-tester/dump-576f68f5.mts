import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
const run = createRun('用例覆盖这一句', { paths: ['src'] });
recordFinding(run, { title: '怀疑一', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到加锁', source: 'host' });
recordFinding(run, { title: '怀疑二', kind: 'risk', severity: 'minor', area: 'retry', cause: '读代码看不到重试上限', source: 'host' });
const line = renderReport(run, { generatedAt: 0 }).split('\n').find((l) => /^- .*(用例覆盖|可执行用例)/.test(l))!;
console.log('当前渲染行：' + line);
console.log('含旧残句模式 "有；" ? ' + /有；/.test(line));
