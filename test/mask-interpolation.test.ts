/**
 * 掩码的**插值规则**回归：模板字面量里的 `${…}` 是**会执行的代码**，不是"字面量内容"。
 *
 * 真事故（本插件自测抓到的）：`scan.ts` 从前把整个模板（含 `${…}`）都当内容掩掉——扫描状态机明明
 * 一路跟踪插值与嵌套模板，掩码那一步却把整段盖住了。后果不是"少报一次"：`codeMask` 是所有事实的
 * 共同底料，于是**只出现在插值里的标识符对每一个方向都是隐形的**。「可删减」方向当场踩到：
 * `method/skill.ts` 的 `REPORT_OUTLINE` 被报成"全仓没有任何引用"，而它就用在同一个文件的模板里
 * （grep 一下就有两处）。这条正是最危险的方向——把活代码报成"没人用"。
 *
 * 所以这里钉两层：掩码本身（插值内容留、字面量内容掩），以及踩到它的那条路（引用计数）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeMask, stripLiterals } from '../src/pro-tester/analysis/tokenize.js';
import { referenceIndex } from '../src/pro-tester/analysis/deletion.js';
import { createSourceAccess } from '../src/pro-tester/analysis/imports.js';

const fixture = (lines: string[]): { file: string; text: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'mask-'));
  const file = join(dir, 'x.ts');
  const text = `${lines.join('\n')}\n`;
  writeFileSync(file, text);
  return { file, text };
};

test('插值里的标识符要留在代码面上（字面量内容仍然掩掉），嵌套模板与多行模板都不例外', () => {
  const lines = [
    'export const OUTLINE = [1, 2];',
    'export const tpl = `结构：${OUTLINE}`;',
    'export const nested = `a ${`b ${OUTLINE}`}`;',
    'export const expr = `${1 + OUTLINE.length}`;',
    'const multi = `',
    '  第一行',
    '  ${OUTLINE.map((x) => x)}',
    '`;',
    'const inString = `${fn("}" + OUTLINE)}`;',
    'const braces = `${ { a: OUTLINE } }`;',
  ];
  const { text } = fixture(lines);
  const code = codeMask(text);
  assert.equal(code.split('\n').length, lines.length + 1, '行号不许漂（掩码长度不变、换行留原位）');
  const masked = code.split('\n');
  for (const line of [1, 2, 3, 6, 8, 9]) {
    assert.match(masked[line]!, /OUTLINE/, `第 ${line + 1} 行插值里的 OUTLINE 不许被掩掉：${masked[line]}`);
  }
  assert.doesNotMatch(code, /结构：/, '模板的字面量部分仍然要掩掉');
  assert.doesNotMatch(code, /第一行/, '多行模板的字面量部分也要掩掉');
  assert.doesNotMatch(code, /"}/, '插值里的字符串内容仍然掩掉（`fn("}" + OUTLINE)`）');
  assert.match(code.split('\n')[8]!, /OUTLINE/, '插值里的字符串不能吞掉后面的代码');
  assert.match(code.split('\n')[9]!, /a: OUTLINE/, '插值里的对象字面量不会把插值提前关掉');

  // `stripLiterals` 同一份扫描：插值留、字面量内容掩（facts 的残留痕迹读的是这一面）。
  const stripped = stripLiterals(text);
  assert.doesNotMatch(stripped, /结构：/, 'stripLiterals 只掩字面量内容（`结构：` 是内容，掩掉）');
  assert.match(stripped, /OUTLINE/, '但它与 codeMask 读同一份扫描：插值里的代码也要在');
});

test('引用计数不许把"只在插值里用到的导出"报成没人引用（真事故：REPORT_OUTLINE）', () => {
  const { file, text } = fixture([
    'export const OUTLINE = [1, 2];',
    'export const report = `结构：${OUTLINE}`;',
  ]);
  assert.ok(text.includes('${OUTLINE}'));
  const index = referenceIndex([file], createSourceAccess(), new Set(['OUTLINE']));
  const hits = index.get('OUTLINE') ?? [];
  const total = hits.reduce((sum, hit) => sum + hit.count, 0) - 1; // 减掉声明处那一次
  assert.equal(total, 1, '插值里的那次引用要数到；数不到就会得出"全仓没有任何引用"的错误结论');
});
