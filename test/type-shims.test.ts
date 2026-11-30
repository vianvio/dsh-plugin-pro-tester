/**
 * 守卫：**类型垫片是例外，不是惯例**。
 *
 * 背景（真事故）：`@deepseek-ai/dsh-atomic-write` 的 `package.json` 写着 `types: lib/types/index.d.ts`，
 * 而装到机器上的那份**没有 `lib/types/`**——`tsc --noEmit` 一直报 TS7016，`npm run check` 永远红着。
 * 红着的检查等于没有检查：下一个人会习惯性地忽略它，而它掩盖的可能是真错误。垫片补上之后必须有人管：
 *
 * * 它**只服务本仓库的类型检查**（`build.mjs` 只读两个入口，`.d.ts` 不进产物，也不进 npm 包）；
 * * 它必须写清**什么时候能删**——上游补上类型文件之后，"临时的"东西留下来就会变成第二份定义
 *   （与 `domain/` 那条"同一份规则只有一个定义"是同一条纪律）。所以它带固定标记 `什么时候删掉`。
 *
 * 这份清单**故意是白名单**：多一个垫片就要多一个"为什么上游给不了类型"的理由，以及一条删除条件。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const TYPES = join(SRC, 'types');

/** 允许存在的垫片：路径 → 它为什么在（一句话，与文件头那句一致）。上游已补齐类型后保持空表。 */
const ALLOWED: Record<string, string> = {};

function declarationFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return declarationFiles(full);
    return entry.name.endsWith('.d.ts') ? [relative(TYPES, full)] : [];
  });
}

test('src/types/ 下的类型垫片是一份白名单：每个都要说清为什么在、什么时候能删，且上游补齐后必须移除', () => {
  const present = declarationFiles(TYPES).sort();
  assert.deepEqual(present, Object.keys(ALLOWED).sort(), `src/types/ 下的垫片变了，先登记理由与删除条件：\n${present.join('\n')}`);

  const repoRoot = join(SRC, '..');
  for (const file of present) {
    const pkgDir = file.replace(/\/index\.d\.ts$/, '');
    const pkgJson = join(repoRoot, 'node_modules', pkgDir, 'package.json');
    if (existsSync(pkgJson)) {
      const meta = JSON.parse(readFileSync(pkgJson, 'utf8')) as { types?: string; typings?: string };
      const declared = meta.types ?? meta.typings;
      if (declared) {
        assert.equal(
          existsSync(join(repoRoot, 'node_modules', pkgDir, declared)),
          false,
          `${file} 对应的上游包已提供 ${declared}，触发删除条件：请移除本地类型垫片与 ALLOWED 条目`,
        );
      }
    }
    const head = readFileSync(join(TYPES, file), 'utf8').slice(0, 2000);
    // 删除条件必须写在文件里：没有它，上游补齐之后没人知道这份东西可以删了。
    assert.match(head, /什么时候删掉/, `${file} 要写清"什么时候删掉"（上游补齐类型之后就该删）——${ALLOWED[file]}`);
    // 垫片是**纯声明**：不许 import（那会把一个不参与分层的模块拉进类型图），也不许在 `declare module` 块外
    // 写运行期语句（项层语句在这里没有意义，只会让人以为它是实现）。
    const stripped = head.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /^\s*import\s/m, `${file} 里不许 import：垫片只声明上游的导出`);
    for (const line of stripped.split('\n')) {
      if (!line.trim() || /^\s/.test(line)) continue; // 块内的成员都带缩进
      assert.match(line, /^declare module |^}$/, `${file} 的顶层只许有 declare module（实际：${line.trim().slice(0, 60)}）`);
    }
  }
});

test('垫片只服务类型检查：不进浏览器产物，也不进 npm 包', () => {
  // 客户端半的边界由"从 client.tsx 可达"决定（见 test/architecture.test.ts）：垫片不在那条 import 图里，
  // 所以这里只需钉住**构建入口没变**——构建只读 src/index.ts 与 src/client.tsx，`.d.ts` 进不了产物。
  const build = readFileSync(join(SRC, '..', 'build.mjs'), 'utf8');
  assert.match(build, /entryPoints: \['src\/index\.ts'\]/, '宿主半入口变了：垫片会不会被打进产物要重新确认');
  assert.match(build, /entryPoints: \['src\/client\.tsx'\]/, '客户端半入口变了：同上');

  const pkg = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as { files?: string[] };
  assert.deepEqual(pkg.files, ['lib', 'cordis.patch.yml', 'README.md', 'docs', 'skills', '!lib/*.map'], '发布清单变了：src/ 不该发出去（垫片是开发期的，不进包）');
});
