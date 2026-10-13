/** 面板每次轮询的客户端渲染成本：用最大的真实 run 静态渲染「发现」「过程」两个页签。 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProcessTab } from '../src/pro-tester/panel/tabs/process.js';
import { renderFindings } from '../test/helpers/panel-fixture.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const files = ['session-ba5df849-7499-49f6-8959-a3bc649124bb.json', 'session-053efebf-aadd-43da-8418-45cae92834a1.json', 'session-16aae8e6-67d0-4a16-929a-5bbd8e160a5e.json'];
const time = (fn: () => void, rounds: number): number => { fn(); const t0 = performance.now(); for (let i = 0; i < rounds; i += 1) fn(); return (performance.now() - t0) / rounds; };

for (const file of files) {
  const run = normalizeRun(JSON.parse(readFileSync(join(dir, file))));
  const payload = JSON.stringify(run).length;
  const findingsMs = time(() => void renderFindings(run), 5);
  const processMs = time(() => void renderToStaticMarkup(createElement(ProcessTab, { run } as never)), 5);
  const html = renderFindings(run).length;
  console.log(`${file.slice(0, 26)} 发现 ${run.findings.length} / 任务 ${run.tasks.length} / 证据 ${run.evidence.length} / 负载 ${(payload / 1024).toFixed(0)}KB`);
  console.log(`  发现页签渲染 ${findingsMs.toFixed(2)} ms（HTML ${(html / 1024).toFixed(0)}KB）/ 过程页签渲染 ${processMs.toFixed(2)} ms`);
}
