/**
 * 同一份形状与同一批说法在客户端写了两遍：`watch-item.tsx`（兜底芯片）与 `watch-segment.ts`（容器段）。
 *
 * 这不是洁癖问题：5f250429 修的正是这条判据（"读不到只在见过修复之后才算故障"），而它必须**同时**
 * 在 `watch-item.tsx:48` 与 `watch-wire.tsx:68` 各改一遍才成立——两处漏一处，芯片与容器段就会说不同的话。
 * 仓库自己的 `test/architecture-duplication.test.ts` 就是为这种"同一条判据两份实现"立的规矩，
 * 它现在照不到这两个文件。
 *
 * 期望：形状（`WatchSummary`）、轮询间隔、面向用户的那几句话各只有一份，另一处从它取。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = 'src/pro-tester/panel';
const files = readdirSync(DIR)
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => [name, readFileSync(join(DIR, name), 'utf8')] as const);
const homes = (pattern: RegExp): string[] => files.filter(([, text]) => pattern.test(text)).map(([name]) => name);

test('修复进度的形状、间隔与说法只有一份（芯片与段不许各写一遍）', () => {
  assert.deepEqual(homes(/interface WatchSummary\b/), ['watch-segment.ts'], 'WatchSummary 只许有一份声明，芯片从它 import');
  assert.deepEqual(homes(/const POLL_MS = 5000/), ['watch-wire.tsx'], '5 秒这个间隔只许有一处（两份就是同一个端点被问两遍）');
  assert.deepEqual(homes(/修复进度读不到/), ['watch-segment.ts'], '「读不到」那句话只许有一份（芯片别自己再拼一遍）');
  assert.deepEqual(homes(/'修复中'/), ['watch-segment.ts'], '"修复中"这句文案只许有一份');
});
