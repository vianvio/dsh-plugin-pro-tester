/**
 * 事实：**职责与协作形状**（设计模式方向用）。
 *
 * 这个方向问的不是"有没有用 GoF 模式"，而是**职责有没有放对、协作关系是不是这样才成**。静态分析
 * 照不出"这个抽象该不该存在"——所以这里只给**机械可查的线索**，结论由探针按证据给出：
 *
 * 1. **抽象与实现**：谁声明、谁实现、几个实现（0 个实现的接口是死抽象；只有 1 个实现且没有测试替身
 *    的接口是"抽象过度"的线索——两者都要探针去核）；
 * 2. **条件分派热点**：同一个判别**表达式**（`x.kind`/`task.state`…）在多少个文件里被 `===`/`switch`
 *    判过（散在多处的分派 = "加一个变体要改 N 处"，这是形状问题最可量的那一条；只算判别，不算读字段）。
 *    计数**分生产代码与测试/夹具**：fact 的 label 承诺回答的是"加一个变体要改几处生产代码"——
 *    测试与夹具里的判别不该混进这个数字（真事故：`task.state` 17 处里 10 处在 test/，
 *    其中 4 处是这个事实自己的测试夹具文本）；
 * 3. **模块级可变状态**：顶层 `let`/`var` 与可变容器（`new Map()`/`Set`/`[]`），以及这个模块被多少
 *    个文件 import（多个持有者 + 可变 = 谁改它、什么时候改，就成了没人能回答的问题）；
 * 4. **协作的入度与双向边**：被最多文件 import 的模块（上帝对象嫌疑）与 A↔B 双向依赖（协作环，
 *    通常意味着抽象缺失或职责错位）；
 * 5. **持久化与读写点**：谁在写、写到哪、key 是什么（`writeFile*` / `readFile` / 路径拼法 / 模块级缓存）。
 *    这一条是"**这份状态属于谁**"的入口——全局一份？按会话？按工作区？同时有两个使用者时会发生什么？
 *    （真事故：run 状态曾经是全局一个文件，两个会话的面板看到同一份结论；机械地列出读写点，
 *    这个问题本来就是"看一眼就该问"的。）
 *
 * 每条都是"线索"而不是"问题"：这里的数字只能说明"去看一眼"，说它错要按方向 skill 的纪律给出依据。
 */
import { isTestPath, showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { unreadableLines, withUnreadable } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 60;

/**
 * 判别**用法**：`x.kind === …` / `x.kind !== …`——只看比较。
 *
 * 从前这里匹配的是"任意一次 `.kind` / `.state` 读取"：`props.state`、`finding.kind` 这种普通读取
 * 也会被算成"分派"，于是事实里的"热点"虚高（真事故：state 报 23 处，里面混着一堆纯读取）。
 * "分派热点"要回答的是"加一个变体要改几处"，那就得是**判别**，不是读。
 */
const COMPARED_FIELD = /([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\??\.\s*(kind|type|status|state|mode|role|stage|action|category|level)\b\s*(?:===|!==|==|!=)/g;
/** `switch (x.kind) {…}`：判别的是括号里那条表达式。 */
const SWITCHED_FIELD = /switch\s*\(\s*([^()]{1,80}?)\s*\)/g;

/** 声明了一件事的模块：`export interface X` / `export abstract class X`。 */
const DECLARATION = /export\s+(?:interface|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g;
/**
 * 实现这件事——三种都算：
 *
 * * `class X implements Y`；
 * * `class X extends Y`（**只看 class**：`interface X extends Y` 是类型层面的继承，不是实现，
 *   把它算进来会让"死抽象"台账凭空多出实现）；
 * * `const x: Y = { … }` / `const x: Y = (…)` / `async`：**结构化实现**——对象字面量按接口的声明形状
 *   实现它（真事故：`FactProvider` 有 5 个 `: FactProvider = {}`，却全被列进"没有任何实现的抽象"）。
 */
const REALIZATIONS = [
  /\bclass\s+[A-Za-z_$][\w$]*\s+implements\s+([A-Za-z_$][\w$]*)/g,
  /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+([A-Za-z_$][\w$]*)/g,
  /(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*:\s*([A-Za-z_$][\w$]*)\s*=\s*(?:\{|\()/g,
];
/** 模块级可变状态：顶层 `let`/`var` 与可变容器（`new Map()`/`Set`/…）。 */
const MUTABLE_TOP_LEVEL = /^(?:export\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/gm;
/** 持久化与缓存点：所有落盘/读盘的调用与"状态根在哪"的拼法。 */
const PERSISTENCE = /(writeFileAtomic|writeFileSync|writeFile|readFileSync|readFile|mkdtempSync|mkdirSync)\s*\(|(join)\s*\(\s*(homedir|os\.homedir)\s*\(\s*\)|process\.env\.MESH_/g;

const countOf = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => (match[1] ?? match[2] ?? '').trim()).filter(Boolean);

export const patternFacts: FactProvider = {
  id: 'patterns',
  label: '职责与协作：抽象/实现、条件分派热点（生产与测试分开）、模块级可变状态、入度与双向依赖',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const inScope = new Set(scope.files);
    // **剥注释再扫**：这个文件自己的头注释里就写着 `export interface X` / `extends X`（举例子），
    // 不剥的话它会把自己报成"一个被实现了两次的抽象"（第一版就是这样，自测时当场看见）。
    const read = (file: string): string => source.comments(file);
    const name = (file: string) => showPath(scope.root, file);
    const unreadable = unreadableLines(source, scope.files, scope.root);

    // 静态依赖边（同一份解析：analysis/imports.ts）。入度只数**范围内**的边，范围和事实一致。
    const edges: { from: string; to: string }[] = [];
    for (const file of scope.files) for (const target of source.relativeDeps(file)) if (inScope.has(target)) edges.push({ from: file, to: target });
    const importers = new Map<string, Set<string>>();
    for (const edge of edges) importers.set(edge.to, (importers.get(edge.to) ?? new Set()).add(edge.from));

    // 1) 抽象与实现。
    const declarations = new Map<string, string>();
    for (const file of scope.files) for (const declared of countOf(read(file), DECLARATION)) declarations.set(declared, name(file));
    const realizations = new Map<string, string[]>();
    for (const file of scope.files) {
      for (const pattern of REALIZATIONS) {
        for (const target of countOf(read(file), pattern)) realizations.set(target, [...(realizations.get(target) ?? []), name(file)]);
      }
    }
    // 有实现的抽象排在前面（多态/变体就在这儿）；"只有声明"的那一堆多数是数据形状，只给条数与名字。
    const withImpls = [...declarations.entries()]
      .map(([declared, where]) => ({ declared, where, impls: [...new Set(realizations.get(declared) ?? [])] }))
      .filter((entry) => entry.impls.length > 0)
      .map((entry) => `${entry.declared}（${entry.where}）← ${entry.impls.length} 个实现：${entry.impls.slice(0, 6).join('、')}`);
    const withoutImpls = [...declarations.entries()].filter(([declared]) => (realizations.get(declared) ?? []).length === 0).map(([declared]) => declared);

    // 2) 条件分派热点：**同一个判别表达式**在几个文件里被判过。
    //    键带上持有者（`x.kind`，不是裸 `kind`）：`state` / `kind` 在不同概念上重名（React state
    //    vs 领域 status；FindingKind vs TargetKind），按裸字段名合并会把不相干的事算成同一个热点。
    //    生产与测试/夹具分开记：fact 要回答的是"加一个变体要改几处生产代码"。
    interface Hit {
      production: Map<string, number>;
      tests: Map<string, number>;
    }
    const dispatch = new Map<string, Hit>();
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const text = read(file);
      const hit = new Map<string, number>();
      for (const match of text.matchAll(COMPARED_FIELD)) {
        const key = `${match[1]}.${match[2]}`;
        hit.set(key, (hit.get(key) ?? 0) + 1);
      }
      for (const match of text.matchAll(SWITCHED_FIELD)) {
        const expr = match[1]!.trim();
        // 只认"看着像一条取值表达式"的判别式（`x.kind`、`a?.b.status`）；`f(a, b)` 这种不是分派字段。
        if (!/^[A-Za-z_$][\w$?.[\]'"]*$/.test(expr)) continue;
        hit.set(expr, (hit.get(expr) ?? 0) + 1);
      }
      if (!hit.size) continue;
      const production = !isTestPath(file);
      for (const [key, count] of hit) {
        const perKey = dispatch.get(key) ?? { production: new Map<string, number>(), tests: new Map<string, number>() };
        (production ? perKey.production : perKey.tests).set(name(file), count);
        dispatch.set(key, perKey);
      }
    }
    const sum = (counts: Map<string, number>): number => [...counts.values()].reduce((total, count) => total + count, 0);
    const hotSpots = [...dispatch.entries()]
      .filter(([, hit]) => hit.production.size + hit.tests.size >= 3)
      .sort((left, right) => right[1].production.size - left[1].production.size || sum(right[1].production) - sum(left[1].production) || right[1].tests.size - left[1].tests.size)
      .map(([field, hit]) => {
        const shown = [...hit.production.keys()].slice(0, 6).join('、');
        const testHits = sum(hit.tests);
        const note = testHits ? `（另有 ${testHits} 处来自测试与夹具）` : '';
        return `${field} ← ${hit.production.size} 个生产文件 / ${sum(hit.production)} 处${note}${shown ? `：${shown}` : ''}`;
      });

    // 3) 模块级可变状态（顶层 let/var 与可变容器）。
    const mutable = scope.files
      .flatMap((file) => countOf(read(file), MUTABLE_TOP_LEVEL).map((symbol) => `${name(file)}: ${symbol}（被 ${importers.get(file)?.size ?? 0} 个文件 import）`))
      .slice(0, MAX_LINES);

    // 4) 持久化与读写点：每一处落盘/读盘与"状态根在哪"的拼法都列出来（行号 + 那一行）。
    const persistence: string[] = [];
    for (const file of scope.files) {
      const lines = read(file).split('\n');
      lines.forEach((line, index) => {
        // 用 `line.match(...)` 而不是 `PERSISTENCE.test(...)`：这是带 /g 的正则，`test()` 会把
        // `lastIndex` 留在上一行匹配的末尾，下一行的匹配更靠前就扫不到——同一文件里的读写点会被悄悄吞掉
        // （真事故：2 处 readFileSync 只列出 1 处）。`String.match` 会先重置 lastIndex。
        if (!line.match(PERSISTENCE)) return;
        if (persistence.length < MAX_LINES) persistence.push(`${name(file)}:${index + 1}: ${line.trim().slice(0, 140)}`);
      });
    }

    // 5) 入度与双向边。
    const topInDegree = [...importers.entries()]
      .sort((left, right) => right[1].size - left[1].size)
      .slice(0, 8)
      .map(([file, from]) => `${name(file)} ← ${from.size} 个文件 import`);
    const pairs = new Set(edges.map((edge) => `${edge.from}\u0000${edge.to}`));
    const mutual = [...pairs]
      .filter((pair) => pairs.has(pair.split('\u0000').reverse().join('\u0000')))
      .map((pair) => pair.split('\u0000'))
      .filter(([from, to]) => from! < to!)
      .map(([from, to]) => `${name(from!)} ↔ ${name(to!)}`);

    return [
      {
        command: 'pro-tester:facts/patterns（抽象与实现：有几个实现；只有声明的单独数）',
        output: withUnreadable(
          declarations.size
            ? [
                ...(withImpls.length ? withImpls.slice(0, MAX_LINES) : ['有实现的抽象：没有']),
                '',
                `只有声明、范围内没有任何实现的抽象：${withoutImpls.length} 个${withoutImpls.length ? `（${withoutImpls.slice(0, 20).join('、')}${withoutImpls.length > 20 ? ' …' : ''}）` : ''}`,
              ].join('\n')
            : '（范围内没有 export interface / abstract class）',
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/patterns（条件分派热点：判别字段 ← 几个**生产**文件判过它；测试与夹具单列）',
        output: withUnreadable(hotSpots.length ? hotSpots.slice(0, MAX_LINES).join('\n') : '（没有在 3 个以上文件里反复被判的判别字段）', unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/patterns（模块级可变状态：顶层 let/var 与可变容器）',
        output: withUnreadable(mutable.length ? mutable.join('\n') : '（范围内没有模块级可变状态）', unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/patterns（持久化与读写点：谁在写、写到哪；状态根的拼法）',
        output: withUnreadable(persistence.length ? persistence.join('\n') : '（范围内没有落盘/读盘调用，也没有模块级缓存）', unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/patterns（协作形状：被 import 最多的模块 + 双向依赖）',
        output: withUnreadable([`入度（被最多文件 import）：`, ...topInDegree, '', mutual.length ? `双向依赖（协作环）：${mutual.join('、')}` : '双向依赖：没有'].join('\n'), unreadable),
        exitCode: 0,
      },
    ] satisfies Fact[];
  },
};
