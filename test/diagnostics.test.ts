/**
 * 「诊断」端点的契约：客户端日志上送（`DiagLog.adopt`）+ 合并报告 + consumerId。
 *
 * 为什么单独一个文件：`panel-rpc.test.ts` 顶着 260 行预算，而这条链路值得自己的断言——
 * 真发现 f_5ffa2324：`formatReport` / `adopt` / `consumerId` 三个导出件全仓零调用，
 * 出事时连那个 id 都拿不出来。这里钉住"面板推上来的日志真的进得了报告""宿主如实回 id"
 * 以及"没接线时不许假装有诊断"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

test('诊断端点：客户端日志上送（adopt）+ 合并报告 + consumerId；没接线时如实拒绝', async () => {
  const d = deps('diagnostics');
  const adopted: unknown[][] = [];
  const withDiag = {
    ...d,
    diagnostics: {
      report: (consumer?: string | null) => `# 报告\nconsumer=${consumer ?? '（无）'}\nhost=pro-tester-host`,
      adopt: (entries: unknown[], source?: string) => adopted.push([entries.length, source]),
      consumerId: () => 'c-12345678',
    },
  };
  const reply = await handlePanelEndpoint('pro-tester/diagnostics', { consumerId: 'c-abcdef01', source: 'client', entries: [{ at: 1, level: 'error', scope: 'x', message: 'm' }] }, withDiag as never);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.deepEqual(adopted, [[1, 'client']], '客户端那份日志要经 adopt 并进宿主报告');
  const value = reply.value as { report: string; consumerId: string };
  assert.match(value.report, /consumer=c-abcdef01/);
  assert.match(value.report, /host=pro-tester-host/);
  assert.equal(value.consumerId, 'c-12345678', '宿主把当前 consumer id 一并回给面板');

  const noDiag = await handlePanelEndpoint('pro-tester/diagnostics', {}, deps('diagnostics-off'));
  assert.equal(noDiag.ok, false, '没接线不许假装有诊断报告');
  assert.match(noDiag.error?.message ?? '', /诊断能力/);
});
