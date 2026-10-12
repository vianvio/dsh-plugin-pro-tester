/**
 * 「可删减」的**形状判据**单测（`analysis/deletion.ts` / `residue.ts` / `entries.ts`）。
 *
 * 这些判据的共同错法都是**安静地多报或少报**：多报一个"死代码"会让人去删活代码，
 * 少报一个就等于这个方向白跑。所以夹具刻意摆"正反面相邻"：
 * 同一条规则在注释里算、在字符串里不算；入口从 package.json / 构建配置 / 惯例目录三个来源认；
 * 自成一圈的簇与"被脚本用到的文件"要分得开。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { componentsOf, exportedSymbols, implementorsOf, mentionsIn, reachableFrom, referenceIndex } from '../src/pro-tester/analysis/deletion.js';
import { barrelOf, commentOnly, commentedCodeIn, markersIn } from '../src/pro-tester/analysis/residue.js';
import { bundleEntries, runtimeEntries, runtimeEntriesAll, sourceOf } from '../src/pro-tester/analysis/entries.js';
import { createSourceAccess } from '../src/pro-tester/analysis/imports.js';

function repo(files: Record<string, string>): { root: string; paths: Record<string, string> } {
  const root = mkdtempSync(join(tmpdir(), 'deletion-'));
  const paths: Record<string, string> = {};
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    paths[name] = full;
  }
  return { root, paths };
}

test('导出符号：函数/类/const/interface/type/enum 与 `export { a as b }` 都要看得见，default 不算', () => {
  const { paths } = repo({
    'a.ts': [
      'export function fn() {}',
      'export async function asyncFn() {}',
      'export class Cls {}',
      'export const value = 1;',
      'export interface Iface {}',
      'export type Alias = string;',
      'export enum Kind { A }',
      'function internal() {}',
      'export { internal as renamed };',
      'export default function defaultFn() {}',
      '',
    ].join('\n'),
  });
  const source = createSourceAccess();
  const symbols = exportedSymbols(source, paths['a.ts']!);
  assert.deepEqual(
    symbols.map((symbol) => `${symbol.name}:${symbol.kind}`),
    ['fn:function', 'asyncFn:function', 'Cls:class', 'value:const', 'Iface:interface', 'Alias:type', 'Kind:enum', 'renamed:re-export'],
    '导出的名字要齐（重命名导出记新名字），没导出的与 default 不进来',
  );
  assert.equal(symbols[0]!.line, 1);
});

test('引用索引：只在代码上数；声明处那一次要能被减掉；字符串与注释里的名字不算', () => {
  const { paths } = repo({
    'x.ts': [
      "export const target = 1; // target 在注释里",
      "const text = 'target';",
      'const use = () => target;',
      '',
    ].join('\n'),
    'y.ts': ['import { target } from "./x.js";', 'export const other = target + target;', ''].join('\n'),
  });
  const source = createSourceAccess();
  const index = referenceIndex([paths['x.ts']!, paths['y.ts']!], source, new Set(['target']));
  const hits = index.get('target')!;
  assert.deepEqual(hits.map((hit) => `${hit.file.split('/').pop()}:${hit.count}:${hit.line}`), ['x.ts:2:1', 'y.ts:3:1'], 'x.ts 2 次（声明 + 一次使用）；y.ts 3 次（import 那 1 处 + 后面同一行 2 处），行号取第一次出现');
  assert.equal(hits.reduce((sum, hit) => sum + hit.count, 0) - 1, 4, '减掉声明处那一次：本文件 1 处使用 + y.ts 3 处');
});

test('可达性：沿相对 import 边走；互相 import 的那几个文件合成一个"自成一圈的簇"', () => {
  const { paths } = repo({
    'entry.ts': "import { live } from './live.js';\nexport const start = live;\n",
    'live.ts': 'export const live = 1;\n',
    'island/a.ts': "import { b } from './b.js';\nexport const a = b;\n",
    'island/b.ts': "import { c } from './c.js';\nexport const b = c;\n",
    'island/c.ts': "import { a } from './a.js';\nexport const c = a;\n",
    'orphan.ts': 'export const orphan = 1;\n',
  });
  const source = createSourceAccess();
  const reached = reachableFrom([paths['entry.ts']!], source);
  assert.deepEqual([...reached].map((file) => file.split('/').pop()).sort(), ['entry.ts', 'live.ts']);
  const groups = componentsOf([paths['island/a.ts']!, paths['island/b.ts']!, paths['island/c.ts']!, paths['orphan.ts']!], source);
  assert.deepEqual(
    groups.map((group) => group.map((file) => file.split('/').pop())),
    [['a.ts', 'b.ts', 'c.ts'], ['orphan.ts']],
    'a→b→c→a 是**一个**簇（连通是传递的，不要求两两互相引用）；孤立文件自己一簇',
  );
});

test('名字在别处出现：配置、文档、脚本里的命中都要报（这是"走不到 ≠ 可以删"的那道闸）', () => {
  const { paths } = repo({
    'src/orphan.ts': 'export const orphanedThing = 1;\n',
    'docs/notes.md': '# 说明\n\n历史模块 orphanedThing 的说明\n',
    'package.json': '{\n  "files": ["src/orphan.ts"]\n}\n',
    'other.ts': 'export const unrelated = 2;\n',
  });
  const source = createSourceAccess();
  const files = [paths['docs/notes.md']!, paths['package.json']!, paths['other.ts']!];
  const symbol = mentionsIn(files, source, 'orphanedThing');
  assert.deepEqual(symbol.map((hit) => hit.replace('\u0000', ':')), [`${paths['docs/notes.md']}:3`], '符号名在文档里命中（要给行号）；other.ts 里没有');
  const basename = mentionsIn(files, source, 'orphan');
  assert.deepEqual(basename.map((hit) => hit.replace('\u0000', ':')), [`${paths['package.json']}:2`], '文件名在配置里命中；文档里的 orphanedThing 不算（词边界，不许把前缀当命中）');
});

test('单实现者：implements / extends 只出现一处才报（两个实现者的不报）', () => {
  const { paths } = repo({
    'ports.ts': ['export interface Solo {}', 'export interface Two {}', ''].join('\n'),
    'solo.ts': 'export class SoloImpl implements Solo {}\n',
    'one.ts': 'export class A extends Two {}\n',
    'two.ts': 'export class B extends Two {}\n',
  });
  const source = createSourceAccess();
  const files = [paths['solo.ts']!, paths['one.ts']!, paths['two.ts']!];
  const impls = implementorsOf(files, source, new Set(['Solo', 'Two']));
  assert.equal(impls.get('Solo')!.length, 1, 'Solo 只有一处 implements');
  assert.equal(impls.get('Two')!.reduce((sum, hit) => sum + hit.count, 0), 2, 'Two 有两个实现者——不该被报成过度抽象');
});

test('残留：标记与被注释掉的代码只在注释面上认——字符串里的 TODO 与中文提示词里的"临时"不算', () => {
  const { paths } = repo({
    'a.ts': [
      '// TODO：这里要补边界',
      "const prompt = 'TODO: 这是提示词文案，不是标记';",
      '// const oldValue = computeOld();',
      '// 这段注释在说一件正常的事，不是代码',
      'export const keep = 1;',
      '/**',
      ' * @deprecated 用新的 compute() 代替',
      ' */',
      '// 临时兜底：等上游修好再删',
      '',
    ].join('\n'),
  });
  const source = createSourceAccess();
  const raw = source.text(paths['a.ts']!);
  const markers = markersIn(raw);
  assert.deepEqual(markers.map((marker) => marker.line), [1, 7], '只认注释里的两处（含块注释那行）；字符串里的 TODO 不算');
  assert.deepEqual(markers.map((marker) => marker.keyword), ['TODO', '@deprecated']);
  assert.ok(!markers.some((marker) => marker.keyword === '临时'), '「临时/兜底」这类中文词不算标记（正常设计讨论里到处都是，算进来就把真标记摊平了）');
  const commented = commentedCodeIn(raw);
  assert.deepEqual(commented.map((hit) => hit.line), [3], '只有像代码的那一行算；第 4 行的正常注释不算');
});

test('纯转发文件与空壳文件：只有 re-export 的算纯转发，只剩注释的算空壳', () => {
  const { paths } = repo({
    'barrel.ts': "export * from './a.js';\nexport { b } from './b.js';\n",
    'shell.ts': '// 搬到 src/next/ 去了\n\n',
    'real.ts': "export * from './a.js';\nexport const own = 1;\n",
  });
  const source = createSourceAccess();
  assert.equal(barrelOf(source.text(paths['barrel.ts']!)), './a.js、./b.js', '转发目标要读得出来（字面量不能先被掩掉）');
  assert.equal(barrelOf(source.text(paths['real.ts']!)), null, '自己还有代码的不算纯转发');
  assert.equal(commentOnly(source.text(paths['shell.ts']!)), true);
  assert.equal(commentOnly(source.text(paths['barrel.ts']!)), false);
});

test('入口发现：package.json（main/bin）/ 构建 entryPoints / 惯例 scripts 目录三个来源都认，并写清凭什么', () => {
  const { root, paths } = repo({
    'package.json': JSON.stringify({ main: 'lib/index.js', bin: { cli: './bin/cli.mjs' }, scripts: { build: 'node build.mjs', test: 'node --test test/*.test.ts' } }, null, 2),
    'build.mjs': "await build({ entryPoints: ['src/index.ts', 'src/client.tsx'], outfile: 'lib/index.js', bundle: true });\n",
    'lib/index.js': '/* 打包产物 */\n',
    'src/index.ts': 'export const start = 1;\n',
    'src/client.tsx': 'export const Client = 1;\n',
    'bin/cli.mjs': '#!/usr/bin/env node\n',
    'scripts/install.sh': '#!/bin/sh\n',
    'test/a.test.ts': 'import test from "node:test";\n',
  });
  const source = createSourceAccess();
  const entries = runtimeEntries(root, source);
  const shown = entries.map((entry) => `${entry.file.replace(`${root}/`, '')} ← ${entry.why}`);
  assert.deepEqual(
    entries.map((entry) => entry.file.replace(`${root}/`, '')),
    ['src/index.ts', 'bin/cli.mjs', 'build.mjs', 'src/client.tsx'],
    'package.json main 要映射到源码入口（不是 lib/index.js）；顺序即优先级（package.json → 构建配置 → 惯例目录），测试不在运行期入口里',
  );
  const all = runtimeEntriesAll(root, source);
  assert.deepEqual(all.assets.map((entry) => entry.file.replace(`${root}/`, '')), ['scripts/install.sh'], '`.sh` 是触发路径但不是 import 图的起点：归到 assets，别混进"运行期入口"那张表（首版把 package.json 自己都列成了入口）');
  assert.match(all.assets[0]!.why, /惯例目录 scripts\//);
  assert.match(shown[0]!, /package\.json main/, '每个入口都要写清凭什么算入口');
  assert.ok(shown.some((line) => line.includes('package.json scripts.build')), 'scripts.build 里的 build.mjs 是入口');
  assert.ok(!shown.some((line) => line.includes('a.test.ts')), '测试文件不进运行期入口（那是"被测试引用过"那条线）');
  assert.deepEqual(bundleEntries(root, source).map((entry) => entry.output), ['lib/index.js', 'lib/index.js'], '构建配置里两个入口各对应一个产物');
  assert.equal(sourceOf('lib/index.js', root), paths['src/index.ts']!, '产物映射到源码');
  assert.equal(sourceOf('lib/client.js', root), paths['src/client.tsx']!, '`.js` 产物也要能映射到 `.tsx` 源码');
  assert.equal(sourceOf('lib/nope.js', root), join(root, 'lib/nope.js'), '映射不上就原样返回（不猜）');
});
