/** 缺口：新加的 saved 契约在客户端没有消费者。断言：复制那条路必须读 saved。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('面板「复制报告」要把落盘结果说给用户（读 saved.path / saved.error）', () => {
  const view = readFileSync(new URL('../src/pro-tester/panel/view.tsx', import.meta.url), 'utf8');
  const handler = readFileSync(new URL('../src/pro-tester/panel-rpc/read-handlers.ts', import.meta.url), 'utf8');
  assert.match(handler, /saved/, '前置条件：端点确实回了 saved');
  assert.match(view, /saved/, '客户端必须读 saved——否则"报告没落盘"在界面上永远看不见（它只显示"已复制"）');
});
