/**
 * 「复制报告」按下去之后按钮说什么——**落盘成功与失败必须长得不一样**。
 *
 * 真发现：端点加了 `saved`（落点 / 没落盘），客户端却只读 `report` 然后无条件写「已复制」——
 * 两条路在界面上完全一样，而 `read-handlers.ts` 与 `receipt.ts` 的注释都写着"面板会显示没落盘"。
 * 判据在这里是纯函数，所以能直接钉住三种结局。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isReportCopyWarning, reportCopyLabel } from '../src/pro-tester/panel/report-copy.js';

test('落盘成功：把落点说出来（那是交付物，用户要能打开它）', () => {
  const label = reportCopyLabel({ report: '# 报告', saved: { path: '.pro-tester/reports/run_1.md', bytes: 123, replaced: false, unchanged: false } as never });
  assert.equal(label, '已复制 · 报告在 .pro-tester/reports/run_1.md');
  assert.equal(isReportCopyWarning(label), false, '这是好消息，不该标成警告色');
});

test('落盘失败：直说"没落盘"（复制本身仍然可用，文字在剪贴板里）', () => {
  const label = reportCopyLabel({ report: '# 报告', saved: { path: '', error: '写 /x 失败（EACCES）' } as never });
  assert.equal(label, '已复制，但报告没落盘');
  assert.equal(isReportCopyWarning(label), true, '要在界面上看得出来');
});

test('回执里没有 saved（宿主半是旧代码）：只说"已复制"，**不许编一个路径**', () => {
  assert.equal(reportCopyLabel({ report: '# 报告' }), '已复制');
  assert.equal(reportCopyLabel({ report: '# 报告', saved: undefined }), '已复制');
  assert.equal(isReportCopyWarning('复制失败'), true, '异常那条路也要标红');
  assert.equal(isReportCopyWarning('已复制'), false);
});
