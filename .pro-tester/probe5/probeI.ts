/** 探针 I（正向核对）：工单说"逐条的根因/复现/期望/证据原文都在报告里"——报告里真有吗？ */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';
import { fixRequestText } from '../../src/pro-tester/domain/fix-request.ts';

const repo = mkdtempSync(join(tmpdir(), 'probeI-'));
const store = new RunStore(scratchPath(`probeI-${Math.random().toString(36).slice(2)}.json`));
const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: () => '', reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
const exec = { agent: { session: { id: 's', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);

await call('tester_run', { title: '报告完整性' });
await call('tester_finding', {
  title: '队列在取消后仍派新任务', kind: 'bug', severity: 'blocker', area: 'dispatch',
  cause: 'src/pro-tester/dispatch/pool.ts:88 只看 slot 不看 signal', command: 'pwd', output: '/tmp',
  repro: ['node --test x.test.ts'],
  expected: '取消之后就停止派新任务', observed: '取消之后又派了 2 个',
});
await call('tester_report');
const run = store.current()!;
const report = readFileSync(run.reportPath!, 'utf8');
const order = fixRequestText(run);
console.log('工单里给了报告路径 =', order.includes(run.reportPath!));
for (const [what, needle] of [['根因', 'src/pro-tester/dispatch/pool.ts:88'], ['复现', 'node --test x.test.ts'], ['期望', '取消之后就停止派新任务'], ['实际', '取消之后又派了 2 个'], ['证据命令', 'pwd'], ['发现标题', '队列在取消后仍派新任务']] as const) {
  console.log(`报告里有${what} =`, report.includes(needle));
}
console.log('工单正文行数 =', order.split('\n').length, '| 字符 =', order.length, '（报告文件', report.length, '字符）');
