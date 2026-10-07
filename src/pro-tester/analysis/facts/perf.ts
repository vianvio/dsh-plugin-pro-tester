/**
 * 事实：**性能损耗点**（性能方向用）。
 *
 * 机械能查的是"形状"：真正的耗时要用基准/剖析测（探针自己跑），但**反模式**在源码里看得见——
 * 同步 IO 挡在请求路径上、循环里串行等待、循环里线性查找、模块级容器只增不减、整份读进内存……这些先摆出来。
 *
 * 两条口径，都是为了"别把线索淹在噪声里"：
 *
 * * **可变容器只列模块级的**（第 0 列的 `const x = new Map()`）；函数里缩进的 `const out = []` 是局部变量，
 *   生命周期由函数决定，不是"无界增长"的怀疑对象；
 * * **写入点只找上面这些容器**——`.push(`/`.set(`/`.add(` 满仓都是，全列出来 30 行配额会立刻被算法里的
 *   Map 记账占满，"谁在给这个缓存加东西"反而看不见了。跨文件的写入也要能找到（声明在一个文件、
 *   写入在另一个文件是常态）。
 *
 * 两条被真事故咬过的判据：
 *
 * * **循环里的形状要按花括号配平只在循环体内找**：从前用 `[\s\S]{0,200}` 的固定窗口，窗口会跨过循环的 `}`，
 *   循环之后的 `await`/`.find`/`+=` 被算成"循环里"（4 条里 3 条误报），报出的行号还是循环头那一行；
 * * **行号用一次建好的行首表 + 二分**：从前每命中一次就 `text.slice(0, index).split('\n')`，
 *   单文件 O(命中数 × 文件长度)——16000 个命中实测 4.39 秒。
 *
 * 每条都只是线索，结论由探针按方向 skill 给：**先拿本地可复算的证据（命令 + 输出）定性，
 * 再联网核对"这是不是公认的最佳实践/已知反模式"**，把来源写进发现里。
 */
import { showPath } from '../fs.js';
import { argsSpan, createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 30;

/** 同步 IO：它会把事件循环/请求线程挡住（CLI 与构建脚本里常常是有意的，所以只列出来）。 */
const SYNC_IO = /\b(readFileSync|writeFileSync|execFileSync|execSync|spawnSync|mkdirSync|readdirSync|statSync|existsSync)\s*\(/g;
/** 循环里线性查找（`.find/.includes/.indexOf/.some` in a loop）：典型 O(n²) 形状。 */
const LINEAR_CALL = /\.(?:find|includes|indexOf|some)\s*\(/g;
/** 数组回调（`.map/.filter/.forEach/.reduce`）的调用括号：回调体里再找线性查找。 */
const CALLBACK_CALL = /\.(?:map|filter|forEach|reduce|flatMap)\s*\(/g;
/**
 * 模块级可变容器：长期持有、可能只增不减。
 *
 * 与 `facts/patterns.ts` 的"模块级可变状态"**不是同一条规则**：那份关心 `let/var` 标量（谁改它、
 * 有几个持有者），这份只关心会增长的容器（上限在哪、谁来清）。所以各留各的判据，不是抄两遍。
 */
const MODULE_CONTAINER = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(?:Map|Set|Array|WeakMap|WeakSet)\b/gm;
/** 整份读进内存 + 解析：大文件/大响应上就是内存与延迟。 */
const BUFFER_ALL = /\b(?:readFileSync|readFile)\s*\(|JSON\.parse\s*\(/g;
/** 深拷贝：`JSON.parse(JSON.stringify(x))`。 */
const DEEP_COPY = /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/g;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Span {
  start: number;
  end: number;
}

/**
 * 一个循环的**体**区间：`for (…) { … }` / `while (…) { … }` / `for (…) 单条语句;`。
 *
 * 配平括号与花括号，找不到体就返回 null（`do { } while (…)` 里那个 `while` 就没有体）。
 * 只在体里找 await / `.find` / `+=`，窗口不再跨过循环的右括号。
 */
function loopBody(code: string, keywordEnd: number): Span | null {
  let index = keywordEnd;
  const skip = (): void => {
    while (index < code.length && /\s/.test(code[index]!)) index += 1;
  };
  skip();
  if (code.startsWith('await', index)) {
    index += 'await'.length;
    skip();
  }
  if (code[index] !== '(') return null;
  const condition = argsSpan(code, index);
  index = condition.end + 1;
  skip();
  if (code[index] === '{') {
    let depth = 0;
    for (let cursor = index; cursor < code.length; cursor += 1) {
      const char = code[cursor]!;
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) return { start: index + 1, end: cursor };
      }
    }
    return { start: index + 1, end: code.length };
  }
  // 无花括号的单条语句：到分号（或本行末）为止。
  const semi = code.indexOf(';', index);
  const lineEnd = code.indexOf('\n', index);
  let end = semi === -1 ? code.length : semi;
  if (lineEnd !== -1 && lineEnd < end) end = lineEnd;
  return { start: index, end };
}

export const perfFacts: FactProvider = {
  id: 'perf',
  label: '性能形状：同步 IO、循环里 await、循环里线性查找、模块级可变容器与写入点、整份读入、深拷贝、循环拼接',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const syncIo: string[] = [];
    const awaitLoop: string[] = [];
    const linearLoop: string[] = [];
    const bufferAll: string[] = [];
    const deepCopy: string[] = [];
    const concatLoop: string[] = [];
    const containers: { name: string; where: string }[] = [];
    /** 每个文件只读/剥一次：写入点那一步要跨文件重扫，不重读盘。 */
    const texts: { shown: string; text: string; lineOf: (index: number) => number }[] = [];

    for (const file of scope.files) {
      if (!source.read(file).ok) continue; // 读不了的单独列出来
      const text = source.code(file);
      if (!text.trim()) continue;
      const shown = showPath(scope.root, file);
      const lineOf = (index: number): number => source.lineOf(file, index);
      texts.push({ shown, text, lineOf });
      const collect = (pattern: RegExp, into: string[], label: string): void => {
        pattern.lastIndex = 0;
        for (const match of text.matchAll(pattern)) into.push(`${shown}:${lineOf(match.index ?? 0)}: ${label}`);
      };
      collect(SYNC_IO, syncIo, '同步 IO');
      collect(BUFFER_ALL, bufferAll, '整份读入 / JSON.parse');
      collect(DEEP_COPY, deepCopy, 'JSON 深拷贝');

      // 循环里的形状：只在配平出来的循环体里找，行号是体内那条语句的行号。
      const awaited = new Set<number>();
      const linear = new Set<number>();
      const concatenated = new Set<number>();
      for (const match of text.matchAll(/\b(?:for|while)\b/g)) {
        const body = loopBody(text, match.index! + match[0].length);
        if (!body) continue;
        const slice = text.slice(body.start, body.end);
        for (const hit of slice.matchAll(/\bawait\b/g)) awaited.add(body.start + hit.index!);
        for (const hit of slice.matchAll(LINEAR_CALL)) linear.add(body.start + hit.index!);
        for (const hit of slice.matchAll(/\+=(?!=)/g)) concatenated.add(body.start + hit.index!);
      }
      // 数组回调体里的线性查找（`.map(x => ys.find(…))`）：与循环体命中按位置去重。
      for (const match of text.matchAll(CALLBACK_CALL)) {
        const span = argsSpan(text, match.index! + match[0].length - 1);
        const slice = text.slice(span.start, span.end);
        for (const hit of slice.matchAll(LINEAR_CALL)) linear.add(span.start + hit.index!);
      }
      for (const index of [...awaited].sort((left, right) => left - right)) awaitLoop.push(`${shown}:${lineOf(index)}: 循环里 await（可以并行吗？）`);
      for (const index of [...linear].sort((left, right) => left - right)) linearLoop.push(`${shown}:${lineOf(index)}: 循环里线性查找（O(n²) 形状）`);
      for (const index of [...concatenated].sort((left, right) => left - right)) concatLoop.push(`${shown}:${lineOf(index)}: 循环里拼字符串`);

      for (const match of text.matchAll(MODULE_CONTAINER)) {
        containers.push({ name: match[1]!, where: `${shown}:${lineOf(match.index ?? 0)}` });
      }
    }

    // 写入点：只找上面这些容器被谁写（跨文件也算），一次合成一个正则扫全部文本。
    const writes: string[] = [];
    const names = [...new Set(containers.map((container) => container.name))];
    if (names.length) {
      const pattern = new RegExp(`\\b(?:${names.map(escapeRegExp).join('|')})\\.(push|set|add)\\s*\\(`, 'g');
      for (const { shown, text, lineOf } of texts) {
        pattern.lastIndex = 0;
        for (const match of text.matchAll(pattern)) writes.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, '')}（写入点）`);
      }
    }

    const unreadable = unreadableLines(source, scope.files, scope.root);
    const counts = [
      `同步 IO ${syncIo.length} 处`,
      `循环里 await ${awaitLoop.length} 处`,
      `循环里线性查找 ${linearLoop.length} 处`,
      `模块级可变容器 ${containers.length} 个 / 写入点 ${writes.length} 处`,
      `整份读入/JSON.parse ${bufferAll.length} 处`,
      `JSON 深拷贝 ${deepCopy.length} 处`,
      `循环里拼字符串 ${concatLoop.length} 处`,
      ...(unreadable.length ? ['', ...unreadable] : []),
    ];
    // 截断要如实说：不写这一行，探针会把"前 30 条"当成"全部"。
    const list = (items: string[], empty: string): string => truncatedList(items, empty, MAX_LINES, (rest) => `…（还有 ${rest} 处未列出；完整清单在证据里）`);

    return [
      { command: 'pro-tester:facts/perf（形状计数：先知道哪一类值得看）', output: counts.join('\n'), exitCode: 0 },
      { command: 'pro-tester:facts/perf（同步 IO：会挡住事件循环/请求线程）', output: list(syncIo, '（没有同步 IO）'), exitCode: 0 },
      { command: 'pro-tester:facts/perf（循环里 await：本可并行的一串等待）', output: list(awaitLoop, '（没有在循环里 await）'), exitCode: 0 },
      { command: 'pro-tester:facts/perf（循环里线性查找：O(n²) 形状）', output: list(linearLoop, '（没有循环里的线性查找）'), exitCode: 0 },
      {
        command: 'pro-tester:facts/perf（模块级可变容器：上限在哪、谁来清）',
        output: [list(containers.map((container) => `${container.where}: ${container.name}（模块级容器）`), '（范围内没有模块级可变容器）'), writes.length ? `写入点（只列上面这些容器）：\n${list(writes, '')}` : '（这些容器范围内没有写入点）'].join('\n'),
        exitCode: 0,
      },
      { command: 'pro-tester:facts/perf（整份读入 / 深拷贝 / 循环拼接：内存与延迟）', output: list([...bufferAll, ...deepCopy, ...concatLoop], '（没有整份读入、深拷贝或循环拼接）'), exitCode: 0 },
    ] satisfies Fact[];
  },
};
