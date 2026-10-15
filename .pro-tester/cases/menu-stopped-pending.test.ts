/**
 * 缺口用例：`FixWatchMenu`（点开段之后的面板）在 state='stopped' 时说「清单里 N 条都已经有结论了」，
 * 而停止监督时清单里**可能还有没结论的条目**（摘要自己的 pending 字段就是这么说的）。
 * 这个文件在 test/ 下零引用，也没有 `initial` 之类的测试注入点（SSR 只能渲染出「正在读…」）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';

test('停止监督时清单里还有没结论的条目：那份摘要真的存在', () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  for (const id of ['f_a', 'f_b']) run.findings.push({ id, title: id, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1', where: 'src/a.ts:1' } as never);
  run.fixLoop = stopFixWatch(startFixWatch({ at: 1, ignoreMessageId: 'm1' }), { reason: 'user-message', note: '用户又说话了' });
  const summary = fixWatchSummary(run)!;
  assert.equal(summary.state, 'stopped');
  assert.equal(summary.pending, 2, '停下来时还有 2 条没归宿——而菜单会把这种摘要说成「都已经有结论了」');
});

test('菜单里那句「都已经有结论了」必须只在 pending === 0 时说', () => {
  const menu = readFileSync(fileURLToPath(new URL('../../src/pro-tester/panel/watch-menu.tsx', import.meta.url)), 'utf8');
  assert.match(menu, /pending\s*===\s*0/, '菜单的 else 分支要按 pending 判：state=stopped 不代表每条都有结论');
});
