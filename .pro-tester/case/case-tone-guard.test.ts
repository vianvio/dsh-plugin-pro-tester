import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

/** 从守卫自己的源码里取出 allowed()（test/architecture-duplication.test.ts:64-73），不复制规则。 */
function guardFromRepo(): (line: string) => boolean {
  const text = readFileSync('test/architecture-duplication.test.ts', 'utf8');
  const body = text.split('const allowed = (line: string): boolean =>')[1]!.split('const offenders')[0]!;
  const js = body.replace(/\(line: string\)/g, '(line)').replace(/\/\/[^\n]*/g, '');
  return new Function(`return (line) =>${js}`)() as (line: string) => boolean;
}

test('SegmentTone 豁免只该放行色调表，不该放行判据行', () => {
  const allowed = guardFromRepo();
  const offender = "const isRunning = (tone: SegmentTone) => tone === 'running';";
  console.log('GUARD_ALLOWS=', allowed(offender), 'LINE=', offender);
  assert.equal(allowed(offender), false, '这一行就是「又写了一遍在跑判据」，守卫应当拦下');
});
