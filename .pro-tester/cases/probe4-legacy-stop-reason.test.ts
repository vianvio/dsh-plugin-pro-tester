/** 缺口③：normalizeFixLoop 只校验 state，stopReason 是裸 cast（domain/fix-loop.ts:216）；
 * fixLoopLabel（:196）直接索引 STOP_REASON_LABEL、没有兜底。44df82f7 真的会写 no-progress（:185），
 * 更早写 nudge-limit/manual——那些 run 文件今天读回来就是「修复已停：undefined」。今天红。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixLoopLabel, normalizeFixLoop } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('旧版本写下的 stopReason 读回来：不许把 undefined 渲染到界面上', async () => {
  const path = scratchPath(`p4-legacy-${Math.random().toString(36).slice(2)}.json`);
  const first = new RunStore(path);
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.fixLoop = {
    state: 'stopped', watchingSince: 1, nudges: 4,
    stopReason: 'no-progress' as never, // 44df82f7 真的会写这个值
    note: '连着 3 次催完清单一条都没减少（还剩 2 条）：不再催了',
  };
  first.set(run);
  await first.persist();
  const reread = new RunStore(path); // 真实读盘路径：normalizeRun → normalizeFixLoop
  await reread.load();
  const label = fixLoopLabel(reread.current()!) ?? '';
  assert.ok(!label.includes('undefined'), `面板那一行渲染出了 undefined：${label}`);
  assert.notEqual(normalizeFixLoop({ state: 'stopped', stopReason: 'no-progress' })?.stopReason, 'no-progress', '认不出的 stopReason 不该原样留下');
});
