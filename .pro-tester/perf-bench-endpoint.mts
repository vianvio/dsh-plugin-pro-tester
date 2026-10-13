/**
 * 修好之后，`pro-tester/state` 这个**被轮询**的端点每轮到底花多少：真跑端点（真 router +
 * 真 store），拿本机最大的几份真实 run 量。
 *
 * 对照三行数：
 * 1. 旧行为（`snapshot(run)` 整份 JSON 深拷贝 + 序列化）——改动前的每一轮就是这个成本；
 * 2. 新行为·变了（`panelRun(run)`：裁掉面板不画的字段 + structuredClone）；
 * 3. 新行为·没变（客户端带对了 rev：只回几个轻量字段）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { panelDeps } from '../test/helpers/panel-deps.ts';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.ts';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.ts';
import { snapshot } from '../src/pro-tester/persistence/run-store.ts';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const picked: { name: string; run: ReturnType<typeof normalizeRun> }[] = [];
for (const name of files) {
  const path = join(dir, name);
  if (statSync(path).size < 100_000) continue;
  try {
    picked.push({ name, run: normalizeRun(JSON.parse(readFileSync(path))) });
  } catch {
    /* 读不了的跳过 */
  }
}

const timeSync = (fn: () => void, rounds = 5): number => {
  fn();
  const t0 = performance.now();
  for (let i = 0; i < rounds; i += 1) fn();
  return (performance.now() - t0) / rounds;
};
const timeAsync = async (fn: () => Promise<void>, rounds = 5): Promise<number> => {
  await fn();
  const t0 = performance.now();
  for (let i = 0; i < rounds; i += 1) await fn();
  return (performance.now() - t0) / rounds;
};
const kb = (n: number) => `${(n / 1024).toFixed(0)}KB`;

console.log('run\t证据\t旧·一轮负载\t旧·宿主\t新·整份(变了)\t新·没变(带对 rev)\t新·宿主(变了)\t新·宿主(没变)');
for (const { name, run } of picked) {
  const d = panelDeps(`bench-endpoint-${name.slice(0, 12)}`);
  d.store.set(run);

  const oldPayload = JSON.stringify(snapshot(run)!);
  const oldMs = timeSync(() => void JSON.stringify(snapshot(run)!).length);

  const first = (await handlePanelEndpoint('pro-tester/state', {}, d)) as { value: { rev?: string } };
  const rev = first.value.rev!;
  const firstSize = JSON.stringify(first.value).length;
  const steady = (await handlePanelEndpoint('pro-tester/state', { rev }, d)) as { value: unknown };
  const steadySize = JSON.stringify(steady.value).length;

  const changedMs = await timeAsync(async () => void (await handlePanelEndpoint('pro-tester/state', {}, d)));
  const steadyMs = await timeAsync(async () => void (await handlePanelEndpoint('pro-tester/state', { rev }, d)));

  console.log(
    [
      name.slice(0, 22),
      run.evidence.length,
      kb(oldPayload.length),
      `${oldMs.toFixed(2)}ms`,
      kb(firstSize),
      `${steadySize}B`,
      `${changedMs.toFixed(2)}ms`,
      `${steadyMs.toFixed(3)}ms`,
    ].join('\t'),
  );
}
