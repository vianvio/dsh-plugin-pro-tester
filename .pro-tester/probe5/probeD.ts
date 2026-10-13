/** 探针 D：工单（「开始修复」）在"没有报告""有条目被裁掉"两种情况下说了什么 */
import { EMPTY_RUN } from '../../src/pro-tester/domain/run.js';
import { fixRequestText } from '../../src/pro-tester/domain/fix-request.ts';
import type { Finding } from '../../src/pro-tester/domain/types.js';

const finding = (id: string, title: string): Finding => ({ id, title, kind: 'bug', severity: 'nit', area: 'a', cause: 'cause', repro: [], evidenceIds: [], createdAt: 0 } as never);
const run = EMPTY_RUN('r_fix', '工单', { paths: [] });
for (let i = 0; i < 43; i += 1) run.findings.push(finding(`f_${i}`, `第 ${i} 条`));
const text = fixRequestText(run);
console.log('没有报告时：');
console.log(text.split('\n').filter((l) => l.includes('报告') || l.includes('还有 3 条')).join('\n'));

run.reportPath = '/repo/.pro-tester/reports/r_fix.md';
const withReport = fixRequestText(run);
console.log('\n有报告时：');
console.log(withReport.split('\n').filter((l) => l.includes('报告') || l.includes('还有 3 条')).join('\n'));
console.log('\n正文行数 =', withReport.split('\n').length, '| 字符 =', withReport.length);
