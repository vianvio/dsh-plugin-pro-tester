/**
 * 同一份东西只许有一份实现：摘要形状三处同源、`pro-tester/watch` 只有一个 5 秒轮询。
 *
 * 这条是**回归守卫**（今天通过）：三份 `WatchSummary` 字段名目前一致，但它们是三份手抄，
 * 而且客户端那份是 `as WatchSummary | null` 从 `unknown` 转过来的——类型检查看不见它漂。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(path, 'utf8');
const fieldsOf = (path: string, name: string): string[] => {
  const text = read(path);
  const body = text.slice(text.indexOf(`interface ${name} {`), text.indexOf('\n}', text.indexOf(`interface ${name} {`)));
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^(\/\*\*|\*|\/\/|interface)/.test(line))
    .map((line) => line.split(':')[0]!.replace('?', '').trim());
};

test('摘要形状：宿主与客户端两份手抄的字段名一致', () => {
  const host = fieldsOf('src/pro-tester/domain/fix-watch.ts', 'FixWatchSummary');
  assert.deepEqual(fieldsOf('src/pro-tester/panel/watch-item.tsx', 'WatchSummary'), host);
  assert.deepEqual(fieldsOf('src/pro-tester/panel/watch-segment.ts', 'WatchSummary'), host);
});

test('pro-tester/watch 只有一个 5 秒轮询', () => {
  const pollers = ['src/pro-tester/panel/watch-item.tsx', 'src/pro-tester/panel/watch-wire.tsx', 'src/pro-tester/panel/watch-menu.tsx']
    .filter((path) => /setInterval\(/.test(read(path)) && /'pro-tester\/watch'/.test(read(path)));
  assert.deepEqual(pollers, ['src/pro-tester/panel/watch-wire.tsx'], '兜底芯片与容器段各轮询一次 = 同一份数据问两遍');
});
