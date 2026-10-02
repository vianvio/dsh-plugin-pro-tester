/**
 * 事实：**文件与职责的规模**。
 *
 * 只给客观数字（行数、顶层声明数），不给结论——"799 行算不算问题"是策略 skill 与模型要做的判断。
 * 行数用真命令 `wc -l` 采集，别人可以照着复算。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { showPath } from '../fs.js';
import type { Fact, FactProvider } from '../types.js';

const run = promisify(execFile);
/** 一次最多统计多少个文件（命令太长/输出太大都不好用；超出时如实标注）。 */
const MAX_FILES = 200;

/** 顶层声明：行首的 function / class / const / let / interface / type / enum。 */
const TOP_LEVEL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s/gm;

export const sizeFacts: FactProvider = {
  id: 'size',
  label: '文件与职责规模：行数（wc -l）与顶层声明数',
  async collect(scope) {
    const files = scope.files.slice(0, MAX_FILES);
    if (!files.length) return [];
    const rel = files.map((file) => showPath(scope.root, file));
    const truncated = scope.files.length > MAX_FILES ? `   # 范围内共 ${scope.files.length} 个文件，这里只统计前 ${MAX_FILES} 个` : '';
    const facts: Fact[] = [];
    try {
      const { stdout } = await run('wc', ['-l', ...rel], { cwd: scope.root, maxBuffer: 16 * 1024 * 1024 });
      facts.push({ command: `wc -l ${rel.join(' ')}${truncated}`, output: stdout.trim(), exitCode: 0 });
    } catch (error) {
      facts.push({ command: `wc -l ${rel.join(' ')}`, output: error instanceof Error ? error.message : String(error), exitCode: 1 });
    }
    facts.push({
      command: 'pro-tester:facts/size（顶层声明计数：行首的 function/class/const/interface/type）',
      output: files.map((file) => `${showPath(scope.root, file)}: ${(readFileSync(file, 'utf8').match(TOP_LEVEL) ?? []).length}`).join('\n'),
      exitCode: 0,
    });
    return facts;
  },
};
