/**
 * 设计模式方向的**形状事实**：机械可查的那几条（抽象/实现、条件分派热点、模块级可变状态、
 * 持久化读写点、入度与双向边）。
 *
 * 单独一个文件：这一条事实的工具口径被真事故咬过三次——`interface X extends Y` 被当成实现、
 * 结构化实现（`const x: T = {…}`）看不见、判别字段按裸名字合并（React state 与领域 status 混成一锅）
 * 而且"N 处"其实是"N 个文件"。夹具把这三件事正反面都摆出来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { patternFacts } from '../src/pro-tester/analysis/facts/patterns.js';

test('设计模式方向：形状事实是机械可查的（抽象/实现、分派热点、可变状态、入度与双向边）', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'patterns-facts-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  const write = (name: string, text: string) => writeFileSync(join(root, 'src', name), text);

  // 一个接口两个实现（有实现的抽象要看得见）；一个只有声明的抽象（死抽象嫌疑）。
  write('port.ts', "export interface Store { read(): string }\nexport interface Dead { nothing(): void }\n");
  write('a.ts', "import type { Store } from './port.js';\nexport class A implements Store { read() { return 'a'; } }\n");
  write('b.ts', "import type { Store } from './port.js';\nexport class B implements Store { read() { return 'b'; } }\n");
  // 结构化实现：`const x: Store2 = {…}` 也算实现（曾经只认 implements/extends）。
  write('port2.ts', "export interface Store2 { read(): string }\n");
  write('c.ts', "import type { Store2 } from './port2.js';\nexport const c: Store2 = { read: () => 'c' };\n");
  // 类型层面的继承**不算**实现：否则"死抽象"台账会凭空多出实现。
  write('port3.ts', "export interface Base3 { a(): void }\nexport interface Store3 extends Base3 { b(): void }\n");
  // 同一个判别表达式在三个文件里被判（"加一个变体要改 N 处"的可量证据）。
  write('kind1.ts', "export const f1 = (x: { kind: string }) => (x.kind === 'a' ? 1 : 2);\n");
  write('kind2.ts', "export const f2 = (x: { kind: string }) => (x.kind === 'b' ? 1 : 2);\n");
  write('kind3.ts', "export const f3 = (x: { kind: string }) => (x.kind === 'c' ? 1 : 2);\n");
  // 只读不判：`x.kind` 出现在别处不算分派；同名不同持有者（`task.state` vs `props.state`）不许合并。
  write('reads.ts', "export const r = (x: { kind: string; state: string }) => [x.kind, x.state].join('/');\n");
  write('state1.ts', "export const s1 = (task: { state: string }) => (task.state === 'ok' ? 1 : 2);\n");
  write('state2.ts', "export const s2 = (props: { state: string }) => (props.state === 'idle' ? 1 : 2);\n");
  write('state3.ts', "export const s3 = (task: { state: string }) => (task.state === 'ok' ? 1 : 2);\n");
  // 同一个表达式在一处判两次：**处数**要按命中算，不能写成文件数。
  write('state4.ts', "export const s4 = (task: { state: string }) => (task.state !== 'failed' && task.state === 'ok' ? 1 : 2);\n");
  // 模块级可变状态 + 被多个文件 import（多持有者 + 可变 = 形状问题）。
  write('cache.ts', 'export const cache = new Map<string, string>();\nlet hits = 0;\nexport const hit = () => (hits += 1);\n');
  write('reader1.ts', "import { cache } from './cache.js';\nexport const r1 = () => cache.size;\n");
  write('reader2.ts', "import { cache } from './cache.js';\nexport const r2 = () => cache.size;\n");
  // 双向依赖：协作环。
  write('left.ts', "import { right } from './right.js';\nexport const left = () => right;\n");
  write('right.ts', "import { left } from './left.js';\nexport const right = () => left;\n");
  // 同一文件里两处读写点，第 2 行的匹配起点比第 1 行留下的 lastIndex 更靠前——`/g` 正则逐行 `test()` 会漏掉它。
  write('disk.ts', "const t = readFileSync(a, \"utf8\");\nreadFileSync(b, \"utf8\");\nconst z = 1;\n");

  const files = ['port.ts', 'a.ts', 'b.ts', 'port2.ts', 'c.ts', 'port3.ts', 'kind1.ts', 'kind2.ts', 'kind3.ts', 'reads.ts', 'state1.ts', 'state2.ts', 'state3.ts', 'state4.ts', 'cache.ts', 'reader1.ts', 'reader2.ts', 'left.ts', 'right.ts', 'disk.ts'].map((name) => join(root, 'src', name));
  const facts = await patternFacts.collect({ root, repoRoot: root, files });
  const [abstractions, dispatch, mutable, persistence, shape] = facts.map((fact) => fact.output);
  assert.equal(facts.length, 5, '这个方向的事实是五条（抽象/分派/可变状态/持久化/协作形状）');

  assert.match(abstractions!, /Store（src\/port\.ts）← 2 个实现：.*a\.ts、.*b\.ts/, '有实现的抽象要指出谁实现它');
  assert.match(abstractions!, /Store2（src\/port2\.ts）← 1 个实现：.*c\.ts/, '结构化实现（`: Store2 = {…}`）也算实现');
  // `interface Store3 extends Base3` 是类型继承，不是实现。
  // `interface Store3 extends Base3` 是类型继承：Base3 不会因此被算成"有实现"。
  assert.match(abstractions!, /只有声明、范围内没有任何实现的抽象：3 个（Dead、Base3、Store3）/, '死抽象只给条数与名字；interface extends 不算实现');
  assert.match(dispatch!, /x\.kind ← 3 个生产文件 \/ 3 处/, '同一判别表达式在几个文件里被判过（计数按**命中处数**，不是文件数）');
  // 判别才叫分派：纯读取不算；同名不同持有人不许合并。
  assert.doesNotMatch(dispatch!, /x\.state/, '只读过 x.state 的地方不许冒充分派热点');
  assert.match(dispatch!, /task\.state ← 3 个生产文件 \/ 4 处：.*state1\.ts、.*state3\.ts/, '按持有者分开，且"处数"按命中算（state4 里判了两次 → 4 处 / 3 个文件）');
  assert.doesNotMatch(dispatch!, /(?<![.\w])state ← /, '不许退回裸字段名合并（props.state 与 job.state 是两件事）');
  assert.match(mutable!, /cache\.ts: cache（被 2 个文件 import）/, '模块级可变状态 + 持有者数一起给');
  assert.match(mutable!, /cache\.ts: hits（被 2 个文件 import）/, '顶层 let 也要看得见');
  // 双向依赖：A→B 且 B→A 要能认出来（夹具里就是一对互相 import 的模块）。
  assert.match(shape!, /left\.ts ↔ .*right\.ts|right\.ts ↔ .*left\.ts/, '双向依赖 = 协作环');
  assert.match(shape!, /src\/port\.ts ← \d+ 个文件 import/, '入度最高的是哪个模块一眼可见');

  // 持久化与读写点：**"这份状态属于谁"的入口**（真事故：run 状态曾经是全局一个文件）。
  // `/g` 正则不许跨行走：同一文件的两处读写点都要在（真事故：2 处 readFileSync 只列出 1 处）。
  assert.match(persistence!, /disk\.ts:1[\s\S]*disk\.ts:2/, '同一文件里的两处读写点一处都不许漏');
  assert.doesNotMatch(persistence!, /范围内没有落盘/, '有读写点就不许说"没有"');

  // 自指事故：这个事实的第一版把自己头注释里的 `export interface X` / `extends X` 当成了真代码。
  assert.doesNotMatch(abstractions!, /X（.*patterns\.ts）/, '注释里的示例不算声明（要先剥注释）');
});

test('分派热点：生产代码与测试/夹具分开计数，测试文件不许混进"要改几处生产代码"', async () => {
  // 真事故：`task.state ← 10 个文件 / 17 处`，其中 10 处在 test/（含这个事实自己的测试夹具文本）。
  // label 承诺回答的是"加一个变体要改几处生产代码"，测试与夹具必须单列。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'patterns-split-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });

  writeFileSync(join(root, 'src', 'one.ts'), "export const a = (task: { state: string }) => (task.state === 'ok' ? 1 : 2);\n");
  writeFileSync(join(root, 'src', 'two.ts'), "export const b = (task: { state: string }) => (task.state !== 'ok' ? 1 : 2);\n");
  writeFileSync(join(root, 'src', 'three.ts'), "export const c = (task: { state: string }) => (task.state === 'failed' ? 1 : 2);\n");
  writeFileSync(join(root, 'test', 'only.test.ts'), "export const t = (task: { state: string }) => [task.state === 'ok', task.state === 'failed'];\n");

  const files = ['src/one.ts', 'src/two.ts', 'src/three.ts', 'test/only.test.ts'].map((name) => join(root, name));
  const facts = await patternFacts.collect({ root, repoRoot: root, files });
  const dispatch = facts[1]!.output;

  assert.match(dispatch, /task\.state ← 3 个生产文件 \/ 3 处（另有 2 处来自测试与夹具）/, '测试文件里的两处只进"另有"，不进生产计数');
  assert.doesNotMatch(dispatch, /only\.test\.ts.*个生产文件/, '测试文件不能冒充生产文件');
});

