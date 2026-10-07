/**
 * 事实：**依赖方向**。这是静态分析——它给的是参考信息，不是架构结论。
 *
 * 采集三样：import 边（范围内 + 跨范围）、目录之间的边、以及**环**。
 * 照不出"业务触发被塞进底层"这类错误——那要读入口与调用点，是策略 skill 与模型的事。
 *
 * 判据只有一份：说明符走 `imports.ts` 的 `SourceAccess.specifiers`（剥注释 + 字面量意识）。
 * 从前这里直接对着原文扫，于是**注释里写的 `import … from './b.js'` 会被算成真依赖**——
 * 造出幽灵边、幽灵环与不存在的包；同一根因还让"没有被测试引用过"的清单漏报。
 */
import { dirname } from 'node:path';
import { showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { unreadableLines, withUnreadable } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_EDGES = 150;
const MAX_CYCLES = 8;
const MAX_EXTERNAL = 60;

/** 找一个代表性的环（有向图的回边；只报前几个，够模型判断"有没有环"）。 */
function findCycles(edges: { from: string; to: string }[]): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) adjacency.set(edge.from, [...(adjacency.get(edge.from) ?? []), edge.to]);
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (node: string): void => {
    if (cycles.length >= MAX_CYCLES) return;
    state.set(node, 'visiting');
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) {
      if (cycles.length >= MAX_CYCLES) break;
      if (state.get(next) === 'visiting') {
        const start = stack.indexOf(next);
        cycles.push([...stack.slice(start), next]);
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 'done');
  };
  for (const node of adjacency.keys()) if (!state.has(node)) visit(node);
  return cycles;
}

export const depsFacts: FactProvider = {
  id: 'deps',
  label: '依赖方向：import 边、跨目录边、环、外部包',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const inScope = new Set(scope.files);
    const edges: { from: string; to: string }[] = [];
    const seen = new Set<string>();
    const external = new Map<string, Set<string>>();
    for (const file of scope.files) {
      if (!source.read(file).ok) continue; // 读不了的下面如实列出来，不当成"没有 import"
      for (const specifier of source.specifiers(file)) {
        if (!specifier.startsWith('.')) {
          external.set(specifier, (external.get(specifier) ?? new Set()).add(showPath(scope.root, file)));
          continue;
        }
        const target = source.resolve(file, specifier);
        if (!target) continue;
        const key = `${file}\u0000${target}`;
        if (seen.has(key)) continue; // 同一份文件里 import 两次只算一条边
        seen.add(key);
        edges.push({ from: file, to: target });
      }
    }

    // 截断必须**说出来**：探针拿到的是一份"参考事实"，它得知道这份图是全的还是只有前一段——
    // 不说的话，150 条边看起来就是"这个仓库一共这么多依赖"（真事故：真实 239 条只给了 150 条）。
    const shown = edges.slice(0, MAX_EDGES);
    const edgeLines = shown.map((edge) => `${showPath(scope.root, edge.from)} → ${showPath(scope.root, edge.to)}${inScope.has(edge.to) ? '' : '   # 目标在范围外'}`);
    if (edges.length > shown.length) edgeLines.push(`（只列了前 ${MAX_EDGES} 条，范围内共 ${edges.length} 条 import 边）`);
    const crossDir = new Map<string, number>();
    for (const edge of edges) {
      if (!inScope.has(edge.to)) continue;
      const fromDir = dirname(showPath(scope.root, edge.from));
      const toDir = dirname(showPath(scope.root, edge.to));
      crossDir.set(`${fromDir} → ${toDir}`, (crossDir.get(`${fromDir} → ${toDir}`) ?? 0) + 1);
    }
    const cycles = findCycles(edges);

    // 读不了的文件：每一份事实都要说清"这几行的文件没有进入本份事实"，否则"没有边 / 没有环"
    // 会被读成"这个范围没有依赖问题"。
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const noEdges = unreadable.length ? '（读得到的文件里没有解析出任何 import 边；下面列出的文件没有计入）' : '（范围内没有解析出任何 import 边）';

    return [
      {
        command: 'pro-tester:facts/deps（import 边；范围内文件之间的边 + 指向范围外的边）',
        output: withUnreadable(edgeLines.length ? edgeLines.join('\n') : noEdges, unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（目录之间的边与条数）',
        output: withUnreadable(crossDir.size ? [...crossDir.entries()].sort((left, right) => right[1] - left[1]).map(([pair, count]) => `${pair} × ${count}`).join('\n') : '（没有跨目录的边）', unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（环，深度优先找回边）',
        output: withUnreadable(cycles.length ? cycles.map((cycle) => cycle.map((file) => showPath(scope.root, file)).join(' → ')).join('\n') : '没有环', unreadable),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（外部包）',
        output: withUnreadable(
          external.size
            ? [...external.entries()]
                .sort((left, right) => right[1].size - left[1].size)
                .slice(0, MAX_EXTERNAL)
                .map(([name, files]) => `${name} ← ${files.size} 个文件`)
                .concat(external.size > MAX_EXTERNAL ? [`（只列了前 ${MAX_EXTERNAL} 个，共 ${external.size} 个外部包）`] : [])
                .join('\n')
            : '（没有外部包依赖）',
          unreadable,
        ),
        exitCode: 0,
      },
    ] satisfies Fact[];
  },
};
