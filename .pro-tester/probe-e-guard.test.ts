import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

/** 从守卫自己的源码里取出 `allowed()`（就是 test/architecture-duplication.test.ts:64-73 那一份），不复制规则。 */
function guardFromRepo(): (line: string) => boolean {
  const text = readFileSync('test/architecture-duplication.test.ts', 'utf8');
  const body = text.split('const allowed = (line: string): boolean =>')[1]!.split('const offenders')[0]!;
  const js = body.replace(/\(line: string\)/g, '(line)').replace(/\/\/[^\n]*/g, '');
  return new Function(`return (line) =>${js}`)() as (line: string) => boolean;
}

test('SegmentTone 豁免是"整行放行"：同一行里再写一遍「在跑」判据也拦不住', () => {
  const allowed = guardFromRepo();
  // 一行真实会被写出来的东西：类型名在同一行，判据也在同一行
  const offender = "const isRunning = (tone: SegmentTone) => tone === 'running';";
  console.log('GUARD_ALLOWS=', allowed(offender), 'LINE=', offender);
  assert.equal(allowed(offender), false, '这行就是"又写了一遍在跑判据"，守卫应当拦下');
});
