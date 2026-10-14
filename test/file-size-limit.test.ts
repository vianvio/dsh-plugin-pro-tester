/**
 * **体量闸**：超过 20 MB 的文件不进范围、也不读（`analysis/fs.ts` 的 `MAX_FILE_BYTES`）。
 *
 * 为什么要两道：走查挡在范围外（`listFilesUnder` / `listAllFilesUnder`），按路径直接读的也要挡
 * （`readSource`）——`readFileSync` 一执行，那份内容就已经在堆上了，读完再丢来不及。
 * 起因是宿主进程被几个几百 MB 的数据文件顶爆（2026-10-14）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_FILE_BYTES, isOversized, listAllFilesUnder, listFilesUnder } from '../src/pro-tester/analysis/fs.js';
import { readSource } from '../src/pro-tester/analysis/reads.js';

/**
 * 造一棵小树：一个正常源文件、两个超限文件（一个 `.db`、一个 `.py`）。
 *
 * 超限的那两个用 `truncateSync` 做**稀疏文件**：体量是真的（`stat.size` 就是判据），
 * 但不占盘、不耗时——用例不该为了造一个 20 MB 的文件真写 20 MB。
 */
function tree() {
  const root = mkdtempSync(join(tmpdir(), 'pro-tester-size-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'ok.py'), 'print("hi")\n');
  // 先建空文件再截断：`truncateSync` 不会自己创建文件（对不存在的路径是 ENOENT）。
  for (const name of ['huge.db', 'huge.py']) {
    const path = join(root, 'data', name);
    writeFileSync(path, '');
    truncateSync(path, MAX_FILE_BYTES + 1);
  }
  writeFileSync(join(root, 'data', 'small.json'), '{"a":1}');
  return root;
}

test('走查阶段就挡住：超限的文件不进范围（两种走查都是）', () => {
  const root = tree();

  const all = listAllFilesUnder(root);
  assert.ok(all.some((f) => f.endsWith('ok.py')), '正常文件照旧在范围内');
  assert.ok(all.some((f) => f.endsWith('small.json')), '小文件照旧在范围内（不按扩展名筛的那条路）');
  assert.ok(!all.some((f) => f.endsWith('huge.db')), '超限的 .db 不进范围——它正是把堆打满的那一类');
  assert.ok(!all.some((f) => f.endsWith('huge.py')), '超限的源文件也一样挡（判据是体量，不是扩展名）');

  const src = listFilesUnder(root);
  assert.deepEqual(src.map((f) => f.split('/').pop()).sort(), ['ok.py'], '源文件那条路同样只剩正常的那个');
});

test('按路径直接读也挡住，而且如实说原因（不静默变成空串）', () => {
  const root = tree();

  const big = readSource(join(root, 'data', 'huge.db'));
  assert.equal(big.ok, false, '超限的文件不许读进来——readFileSync 一执行，内容就已经在堆上了');
  assert.match(big.ok === false ? big.reason : '', /20MB/, '原因里要写清是体量超限（面板/报告要显示人话）');

  const ok = readSource(join(root, 'ok.py'));
  assert.equal(ok.ok, true, '正常文件照常读');
  assert.equal(ok.ok === true ? ok.text : '', 'print("hi")\n');
});

test('isOversized：判的是体量，读不到的路径给 false（由调用方按各自语义判）', () => {
  const root = tree();
  assert.equal(isOversized(join(root, 'data', 'huge.db')), true);
  assert.equal(isOversized(join(root, 'ok.py')), false);
  assert.equal(isOversized(join(root, '不存在')), false, '不存在的文件不是"太大"，别把它也归到这一类');
  assert.equal(isOversized(root), false, '目录也不是"太大"');
});
