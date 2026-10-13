/** report-io.read 用的是 readFileSync：读一份真报告要挡住事件循环多久（对比异步 readFile）。 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'bench-read-'));
for (const mb of [0.1, 1.75, 3]) {
  const file = join(dir, `r-${mb}.md`);
  writeFileSync(file, 'x'.repeat(Math.round(mb * 1024 * 1024)));
  let sink = '';
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 10; i += 1) sink = readFileSync(file, 'utf8');
  const sync = Number(process.hrtime.bigint() - t0) / 1e6 / 10;
  const t1 = process.hrtime.bigint();
  for (let i = 0; i < 10; i += 1) sink = await readFile(file, 'utf8');
  const async_ = Number(process.hrtime.bigint() - t1) / 1e6 / 10;
  console.log(`${mb} MB 报告：readFileSync ${sync.toFixed(2)} ms / await readFile ${async_.toFixed(2)} ms（sink ${sink.length}）`);
}
