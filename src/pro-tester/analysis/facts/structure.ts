/**
 * 事实：**目录结构**（架构方向用）。
 *
 * 真需求：「分层依赖分析里也要确保目录结构合理」。依赖方向看得出"谁 import 了谁"，看不出
 * "东西有没有摆在该在的地方"——这两件事都要有机械线索：
 *
 * 1. **顶层目录 → 文件数**：这个仓库的结构长什么样，一眼看全；
 * 2. **散在根上的源文件**：没有被任何目录收纳的文件（仓库根 / 范围根各列一次）；
 * 3. **命名风格混用**：同一个目录里 kebab-case 与 camelCase/PascalCase 混着用；
 * 4. **过深的嵌套**：层级超过 5 层的路径（结构里最容易藏"这一层其实没有职责"的地方）。
 *
 * 每条都是线索：结构"合理"与否由探针按方向 skill 判断（例如一个 40 个文件的目录往往意味着缺一层划分）。
 */
import { relative, dirname, sep } from 'node:path';
import { showPath } from '../fs.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 40;
const MAX_DEPTH = 5;

/**
 * 一个名字（目录名或去掉扩展名的文件名）的命名风格。
 *
 * `kebab-case` 与全小写算同一族：`core` 与 `my-thing` 放在一起不算混用——那是同一种风格的两种写法。
 * 真正要看的是"同一个父目录下出现了 camel/Pascal 与 kebab/snake 混着来"。
 */
function style(name: string): string {
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) return 'kebab/lowercase';
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name)) return 'snake_case';
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return 'camel/Pascal';
  return '其它';
}

export const structureFacts: FactProvider = {
  id: 'structure',
  label: '目录结构：顶层目录与文件数、散落的源文件、命名风格混用、过深嵌套',
  async collect(scope) {
    const names = scope.files.map((file) => showPath(scope.root, file));
    const top = new Map<string, number>();
    const loose: string[] = [];
    const styles = new Map<string, Set<string>>(); // 目录 → 它下面出现过的命名风格
    const deep: string[] = [];

    for (const file of scope.files) {
      const shown = showPath(scope.root, file);
      const rel = relative(scope.root, file);
      const parts = rel.split(sep);
      // 1) 顶层目录（相对范围根的第一段是目录时才算）
      if (parts.length > 1) top.set(parts[0]!, (top.get(parts[0]!) ?? 0) + 1);
      else loose.push(shown);
      // 3) 命名风格：**逐层**记下"某个目录下的这个直接子项"是什么写法——同一层里
      // camel/Pascal 与 kebab/snake 混着来才报（`core` 与 `my-thing` 算同一族，不算混用）。
      for (let index = 1; index < parts.length; index += 1) {
        const parentKey = index === 1 ? '(范围根)' : parts.slice(0, index).join(sep);
        const childName = index === parts.length - 1 ? parts[index]!.replace(/\.[^.]+$/, '') : parts[index]!;
        const seen = styles.get(parentKey) ?? new Set<string>();
        seen.add(style(childName));
        styles.set(parentKey, seen);
      }
      // 4) 过深嵌套
      if (parts.length > MAX_DEPTH) deep.push(shown);
    }

    const topLines = [...top.entries()].sort((left, right) => right[1] - left[1]).slice(0, MAX_LINES).map(([dir, count]) => `${dir}/  ${count} 个文件`);
    const mixed = [...styles.entries()]
      .filter(([, own]) => own.size > 1)
      .map(([dir, own]) => `${dir}: ${[...own].join(' + ')}`);

    return [
      {
        command: 'pro-tester:facts/structure（顶层目录 → 文件数）',
        output: topLines.length ? topLines.join('\n') : '（范围内没有子目录：文件都在根上）',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/structure（散在范围根上的源文件）',
        output: loose.length ? `${loose.length} 个：\n${loose.slice(0, MAX_LINES).join('\n')}` : '（没有散落的源文件：每个都在目录里）',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/structure（同一个父目录下命名风格混用）',
        output: mixed.length ? mixed.slice(0, MAX_LINES).join('\n') : '（没有混用：每个父目录只出现一种命名风格）',
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/structure（嵌套超过 ${MAX_DEPTH} 层的路径）`,
        output: deep.length ? deep.slice(0, MAX_LINES).join('\n') : `（没有超过 ${MAX_DEPTH} 层的路径）`,
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/structure（文件全名清单，最多 40 条：结构结论要能按路径复算）',
        output: names.slice(0, MAX_LINES).join('\n'),
        exitCode: 0,
      },
    ] satisfies Fact[];
  },
};
