/**
 * 事实：**文件与职责的规模**。
 *
 * 只给客观数字（行数、顶层声明数），不给结论——"799 行算不算问题"是策略 skill 与模型要做的判断。
 * 行数用真命令 `wc -l` 采集，别人可以照着复算。
 *
 * 读不动的文件**不许记成 0 个声明**：从前 `readText` 把读不了压成空串，于是同一份事实里
 * 上一条报 `Permission denied`、下一条却给 `secret.ts: 0`——"读不到"被写成了"里面没有声明"。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { statSync } from 'node:fs';
import { showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { loadRepoConfig } from '../repo-config.js';
import type { Fact, FactProvider } from '../types.js';

const run = promisify(execFile);
/** 一次最多统计多少个文件（命令太长/输出太大都不好用；超出时如实标注）。 */
const MAX_FILES = 200;

/** 顶层声明：行首的 function / class / const / let / interface / type / enum。 */
const TOP_LEVEL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s/gm;

export const sizeFacts: FactProvider = {
  id: 'size',
  label: '文件与职责规模：行数（wc -l）与顶层声明数',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    // 只统计**真的存在、且是常规文件**的路径。范围里混进一个坏符号链接（仓库残渣）时，从前
    // `wc` 与 `readFileSync` 会一起炸、整个 size 事实消失——好文件的行数也跟着丢（真事故：
    // `事实里还有 wc -l 那条吗 = false`）。一个坏链接不该带走整批事实。
    const readable: string[] = [];
    const skipped: string[] = [];
    for (const file of scope.files) {
      try {
        (statSync(file).isFile() ? readable : skipped).push(file);
      } catch {
        skipped.push(file);
      }
    }
    if (!readable.length && !skipped.length) return [];

    const files = readable.slice(0, MAX_FILES);
    const facts: Fact[] = [];
    if (files.length) {
      const rel = files.map((file) => showPath(scope.root, file));
      const truncated = readable.length > MAX_FILES ? `   # 范围内共 ${readable.length} 个文件，这里只统计前 ${MAX_FILES} 个` : '';
      try {
        const { stdout } = await run('wc', ['-l', ...rel], { cwd: scope.root, maxBuffer: 16 * 1024 * 1024 });
        const maxLines = loadRepoConfig(scope.repoRoot).config.maxFileLines;
        const header = maxLines ? `（仓库配置关注阈值：>${maxLines} 行）` : '';
        facts.push({ command: `wc -l ${rel.join(' ')}${truncated}${header}`, output: stdout.trim(), exitCode: 0 });
      } catch (error) {
        facts.push({ command: `wc -l ${rel.join(' ')}`, output: error instanceof Error ? error.message : String(error), exitCode: 1 });
      }
      const counters: string[] = [];
      const unreadable: string[] = [];
      for (const file of files) {
        const result = source.read(file);
        if (!result.ok) {
          // statSync 能过但读不了（权限受限等）：**显式记一条**，绝不落成 "0 个顶层声明"。
          unreadable.push(`读不了，未计入：${showPath(scope.root, file)}：${result.reason}`);
          continue;
        }
        counters.push(`${showPath(scope.root, file)}: ${(result.text.match(TOP_LEVEL) ?? []).length}`);
      }
      facts.push({
        command: 'pro-tester:facts/size（顶层声明计数：行首的 function/class/const/interface/type）',
        output: [...counters, ...(unreadable.length ? ['', ...unreadable] : [])].join('\n') || '（读得到的文件里没有顶层声明）',
        exitCode: 0,
      });
    }
    // 跳过谁要如实说：不然"范围里说 12 个文件、事实里 11 个"没人看得出来。
    if (skipped.length) {
      facts.push({
        command: 'pro-tester:facts/size（跳过：不存在或不是常规文件）',
        output: skipped.map((file) => showPath(scope.root, file)).join('\n'),
        exitCode: 0,
      });
    }
    return facts;
  },
};
