/**
 * 同一个状态，芯片画什么色、容器段画什么色——两张表必须给同一个答案。
 *
 * 芯片那张表在 `panel/watch-item.tsx` 的 `COLOR`；段的色调是 `segmentOf` 的 `tone`，
 * 颜色由容器（已安装产物 `dsh-plugin-status-bar/client.js` 的 `DOT_COLORS`）决定。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

const read = (path: string): string => readFileSync(path, 'utf8');
const table = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(',')
      .map((pair) => pair.split(':').map((part) => part.trim().replace(/["']/g, '')))
      .filter((pair) => pair.length === 2),
  );

test('修复中/完成/已停：芯片与容器段是同一种颜色', (t) => {
  const client = '/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js';
  let artifact: string;
  try {
    artifact = read(client);
  } catch {
    t.skip('状态条容器没装在 profile 里，读不到它的色调表');
    return;
  }
  const dot = table(/var DOT_COLORS = \{([^}]*)\}/.exec(artifact)![1]!);
  const chip = table(/const COLOR: Record<[^>]*> = \{([^}]*)\}/.exec(read('src/pro-tester/panel/watch-item.tsx'))![1]!);

  const seen = new Map<string, string[]>();
  for (const state of ['watching', 'finished', 'stopped'] as const) {
    const tone = segmentOf({ state, since: 1, nudges: 0, pending: 1, total: 2, items: [] }).tone;
    seen.set(chip[state]!, [...(seen.get(chip[state]!) ?? []), `${state}=${chip[state]}`]);
    assert.equal(dot[tone], chip[state], `${state}：芯片画 ${chip[state]}，容器段 tone=${tone} 画 ${dot[tone]}`);
  }
  // 三种状态在容器上必须是三种不同的颜色，否则"颜色即状态"就没了
  assert.equal(new Set([...['watching', 'finished', 'stopped']].map((state) => dot[segmentOf({ state, since: 1, nudges: 0, pending: 1, total: 2, items: [] } as never).tone!])).size, 3);
});
