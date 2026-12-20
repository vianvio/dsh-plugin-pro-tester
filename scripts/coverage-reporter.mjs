/** Node 的 include-all 可能略过未加载的 TSX。按原始事件比对路径，避免解析格式化的表格。 */
import { readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { spec } from 'node:test/reporters';

export default async function* coverageReporter(events) {
  let measured;
  async function* checkFiles() {
    for await (const event of events) {
      if (event.type === 'test:coverage') {
        measured = new Set(event.data.summary.files.map(file => resolve(file.path)));
      }
      yield event;
    }
  }
  yield* Readable.from(checkFiles()).compose(new spec());
  if (!measured) throw new Error('未收到 Node 覆盖率数据');
  const expected = new Set(readdirSync('src', { recursive: true })
    .filter(path => /\.tsx?$/.test(path) && !path.endsWith('.d.ts'))
    .map(path => resolve('src', path)));
  const missing = [...expected].filter(path => !measured.has(path));
  const extra = [...measured].filter(path => !expected.has(path));
  yield `源码清单共 ${expected.size} 个文件，覆盖率统计 ${measured.size} 个，漏计 ${missing.length} 个，多计 ${extra.length} 个\n`;
  if (missing.length || extra.length) {
    const paths = files => files.map(path => relative(process.cwd(), path)).join(', ');
    throw new Error(`覆盖率文件集合不一致，漏计 [${paths(missing)}]，多计 [${paths(extra)}]`);
  }
}
