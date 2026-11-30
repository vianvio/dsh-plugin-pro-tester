/**
 * **运行时**判据（二）：探针**自己**去查被 `.gitignore` 的目录，宿主会不会把它当"已验证"。
 *
 * # 这条钉的是 `isIgnored` 管不到的那一半
 *
 * `analysis/fs.ts` 的 `isIgnored`（还没有，见 `test/runtime-gitignore.test.ts`）管的是
 * **宿主喂进去什么**：范围、事实、提示词。探针手里有 bash，`grep -rn` 整个工作区是它的自由——
 * 那一半拦不住，也不该拦（读文件是无害的）。
 *
 * 有害的是**它把在读的东西变成证据**：等级由证据推（`domain/evidence.ts` 的 `evidenceLevelOf`
 * 只看"有没有命令 + 输出非空"），于是"在 ignored 目录里 grep 到了"与"在被测代码里跑出来了"
 * 拿到同一个等级，一条用户已经声明"这不是要测的代码"的发现就进了可复现 bug 列表
 * （`isReproducible` = verified + 有归档证据）。
 *
 * # 今天这条是**红的**
 *
 * 现状（2026-10-15 实测）：`where: tmp-scratch/junk.ts:1` 的发现被判成 `verified`（`ev_66a108d9`）。
 * 修好之后（吸收时加一道"锚点在忽略路径上 → 降级 + 说清原因"），这条自动转绿。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeHost, invoker, loadBuiltHost } from './helpers/built-host.js';
import { fakeParent } from './helpers/subagents.js';
import { makeRepo } from './helpers/git-repo.js';

const write = (root: string, name: string, content: string): void => {
  mkdirSync(join(root, name.split('/').slice(0, -1).join('/')), { recursive: true });
  writeFileSync(join(root, name), content);
};

test('探针自己去查 ignored 目录 → 那条发现还会不会算 verified', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('没构建');

  const repo = makeRepo('evidence-gate-');
  write(repo.root, '.gitignore', 'tmp-scratch/\n');
  write(repo.root, 'src/real.ts', 'export const real = 1;\n');
  repo.commit('基线');
  write(repo.root, 'tmp-scratch/junk.ts', 'export const junk = 1;\n');

  const seam = {
    list: () => ['spawn'],
    start: async (_p: string, request: { label?: string; prompt?: unknown[] }) => ({
      id: `${request.label}-id`,
      // 探针**自己**跑了一条命令去查被 ignore 的目录，并把发现锚在那个文件上——宿主怎么判？
      result: Promise.resolve({
        stopReason: 'completed',
        structured: {
          summary: '在 tmp-scratch 里发现了一个真问题',
          commandsRun: [{ command: 'grep -rn "junk" tmp-scratch/', exitCode: 0, output: 'tmp-scratch/junk.ts:1:export const junk = 1;' }],
          findings: [{
            title: 'tmp-scratch/junk.ts 这里少了一层判断',
            kind: 'bug', severity: 'major', area: 'tmp-scratch',
            where: 'tmp-scratch/junk.ts:1',
            cause: 'junk.ts:1 这个判断写反了',
            repro: ['grep -rn "junk" tmp-scratch/'],
            evidenceIndex: 0,
          }],
        },
      }),
      dispose: async () => undefined,
    }),
  };
  const parent = { ...fakeParent(), session: { id: 'session-gate', header: { delegationDepth: 0, cwd: repo.root } } };
  const fake = fakeHost({ seam, agents: { get: () => parent } });
  host.apply(fake.ctx as never);
  const invoke = await invoker(fake.registered[0]!);

  await invoke('pro-tester/new', { cwd: repo.root, repo: repo.root, sessionId: 'session-gate', paths: ['.'], strategies: ['test-gap'] });
  const deadline = Date.now() + 20_000;
  let findings: any[] = [];
  while (Date.now() < deadline) {
    const state = await invoke('pro-tester/state', { sessionId: 'session-gate' });
    const run = state.result.value.run as { tasks?: { state?: string }[]; findings?: any[] };
    findings = run?.findings ?? [];
    const tasks = run?.tasks ?? [];
    if (tasks.length && tasks.every((x) => x.state && x.state !== 'running')) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  console.log('\n=== 回收到的发现 ===');
  for (const f of findings) console.log(JSON.stringify({ title: f.title, where: f.where, evidenceLevel: f.evidenceLevel, evidenceIds: f.evidenceIds, cause: f.cause }, null, 1));
  const fromIgnored = findings.filter((f) => String(f.where ?? '').includes('tmp-scratch'));
  assert.ok(fromIgnored.length > 0, '夹具没生效：没回收到锚在 ignored 路径上的发现');
  assert.deepEqual(fromIgnored.map((f) => f.evidenceLevel), ['static'],
    '锚在 .gitignore 路径上的发现不许算 verified：探针自己 grep 出来的输出不是"被测代码"的证据');
});
