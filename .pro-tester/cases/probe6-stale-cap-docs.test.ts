// bd125188 删掉两个闸门后，文档与注释里还留着它们：读文档的人会去找一个不存在的停止原因。
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FIX_LOOP_STOP_REASONS } from '../../src/pro-tester/domain/fix-loop.js';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

test('停止原因只有代码里那三种：文档/注释不许还承诺"催到上限"这种闸门', () => {
  assert.deepEqual([...FIX_LOOP_STOP_REASONS], ['user-message', 'interrupted', 'all-resolved'], '代码里只剩三个真实终点');

  // ① 文档/注释里承诺的闸门必须真的存在（`MAX_FIX_NUDGES` / `NO_PROGRESS_LIMIT` 现在都查无此物）。
  const patterns: [RegExp, string][] = [
    [/拦到上限|催到上限/, '承诺了一个不存在的停止原因'],
    [/最多拦几次|最多催/, '承诺了一个不存在的次数上限'],
    [/再看上限|到上限/, '判定顺序里提了一个不存在的上限'],
    [/上限多少/, '说这份状态里有"上限"字段（`FixWatchSummary` 没有 limit）'],
    [/就这五条/, '数量与真实条数不符'],
  ];
  const stale: string[] = [];
  for (const file of ['docs/design.md', 'src/pro-tester/domain/fix-loop.ts', 'src/pro-tester/domain/fix-watch.ts']) {
    read(file).split('\n').forEach((line, index) => {
      for (const [pattern, why] of patterns) if (pattern.test(line)) stale.push(`${file}:${index + 1} ${why}：${line.trim().slice(0, 70)}`);
    });
  }
  assert.deepEqual(stale, [], `文档/注释与代码打架（读了它的人会去找不存在的闸门）：\n${stale.join('\n')}`);

  // ② 「解除路径」表每一行都必须对应一个真实存在的停止原因（多出来的那行就是过期文档）。
  const design = read('docs/design.md');
  const section = design.slice(design.indexOf('### 四条解除路径'), design.indexOf('### 状态怎么给界面'));
  const rows = section.split('\n').filter((line) => line.startsWith('|') && !/^\|\s*-+/.test(line) && !line.includes('触发'));
  assert.equal(rows.length, FIX_LOOP_STOP_REASONS.length, `解除路径表有 ${rows.length} 行，代码里只有 ${FIX_LOOP_STOP_REASONS.length} 个终点：\n${rows.join('\n')}`);
});
