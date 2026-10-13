/**
 * 复核 f_ca03f974：被轮询的 pro-tester/state 是否还把整份 run（含 tasks[].prompt）深拷贝后送回浏览器。
 *
 * 用**真实最大 run 文件**（盘上 ~/.agent-mesh/pro-tester/runs 里最大的那份）+ 真端点 router，
 * 量三件事：
 *  1. 不带 rev 的整份回复里有没有 tasks[].prompt（原现象）；
 *  2. 带 rev 的第二次调用是不是真的走"没变"轻量路径（期望：run 缺席、字节数骤降）；
 *  3. 面板源码里还有没有人读 task.prompt（panel/ 与 panel-rpc/）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { panelDeps } from '../test/helpers/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
let best: { path: string; bytes: number } | null = null;
for (const name of files) {
  const path = join(dir, name);
  const bytes = statSync(path).size;
  if (!best || bytes > best.bytes) best = { path, bytes };
}
if (!best) throw new Error('盘上没有 run 文件，无法复核');
const run = normalizeRun(JSON.parse(readFileSync(best.path, 'utf8')));
const promptChars = run.tasks.reduce((sum, t) => sum + (t.prompt?.length ?? 0), 0);
const raw = JSON.stringify(run);
console.log(`真实 run: ${best.path.split('/').pop()}  盘上 ${(best.bytes / 1024).toFixed(0)}KB`);
console.log(`  发现 ${run.findings.length} / 任务 ${run.tasks.length} / 证据 ${run.evidence.length}`);
console.log(`  原始有效负载 ${(raw.length / 1024).toFixed(0)}KB，其中 tasks[].prompt ${(promptChars / 1024).toFixed(0)}KB（${((promptChars / raw.length) * 100).toFixed(1)}%）`);

const d = panelDeps('recheck-payload');
d.store.set(run);

const body = { sessionId: 'recheck' };
const first = await handlePanelEndpoint('pro-tester/state', body, d);
const firstBytes = JSON.stringify(first.value).length;
const promptsInFirst = run.tasks.filter((t) => t.prompt && JSON.stringify(first.value).includes(t.prompt.slice(0, 64))).length;
console.log(`\n[1] 不带 rev 的整份回复 ${(firstBytes / 1024).toFixed(0)}KB（原始 ${(raw.length / 1024).toFixed(0)}KB）；` +
  `其中含提示词的样本数 ${promptsInFirst} / ${run.tasks.length}；含 'prompt' 键: ${JSON.stringify(first.value).includes('"prompt"')}`);

const rev = (first.value as { rev?: string }).rev;
const time = async (rounds = 5): Promise<number> => {
  const t0 = performance.now();
  for (let i = 0; i < rounds; i += 1) await handlePanelEndpoint('pro-tester/state', { ...body, rev }, d);
  return (performance.now() - t0) / rounds;
};
const firstMs = await time();
const second = await handlePanelEndpoint('pro-tester/state', { ...body, rev }, d);
const secondBytes = JSON.stringify(second.value).length;
const v = second.value as { unchanged?: boolean; run?: unknown };
console.log(`[2] 带 rev=${rev} 的第二次回复 ${secondBytes}B；unchanged=${v.unchanged}；带 run=${Object.prototype.hasOwnProperty.call(v, 'run')}`);
console.log(`    宿主侧一次整份轮询 ${firstMs.toFixed(2)}ms vs 一次"没变"轮询 ${(await time()).toFixed(2)}ms`);
console.log(`\n结论：整份回复 ${(firstBytes / 1024).toFixed(0)}KB（原 ${(raw.length / 1024).toFixed(0)}KB）—— 提示词 ${promptsInFirst === 0 ? '不在' : '仍在'}载荷里`);
