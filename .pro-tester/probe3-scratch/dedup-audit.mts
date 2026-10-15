/**
 * 探针 3 的去重体检（全部是"同一输入问两份实现"的对照）：
 *   ① 客户端两份 `WatchSummary` 形状 vs 宿主 `FixWatchSummary`（字段逐条比）
 *   ② 同一个端点 `pro-tester/watch` 有几个 5 秒轮询
 *   ③ 同一状态在**芯片**与**容器段**上各自是什么颜色（容器那份表从已安装产物里取）
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

const read = (path: string): string => readFileSync(path, 'utf8');

/* ── ① 三份摘要形状的字段对照 ─────────────────────────────────────────── */
const fieldsOf = (path: string, name: string): string[] => {
  const text = read(path);
  const at = text.indexOf(`interface ${name} {`);
  if (at < 0) throw new Error(`${path} 里没有 interface ${name}`);
  const body = text.slice(at, text.indexOf('\n}', at));
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('/**') && !line.startsWith('*') && !line.startsWith('//') && !line.startsWith('interface'))
    .map((line) => line.replace(/;$/, '').replace(/\s+/g, ' '));
};

const nameOf = (field: string): string => field.split(':')[0].replace('?', '').trim();
const host = fieldsOf('src/pro-tester/domain/fix-watch.ts', 'FixWatchSummary');
const chip = fieldsOf('src/pro-tester/panel/watch-item.tsx', 'WatchSummary');
const segment = fieldsOf('src/pro-tester/panel/watch-segment.ts', 'WatchSummary');
console.log('① 宿主 FixWatchSummary:', host.length, '字段:', JSON.stringify(host));
console.log('   芯片 WatchSummary :', chip.length, '字段:', JSON.stringify(chip));
console.log('   段   WatchSummary :', segment.length, '字段:', JSON.stringify(segment));
console.log('   字段名集合：宿主/芯片 相同？', JSON.stringify(host.map(nameOf)) === JSON.stringify(chip.map(nameOf)), '｜ 宿主/段 相同？', JSON.stringify(host.map(nameOf)) === JSON.stringify(segment.map(nameOf)));
console.log('   两份客户端副本逐字相同？', JSON.stringify(chip) === JSON.stringify(segment));

/* ── ② 同一个端点有几个 5 秒轮询 ──────────────────────────────────────── */
const pollers = ['src/pro-tester/panel/watch-item.tsx', 'src/pro-tester/panel/watch-wire.tsx', 'src/pro-tester/panel/watch-menu.tsx']
  .map((path) => ({ path, text: read(path) }))
  .filter((one) => /setInterval\(/.test(one.text) && /'pro-tester\/watch'/.test(one.text))
  .map((one) => one.path);
console.log('② 既轮询又读 /watch 的模块:', pollers.length, JSON.stringify(pollers));
console.log('   POLL_MS 常量出现次数:', ['src/pro-tester/panel/watch-item.tsx', 'src/pro-tester/panel/watch-wire.tsx'].map((p) => `${p}=${/const POLL_MS = (\d+)/.exec(read(p))?.[1]}`).join(' '));

/* ── ③ 同一状态两边的颜色 ─────────────────────────────────────────────── */
const installed = '/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js';
const artifact = read(installed);
const literal = /var DOT_COLORS = \{([^}]*)\}/.exec(artifact)?.[1];
if (!literal) throw new Error('产物里没有 DOT_COLORS');
const dotColors: Record<string, string> = Object.fromEntries(
  literal
    .split(',')
    .map((pair) => pair.split(':').map((part) => part.trim().replace(/["']/g, '')))
    .filter((pair) => pair.length === 2),
);
const colorLiteral = /const COLOR: Record<[^>]*> = \{([^}]*)\}/.exec(read('src/pro-tester/panel/watch-item.tsx'))?.[1] ?? '';
const chipColors: Record<string, string> = Object.fromEntries(
  colorLiteral.split(',').map((pair) => pair.split(':').map((part) => part.trim().replace(/["']/g, ''))).filter((pair) => pair.length === 2),
);

console.log('③ 容器产物:', installed);
console.log('   sha256:', createHash('sha256').update(artifact).digest('hex').slice(0, 16), '字节数:', Buffer.byteLength(artifact));
console.log('   容器 DOT_COLORS:', JSON.stringify(dotColors));
console.log('   芯片 COLOR     :', JSON.stringify(chipColors));
for (const state of ['watching', 'finished', 'stopped'] as const) {
  const summary = { state, since: 1, nudges: 0, pending: 1, total: 2, items: [] };
  const tone = segmentOf(summary).tone;
  console.log(`   ${state}: 芯片 ${chipColors[state]}  vs  段 tone=${tone} → 容器画 ${dotColors[tone]}  ${chipColors[state] === dotColors[tone] ? '（一致）' : '**分叉**'}`);
}
