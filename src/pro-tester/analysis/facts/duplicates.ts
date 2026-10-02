/**
 * 事实：**重复**。三类最容易被"看起来还好"掩盖的重复：
 *
 * 1. 内容完全相同的文件（整份抄走）；
 * 2. 键集合相同的映射/对照表（同一套类别被定义了两次，改一处忘一处）；
 * 3. 重名的导出符号（两个文件各自实现同一个概念）。
 *
 * 这里只负责把它们找出来、列清楚；"这两份已经分叉了吗、哪一份是权威"要模型去比。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { showPath } from '../fs.js';
import type { Fact, FactProvider } from '../types.js';

/** 一张对照表最少的键数：键太少（比如 `{ ok: '…' }`）偶然相同不说明问题。 */
const MIN_MAP_KEYS = 4;
const MAX_GROUPS = 20;

/** 一行里出现的映射条目（`key: 'value'`）。 */
const ENTRY = /'?([A-Za-z_$][\w$-]*)'?\s*:\s*['"`]/g;
const EXPORTED = /^export\s+(?:const|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

interface MapBlock {
  file: string;
  line: number;
  keys: string[];
}

/**
 * 把文件切成"映射块"：连续出现的 `key: 'value'` 行算一块。
 *
 * **必须按块而不是按文件**——一个文件里常同时有类别表、严重度表、状态表，按文件取键集合时
 * 这些表互相稀释，真正分叉的那两张反而漏掉。单行写在一行的映射（`{ a: 'x', b: 'y', c: 'z', d: 'w' }`）
 * 同样成块。
 */
function mapBlocks(file: string, text: string): MapBlock[] {
  const blocks: MapBlock[] = [];
  let current: { line: number; keys: Set<string> } | null = null;
  const flush = (): void => {
    if (current && current.keys.size >= MIN_MAP_KEYS) blocks.push({ file, line: current.line, keys: [...current.keys].sort() });
    current = null;
  };
  text.split('\n').forEach((line, index) => {
    const keys = [...line.matchAll(ENTRY)].map((match) => match[1]!);
    if (!keys.length) {
      flush();
      return;
    }
    current ??= { line: index + 1, keys: new Set<string>() };
    for (const key of keys) current.keys.add(key);
  });
  flush();
  return blocks;
}

export const duplicateFacts: FactProvider = {
  id: 'duplicates',
  label: '重复：内容相同的文件、键集合相同的映射、重名导出',
  async collect(scope) {
    if (!scope.files.length) return [];
    const texts = new Map<string, string>();
    for (const file of scope.files) {
      const text = readText(file);
      if (text !== null) texts.set(file, text);
    }

    // 1) 内容完全相同的文件。
    const byHash = new Map<string, string[]>();
    for (const [file, text] of texts) {
      const hash = createHash('sha1').update(text).digest('hex');
      byHash.set(hash, [...(byHash.get(hash) ?? []), file]);
    }
    const identical = [...byHash.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);

    // 2) 键集合相同的映射块（≥ MIN_MAP_KEYS 个键）。
    const byKeys = new Map<string, MapBlock[]>();
    for (const [file, text] of texts) {
      for (const block of mapBlocks(file, text)) {
        const signature = block.keys.join(',');
        byKeys.set(signature, [...(byKeys.get(signature) ?? []), block]);
      }
    }
    const sameMaps = [...byKeys.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);

    // 3) 重名导出。
    const byExport = new Map<string, string[]>();
    for (const [file, text] of texts) {
      for (const match of text.matchAll(EXPORTED)) byExport.set(match[1]!, [...(byExport.get(match[1]!) ?? []), file]);
    }
    const sameExports = [...byExport.entries()].filter(([, files]) => files.length > 1).slice(0, MAX_GROUPS);

    return [
      {
        command: 'pro-tester:facts/duplicates（sha1 相同的文件）',
        output: identical.length ? identical.map((group) => group.map((file) => showPath(scope.root, file)).join('  =  ')).join('\n') : '没有内容完全相同的文件',
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/duplicates（键集合相同的映射块，至少 ${MIN_MAP_KEYS} 个键）`,
        output: sameMaps.length
          ? sameMaps.map((group) => `[${group[0]!.keys.join(', ')}]\n  ${group.map((block) => `${showPath(scope.root, block.file)}:${block.line}`).join('\n  ')}`).join('\n')
          : '没有键集合相同的映射块',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/duplicates（重名的导出符号）',
        output: sameExports.length ? sameExports.map(([name, files]) => `${name}: ${files.map((file) => showPath(scope.root, file)).join(', ')}`).join('\n') : '没有重名的导出',
        exitCode: 0,
      },
    ];
  },
};
