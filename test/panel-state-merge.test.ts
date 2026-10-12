/**
 * 客户端那一半：轮询要**带上手里的版本**，收到"没变"时要**保住 run 的对象引用**。
 *
 * 真发现（性能方向）：宿主从前每 1.5 秒回一份全新的 run 对象图，`setState(next)` 每次都换引用，
 * 于是 `view.tsx` 的 `useMemo(..., [run])` 永远不命中——负载就算裁小了，面板树还是每 1.5 秒重算一遍。
 * 这两件事都是纯函数（`panel/merge-state.ts`），在这里钉死；钩子只是把它们接起来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePanelState, stateRequestBody } from '../src/pro-tester/panel/merge-state.js';
import type { PanelState } from '../src/pro-tester/panel/types.js';

const PARALLELISM = { available: true, providers: ['spawn'] };
const run = { id: 'run_1', tasks: [{ id: 't_1' }] } as unknown as NonNullable<PanelState['run']>;
const full = (rev: string): PanelState => ({ run, rev, parallelism: PARALLELISM });
const unchanged = (rev: string): PanelState => ({ rev, unchanged: true, parallelism: PARALLELISM });

test('轮询要带上手里的版本：没有就不带（宿主据此回整份）', () => {
  assert.deepEqual(stateRequestBody('session-a', 'rev-7'), { sessionId: 'session-a', rev: 'rev-7' });
  assert.deepEqual(stateRequestBody('session-a', undefined), { sessionId: 'session-a', rev: undefined });
});

test('宿主说"没变"：run 保持同一个引用（useMemo 因此命中），彻底没变时连对象都不换', () => {
  const prev = full('rev-7');
  const merged = mergePanelState(prev, unchanged('rev-7'));
  assert.equal(merged.run, run, 'run 必须是同一份（换引用 = 整棵树重算）');
  // 连轻量字段都一样（真轮询里绝大多数）：把 prev 本身还回去，setState 收到同一个引用会跳过重渲染。
  assert.equal(mergePanelState(prev, unchanged('rev-7')), prev, '什么都没变时不该造新对象');
  // 轻量字段变了（比如宿主构建信息刷新了）：要回新对象，但 run 的引用仍然保持。
  const newer: PanelState = { ...unchanged('rev-7'), host: { marker: 'new', loadedAt: 1, bundlePath: 'b', loadedMtime: null, diskMtime: null, stale: true } };
  const updated = mergePanelState(prev, newer);
  assert.notEqual(updated, prev);
  assert.equal(updated.run, run);
  assert.deepEqual(updated.host, newer.host);
});

test('宿主给了新的一份：整份换掉（含 run 的新引用）', () => {
  const freshRun = { id: 'run_1', tasks: [{ id: 't_1' }, { id: 't_2' }] } as unknown as NonNullable<PanelState['run']>;
  const next: PanelState = { run: freshRun, rev: 'rev-8', parallelism: PARALLELISM };
  assert.equal(mergePanelState(full('rev-7'), next), next);
  assert.equal(mergePanelState(full('rev-7'), next).run, freshRun);
});

test('手里没有底稿却收到"没变"：如实收下（run 缺席），不退化成上一次的状态', () => {
  // 宿主只在客户端带了版本时才回 unchanged，所以这条是兜底：不许把"没有 run"糊成"有一个 run"。
  const merged = mergePanelState(null, unchanged('rev-7'));
  assert.equal(merged.run, null);
  assert.equal(merged.unchanged, true);
});
