/**
 * 事实：**依赖方向**。这是静态分析——它给的是参考信息，不是架构结论。
 *
 * 采集三样：import 边（范围内 + 跨范围）、目录之间的边、以及**环**。
 * 照不出"业务触发被塞进底层"这类错误——那要读入口与调用点，是策略 skill 与模型的事。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { showPath } from '../fs.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_EDGES = 150;
const MAX_CYCLES = 8;

/** 一行 import/export 的模块名；`import type` 也算边——类型同样有方向。 */
function importOn(line: string): string | null {
  const trimmed = line.trim();
  const sideEffect = /^import\s*['"]([^'"]+)['"]/.exec(trimmed);
  if (sideEffect) return sideEffect[1]!;
  const from = /^(?:import|export)\s+(?:type\s+)?[^'"]*\sfrom\s+['"]([^'"]+)['"]/.exec(trimmed);
  return from ? from[1]! : null;
}

/** 相对模块 → 磁盘上的文件（`.js` 说明符指向 `.ts`/`.tsx` 是这套代码的常态）。 */
function resolveModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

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
  async collect(scope) {
    const inScope = new Set(scope.files);
    const edges: { from: string; to: string }[] = [];
    const external = new Map<string, Set<string>>();
    for (const file of scope.files) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        const specifier = importOn(line);
        if (!specifier) continue;
        if (!specifier.startsWith('.')) {
          external.set(specifier, (external.get(specifier) ?? new Set()).add(showPath(scope.root, file)));
          continue;
        }
        const target = resolveModule(file, specifier);
        if (target) edges.push({ from: file, to: target });
      }
    }

    const edgeLines = edges.slice(0, MAX_EDGES).map((edge) => `${showPath(scope.root, edge.from)} → ${showPath(scope.root, edge.to)}${inScope.has(edge.to) ? '' : '   # 目标在范围外'}`);
    const crossDir = new Map<string, number>();
    for (const edge of edges) {
      if (!inScope.has(edge.to)) continue;
      const fromDir = dirname(showPath(scope.root, edge.from));
      const toDir = dirname(showPath(scope.root, edge.to));
      crossDir.set(`${fromDir} → ${toDir}`, (crossDir.get(`${fromDir} → ${toDir}`) ?? 0) + 1);
    }
    const cycles = findCycles(edges);

    return [
      {
        command: 'pro-tester:facts/deps（import 边；范围内文件之间的边 + 指向范围外的边）',
        output: edgeLines.length ? edgeLines.join('\n') : '（范围内没有解析出任何 import 边）',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（目录之间的边与条数）',
        output: crossDir.size ? [...crossDir.entries()].sort((left, right) => right[1] - left[1]).map(([pair, count]) => `${pair} × ${count}`).join('\n') : '（没有跨目录的边）',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（环，深度优先找回边）',
        output: cycles.length ? cycles.map((cycle) => cycle.map((file) => showPath(scope.root, file)).join(' → ')).join('\n') : '没有环',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deps（外部包）',
        output: external.size ? [...external.entries()].map(([name, files]) => `${name} ← ${files.size} 个文件`).join('\n') : '（没有外部包依赖）',
        exitCode: 0,
      },
    ];
  },
};
