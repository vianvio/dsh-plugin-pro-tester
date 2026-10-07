#!/usr/bin/env node
/**
 * 把当前构建装进 **Agent Mesh Desktop** 的 profile——桌面端不读这个仓库。
 *
 * 这就是那次"改好了但面板还是旧行为"的根因：App 读的是它自己 profile 里的副本
 * （`…/harness/profiles/desktop/node_modules/dsh-plugin-pro-tester`，由 `_plugins/*.tgz` 解出来）。
 * 仓库里 `npm run build` / `npm test` 只更新了这个仓库的 `lib/`，对 App 一行代码都没动。
 *
 * 所以装一次要四步：构建 → 打包 → 覆盖 profile 里的 tgz → 解到 node_modules。
 * 解完把 mtime **落成现在**：面板的「宿主半是旧代码」警告就是靠"产物比加载时新"判断的，
 * 而 npm 打出来的 tgz 里 mtime 是固定的 1985 年——不 touch 的话，换过包也看不出来。
 *
 * 用法：`npm run install:desktop`（可用 `DSH_DESKTOP_PROFILE` 指定别的 profile 目录）。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROFILE = process.env.DSH_DESKTOP_PROFILE ?? join(homedir(), 'Library/Application Support/Agent Mesh Desktop/harness/profiles/desktop');

const pkg = JSON.parse(execFileSync('node', ['-p', 'JSON.stringify(require("./package.json"))'], { cwd: ROOT, encoding: 'utf8' }));
const NAME = pkg.name;
const version = pkg.version;
const tarball = `${NAME}-${version}.tgz`;

if (!existsSync(PROFILE)) {
  console.error(`找不到桌面端的 profile：${PROFILE}\n（桌面端没装、或装在别处：用 DSH_DESKTOP_PROFILE 指过去。）`);
  process.exit(1);
}

console.log('1/4 构建两半产物…');
execFileSync('node', ['build.mjs'], { cwd: ROOT, stdio: 'inherit' });

console.log(`2/4 打包 ${tarball}…`);
rmSync(join(tmpdir(), tarball), { force: true });
execFileSync('npm', ['pack', '--pack-destination', tmpdir(), '--silent'], { cwd: ROOT, stdio: 'inherit' });
const packed = join(tmpdir(), tarball);

console.log(`3/4 覆盖 profile 里的 tgz…`);
mkdirSync(join(PROFILE, '_plugins'), { recursive: true });
cpSync(packed, join(PROFILE, '_plugins', tarball));

console.log('4/4 解到 node_modules（并把 mtime 落成现在）…');
const target = join(PROFILE, 'node_modules', NAME);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
// `-m` = 不保留归档里的 mtime（用解压时间）：面板靠 mtime 判"产物比宿主加载的新"。
execFileSync('tar', ['-xzmf', packed, '-C', target, '--strip-components=1'], { stdio: 'inherit' });
const now = new Date();
for (const file of ['lib/index.js', 'lib/client.js', 'package.json']) utimesSync(join(target, file), now, now);

/** 装完自检：两半的新代码真的在产物里（不然又会出现"装了个寂寞"）。 */
const read = (file) => execFileSync('node', ['-e', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(file)},'utf8'))`], { encoding: 'utf8' });
const has = (text, needle) => text.includes(needle) || text.includes([...needle].map((c) => (c.codePointAt(0) > 127 ? `\\u${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` : c)).join(''));
const marks = [
  ['宿主半', join(target, 'lib/index.js'), ['复核分批', 'verifyChecks']],
  ['客户端半', join(target, 'lib/client.js'), ['核验中', '宿主半是旧代码']],
];
for (const [half, file, needles] of marks) {
  const text = read(file);
  for (const needle of needles) {
    if (!has(text, needle)) {
      console.error(`自检失败：${half} 产物里没有「${needle}」（装进去的不是这次构建？）`);
      process.exit(1);
    }
  }
}
console.log(`\n已装到 ${target}`);
console.log(`产物：${statSync(join(target, 'lib/index.js')).size} B（index.js）· ${new Date(statSync(join(target, 'lib/index.js')).mtimeMs).toLocaleString()}`);
console.log('**重启 Agent Mesh Desktop 才生效**：宿主半是被 import 一次的普通模块，改了不重启还是老代码。');
