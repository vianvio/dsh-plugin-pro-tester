/** 一次「完整状态」要传多少：面板轮询靠 revision 跳过整份 run，revision 一变就得传（read-handlers.ts 的 state）。 */
import { panelRun, panelRevision } from '../../src/pro-tester/domain/panel-payload.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';

const store = new RunStore(process.argv[2]!, { log: () => {} });
const run = (await store.load(true))!;
const ms = (fn: () => void, rounds = 5): number => { fn(); const t0 = process.hrtime.bigint(); for (let i = 0; i < rounds; i += 1) fn(); return Number(process.hrtime.bigint() - t0) / 1e6 / rounds; };
const light = { rev: panelRevision(run, store.revision) };
console.log(`完整 panelRun：${(JSON.stringify(panelRun(run)).length / 1024).toFixed(0)}KB，${ms(() => { panelRun(run); }).toFixed(1)} ms/次`);
console.log(`轻量回包（unchanged）：${JSON.stringify(light).length} 字节`);
console.log(`revision 参与轮询判据：${light.rev}`);
