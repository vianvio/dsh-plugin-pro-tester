/**
 * 事实：**重复**。四类最容易被"看起来还好"掩盖的重复：
 *
 * 1. 内容完全相同的文件（整份抄走）；
 * 2. 键集合相同的映射/对照表（同一套类别被定义了两次，改一处忘一处）；
 * 3. 重名的导出符号（两个文件各自实现同一个概念）；
 * 4. **语句级克隆**：连续 ≥4 行归一化（空白/引号统一）后逐字相同的块，出现在不止一个文件里。
 *
 * 这里只负责把它们找出来、列清楚；"这两份已经分叉了吗、哪一份是权威"要模型去比。
 *
 * 覆盖范围要写在 fact 里：从前 `ENTRY` 只匹配字符串值（`borderRadius: 8` 这种数字条目进不了键集合，
 * 逐字相同的 `card` 样式对象因此三条事实全都不提），而且第 4 类根本没有——"没有重名的导出"
 * 很容易被读成"没有重复"。现在值覆盖字符串/数字/布尔/null/标识符（类型注解行除外），
 * 语句级克隆单列一条，每条 fact 的命令里写清它查的是什么。
 *
 * 读文件走**同一份** `SourceAccess`（读不了的如实列出来）：从前这里有一份私有 `readText`
 * 返回 null、调用方直接跳过——同一个坏文件在 duplicates 里消失、在 size 里被记成 0 个声明。
 */
import { createHash } from 'node:crypto';
import { isTestPath, showPath } from '../fs.js';
import { createSourceAccess, lineAt, type SourceAccess } from '../imports.js';
import { loadRepoConfig } from '../repo-config.js';
import { truncatedList, unreadableLines, withUnreadable } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

/** 一张对照表最少的键数：键太少（比如 `{ ok: '…' }`）偶然相同不说明问题。 */
const MIN_MAP_KEYS = 4;
const MAX_GROUPS = 20;
/** 语句级克隆：连续 6 行归一化后相同（其中至少 4 行有内容）才算——短模式（几行 import）噪声太大。 */
const CLONE_WINDOW = 6;
const MIN_CLONE_SIGNIFICANT = 4;
const MAX_CLONES = 20;

/**
 * 一行里出现的映射条目（`key: 'value'`）。
 *
 * 值**不只字符串**：`borderRadius: 8` / `enabled: true` / `mode: MODES.fast` 都是映射条目。
 * 裸标识符值加一道防线：行尾带 `;` 的行按类型注解处理（`id: string;` / `state: CheckState;`），
 * 不然两个接口重名就会冒充"重复的映射块"。
 */
const ENTRY = /'?([A-Za-z_$][\w$-]*)'?\s*:\s*('[^']*'|"[^"]*"|`[^`]*`|\d+(?:\.\d+)?|true\b|false\b|null\b|undefined\b|[A-Za-z_$][\w$]*)/g;
const EXPORTED = /^export\s+(?:const|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
const LITERAL_WORDS = new Set(['true', 'false', 'null', 'undefined']);

interface MapBlock {
  file: string;
  line: number;
  keys: string[];
}

interface Range {
  start: number;
  end: number;
  line: number;
  children: Range[];
}

function pushBucket<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/** 掩码文本上单趟栈配平花括号（O(R)），同时把直接子对象挂到父节点 `children`，消除 O(R²) 过滤。 */
function objectRanges(code: string, starts: number[]): Range[] {
  const ranges: Range[] = [];
  const stack: Range[] = [];
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index]!;
    if (char === '{') {
      stack.push({ start: index, end: -1, line: lineAt(starts, index), children: [] });
    } else if (char === '}') {
      const node = stack.pop();
      if (node !== undefined) {
        node.end = index + 1;
        ranges.push(node);
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(node);
      }
    }
  }
  return ranges;
}

function mapBlocks(file: string, raw: string, code: string, starts: number[]): MapBlock[] {
  const ranges = objectRanges(code, starts);
  const blocks: MapBlock[] = [];
  for (const range of ranges) {
    const intervals: { from: number; to: number }[] = [];
    let cursor = range.start;
    for (const child of range.children) {
      if (child.start > cursor) intervals.push({ from: cursor, to: child.start });
      cursor = Math.max(cursor, child.end);
    }
    if (cursor < range.end) intervals.push({ from: cursor, to: range.end });
    const keys = new Set<string>();
    for (const interval of intervals) {
      for (const match of raw.slice(interval.from, interval.to).matchAll(ENTRY)) {
        const value = match[2]!;
        const identifier = /^[A-Za-z_$][\w$]*$/.test(value) && !LITERAL_WORDS.has(value);
        if (identifier) {
          const at = raw.lastIndexOf('\n', interval.from + match.index!) + 1;
          const until = raw.indexOf('\n', interval.from + match.index!);
          const line = raw.slice(at, until === -1 ? raw.length : until);
          if (/;\s*$/.test(line)) continue; // `id: string;` 是类型注解，不是映射条目
        }
        keys.add(match[1]!);
      }
    }
    if (keys.size >= MIN_MAP_KEYS) blocks.push({ file, line: range.line, keys: [...keys].sort() });
  }
  return blocks;
}

interface CloneLoc {
  file: string;
  line: number;
}

/** 归一化一行：空白折叠、引号统一——"排版不同、代码相同"要能认出来。 */
const normalizeLine = (line: string): string => line.replace(/\s+/g, ' ').replace(/['"`]/g, "'").trim();
/** 有内容的一行：空白行与只剩收尾符号的行（`}`, `});`）不参与签名。 */
const significantLine = (line: string): boolean => line.length > 2 && !/^[)}\];,]*$/.test(line);

/**
 * 语句级克隆：连续 `CLONE_WINDOW` 行归一化后逐字相同（且其中至少 `MIN_CLONE_SIGNIFICANT` 行有内容）、
 * 出现在**不止一个文件**里。
 *
 * 逐行窗口会互相重叠，所以命中后把覆盖区间记下来，同一个连续块的后续窗口不再重复报
 * （一个 9 行重复块只报一条，不是 4 条）。
 */
function statementClones(files: { file: string; lines: string[] }[], windowSize = CLONE_WINDOW): { label: string; lines: string[]; locations: CloneLoc[] }[] {
  const minSignificant = Math.min(MIN_CLONE_SIGNIFICANT, windowSize);
  const windows = new Map<string, CloneLoc[]>();
  for (const { file, lines } of files) {
    for (let index = 0; index + windowSize <= lines.length; index += 1) {
      if (!lines[index]!.length) continue; // 空行开头不报
      let sigCount = 0;
      for (let offset = 0; offset < windowSize; offset += 1) {
        if (significantLine(lines[index + offset]!)) sigCount += 1;
      }
      if (sigCount < minSignificant) continue;
      const signature = lines.slice(index, index + windowSize).join('\n');
      pushBucket(windows, signature, { file, line: index + 1 });
    }
  }
  const groups: { lines: string[]; locations: CloneLoc[]; prodCount: number; fileCount: number; sortKey: string }[] = [];
  for (const [signature, rawLocations] of windows) {
    if (rawLocations.length < 2) continue;
    const distinctFiles = new Set<string>();
    for (const loc of rawLocations) distinctFiles.add(loc.file);
    if (distinctFiles.size < 2) continue;
    const locations = [...rawLocations].sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line);
    let prodCount = 0;
    for (const loc of locations) if (!isTestPath(loc.file)) prodCount += 1;
    groups.push({
      lines: signature.split('\n'),
      locations,
      prodCount,
      fileCount: distinctFiles.size,
      sortKey: `${locations[0]!.file}:${locations[0]!.line}`,
    });
  }
  groups.sort((left, right) =>
    (right.prodCount - left.prodCount)
    || (right.fileCount - left.fileCount)
    || left.sortKey.localeCompare(right.sortKey),
  );

  const covered = new Map<string, { start: number; end: number }[]>();
  const isCovered = (location: CloneLoc): boolean => (covered.get(location.file) ?? []).some((range) => location.line >= range.start && location.line < range.end);
  const claim = (location: CloneLoc): void => {
    const ranges = covered.get(location.file) ?? [];
    const range = ranges.find((item) => location.line >= item.start && location.line < item.end);
    if (range) range.end = Math.max(range.end, location.line + windowSize);
    else ranges.push({ start: location.line, end: location.line + windowSize });
    covered.set(location.file, ranges);
  };

  const clones: { label: string; lines: string[]; locations: CloneLoc[] }[] = [];
  for (const group of groups) {
    if (group.locations.every(isCovered)) {
      for (const location of group.locations) claim(location);
      continue;
    }
    clones.push({ label: group.lines.find(significantLine) ?? group.lines[0]!, lines: group.lines, locations: group.locations });    for (const location of group.locations) claim(location);
  }
  return clones;
}

export const duplicateFacts: FactProvider = {
  id: 'duplicates',
  label: '重复：内容相同的文件、键集合相同的对象字面量、重名导出、语句级克隆（连续 6 行、≥4 行有内容）',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    if (!scope.files.length) return [];
    const texts = new Map<string, { raw: string; comments: string; code: string; starts: number[] }>();
    for (const file of scope.files) {
      const result = source.read(file);
      if (result.ok) texts.set(file, { raw: result.text, comments: source.comments(file), code: source.code(file), starts: source.lineStarts(file) });
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);

    // 1) 内容完全相同的文件（原文比较，注释被剥掉的话两份只差注释也会算相同——那是另一种信号）。
    const byHash = new Map<string, string[]>();
    for (const [file, entry] of texts) {
      const hash = createHash('sha1').update(entry.raw).digest('hex');
      pushBucket(byHash, hash, file);
    }
    const identical = [...byHash.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);

    // 2) 键集合相同的映射块（每个对象字面量一块，≥ MIN_MAP_KEYS 个键）。
    const byKeys = new Map<string, MapBlock[]>();
    for (const [file, entry] of texts) {
      for (const block of mapBlocks(file, entry.raw, entry.code, entry.starts)) {
        pushBucket(byKeys, block.keys.join(','), block);
      }
    }
    const sameMaps = [...byKeys.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);

    // 3) 重名导出。
    const byExport = new Map<string, string[]>();
    for (const [file, entry] of texts) {
      for (const match of entry.comments.matchAll(EXPORTED)) pushBucket(byExport, match[1]!, file);
    }
    const sameExports = [...byExport.entries()].filter(([, files]) => files.length > 1).slice(0, MAX_GROUPS);

    // 4) 语句级克隆（支持仓库配置 `.pro-tester/config.json` 覆盖窗口行数）。
    const cloneWindow = loadRepoConfig(scope.repoRoot).config.duplicateMinLines ?? CLONE_WINDOW;
    const minSig = Math.min(MIN_CLONE_SIGNIFICANT, cloneWindow);
    const clones = statementClones([...texts].map(([file, entry]) => ({ file, lines: entry.comments.split('\n').map(normalizeLine) })), cloneWindow);

    return [
      {
        command: 'pro-tester:facts/duplicates（sha1 相同的文件）',
        output: withUnreadable(identical.length ? identical.map((group) => group.map((file) => showPath(scope.root, file)).join('  =  ')).join('\n') : '没有内容完全相同的文件', unreadable),
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/duplicates（键集合相同的对象字面量，至少 ${MIN_MAP_KEYS} 个键；值覆盖字符串/数字/布尔/null/标识符，行尾带分号的类型注解行除外）`,
        output: withUnreadable(
          sameMaps.length
            ? sameMaps.map((group) => `[${group[0]!.keys.join(', ')}]\n  ${group.map((block) => `${showPath(scope.root, block.file)}:${block.line}`).join('\n  ')}`).join('\n')
            : '没有键集合相同的对象字面量（覆盖范围见命令里的说明；逐字相同的语句块另见下一条）',
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/duplicates（重名的导出符号；这份只查导出名，逐字相同的语句块见下一条）',
        output: withUnreadable(sameExports.length ? sameExports.map(([name, files]) => `${name}: ${files.map((file) => showPath(scope.root, file)).join(', ')}`).join('\n') : '没有重名的导出', unreadable),
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/duplicates（语句级克隆：连续 ${cloneWindow} 行归一化（空白/引号统一）后相同、其中至少 ${minSig} 行有内容，出现在不止一个文件里）`,
        output: withUnreadable(
          clones.length
            ? truncatedList(
                clones.map((clone) => `[${clone.label}]\n  ${clone.locations.map((location) => `${showPath(scope.root, location.file)}:${location.line}`).join('\n  ')}`),
                '',
                MAX_CLONES,
                (rest) => `…（还有 ${rest} 组未列出）`,
              )
            : `没有跨文件的连续行块克隆（只查连续 ${cloneWindow} 行、≥${minSig} 行有内容的逐字重复；键集合相同的对象字面量见上一条）`,
          unreadable,
        ),
        exitCode: 0,
      },
    ];
  },
};
