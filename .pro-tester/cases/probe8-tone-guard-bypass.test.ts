/**
 * `SegmentTone` 那条豁免按**整行**放行：`test/architecture-duplication.test.ts:73` 是 `/SegmentTone/.test(line)`，
 * 于是"这一行提到类型名"就等于合法——同一行里再写一遍「在跑」判据也照样放过。
 *
 * 讽刺的是它注释里写的是"按类型名精确放行"，而它需要放行的其实**只有类型声明那一行**
 * （`watch-segment.ts:37`）：段里的 `tone: 'running'` 早就被上一条规则 `/:\s*['"]…/` 放行了。
 *
 * 这条用例从守卫源码里取出 `allowed()` 本体来跑（不复制它的规则，改守卫这里就跟着变）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('SegmentTone 豁免只该放行类型声明那一行，不该放行「在跑」判据行', () => {
  const src = readFileSync('test/architecture-duplication.test.ts', 'utf8');
  const body = /const allowed = \(line: string\): boolean =>([\s\S]*?);\n/.exec(src)?.[1];
  assert.ok(body, '取不到守卫的 allowed()（守卫被改写了？）');
  const allowed = new Function('line', `return (${body});`) as (line: string) => boolean;

  assert.equal(
    allowed(`const isRunning = (tone: SegmentTone) => tone === 'running';`),
    false,
    '这行就是又写了一遍「在跑」判据——只因为它提到类型名就放行，等于这道守卫没了',
  );
  assert.equal(allowed(`export type SegmentTone = 'idle' | 'running' | 'pass' | 'warn' | 'fail';`), true, '类型声明那一行该放行');
});
