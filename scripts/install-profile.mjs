#!/usr/bin/env node
/**
 * 把当前构建装进 **DSH profile**——DSH 读的是 profile 里的副本，不是这个仓库。
 *
 * ## 为什么会有这个脚本（真事故）
 *
 * 一、**"改好了但界面还是旧行为"**：App 读的是它 profile 里的副本
 * （`<profile>/node_modules/dsh-plugin-pro-tester`，由 `_plugins/*.tgz` 解出来），仓库里
 * `npm run build` / `npm test` 只更新 `lib/`，对 App 一行代码都没动。
 *
 * 二、**装错 profile**（2026-10-13 真踩）：DSH 实际读 `~/.dsh/profiles/desktop`，而这个脚本曾经写死
 * `~/Library/Application Support/Agent Mesh Desktop/harness/profiles/desktop`——那是**另一个已经卸载的
 * App**（Agent Mesh Desktop）留下的孤儿数据目录（2.5 GB，其中 harness 1.5 GB）。于是安装"成功"、
 * 自检"通过"、重启之后界面仍然是老行为：报告交付改成"落盘 + 回执"之后，面板投出来的工单里还是旧措辞。
 * **装到哪个目录必须由现场判定，不能写死**；也别再拿一个已经不在的 App 当默认值。
 *
 * 三、**`_plugins/<旧版本号>.tgz` 这个陷阱**：npm 打出来的包名带当前版本，而 profile 的
 * `package.json` 里声明的是**当初装的那个文件名**。只覆盖 tgz、不改声明，就会出现"装着的哪份"与
 * "声明指的哪份"长期不一致（本机实测：声明 `0.1.0.tgz`，而它的字节其实是 0.1.1 的构建，sha256 与
 * dist 里那份一致），下一次 `pnpm install` 静默换回旧代码。所以这里**同时更新依赖声明**。
 *
 * 所以装一次五步：构建 → 打包 → 覆盖 `<profile>/_plugins/<当前版本>.tgz` → 解到 node_modules 并把
 * mtime 落成现在 → **核对产物里有这次构建的标记**。
 * mtime 是必须的：面板的「宿主半是旧代码」警告靠"产物比加载时新"判断，而 npm 打的 tgz 里 mtime 固定 1985 年。
 *
 * 用法：`npm run install:profile`。profile 的判定顺序：
 * `DSH_PROFILE_DIR` → `$DSH_HOME/profiles/<名字>` → `~/.dsh/profiles/<名字>`（DSH 的默认 home）。
 * 名字默认 `desktop`（`DSH_PROFILE` 可覆盖）。**没有"旧目录兜底"**：猜错一个目录的代价是这一整轮
 * 修复对界面零生效，而且看起来一切正常——它比"直接报错说找不到 profile"贵得多。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const NAME = pkg.name;
const version = pkg.version;
const tarball = `${NAME}-${version}.tgz`;
const profileName = process.env.DSH_PROFILE ?? 'desktop';

/** 候选 profile 目录，按"最可能是 App 在用的"排序。 */
function candidates() {
  const out = [];
  if (process.env.DSH_PROFILE_DIR) out.push(['DSH_PROFILE_DIR', process.env.DSH_PROFILE_DIR]);
  if (process.env.DSH_HOME) out.push(['DSH_HOME', join(process.env.DSH_HOME, 'profiles', profileName)]);
  out.push(['~/.dsh（DSH 的默认 home）', join(homedir(), '.dsh/profiles', profileName)]);
  return out;
}

/**
 * 判定这个目录是不是**装着这个插件**的 profile：必须有 `package.json`，且它声明的依赖里有我们
 * （或已经解出了 `node_modules/<名字>`）。只看目录存在会把"另一个插件的 profile"也认下来。
 */
function looksLikeProfile(dir) {
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) return false;
  try {
    const json = JSON.parse(readFileSync(manifest, 'utf8'));
    const declared = Object.keys({ ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}) });
    return declared.includes(NAME) || existsSync(join(dir, 'node_modules', NAME));
  } catch {
    return false;
  }
}

const found = candidates().find(([, dir]) => looksLikeProfile(dir));
if (!found) {
  console.error(`找不到装着 ${NAME} 的 profile。找过：`);
  for (const [why, dir] of candidates()) console.error(`  · ${dir}  （${why}）`);
  console.error('用 DSH_DESKTOP_PROFILE=<profile 目录> 指过去。');
  process.exit(1);
}
const [why, PROFILE] = found;
console.log(`0/5 目标 profile：${PROFILE}\n      （${why}）`);

console.log('1/5 构建两半产物…');
execFileSync('node', ['build.mjs'], { cwd: ROOT, stdio: 'inherit' });

console.log(`2/5 打包 ${tarball}…`);
rmSync(join(tmpdir(), tarball), { force: true });
execFileSync('npm', ['pack', '--pack-destination', tmpdir(), '--silent'], { cwd: ROOT, stdio: 'inherit' });
const packed = join(tmpdir(), tarball);

console.log(`3/5 覆盖 <profile>/_plugins/${tarball}…`);
const plugins = join(PROFILE, '_plugins');
mkdirSync(plugins, { recursive: true });
cpSync(packed, join(plugins, tarball));

console.log('4/5 解到 node_modules（并把 mtime 落成现在）…');
const target = join(PROFILE, 'node_modules', NAME);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
// `-m` = 不保留归档里的 mtime（用解压时间）：面板靠 mtime 判"产物比宿主加载的新"。
execFileSync('tar', ['-xzmf', packed, '-C', target, '--strip-components=1'], { stdio: 'inherit' });
const now = new Date();
for (const file of ['lib/index.js', 'lib/client.js', 'package.json']) utimesSync(join(target, file), now, now);

/**
 * 5) **依赖声明也要指到新包**。不做的后果：下一次 `pnpm install` 按旧声明把旧代码解回来，
 * 而界面看不出任何变化（真事故的形状）。指向相对 `_plugins/` 的写法与这个 profile 里其它插件一致。
 */
const manifestPath = join(PROFILE, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const previous = manifest.dependencies?.[NAME];
manifest.dependencies = { ...(manifest.dependencies ?? {}), [NAME]: `file:./_plugins/${tarball}` };
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
if (previous && previous !== manifest.dependencies[NAME]) console.log(`5/5 依赖声明：${previous} → ${manifest.dependencies[NAME]}`);
else console.log(`5/5 依赖声明：${manifest.dependencies[NAME]}`);

/**
 * 6) **同伴插件也要在**（`package.json` 的 `dependencies` 里声明了它们）。
 *
 * 为什么这一段必须存在：我们打的是 tgz，profile 那边是"解包 + 声明 file: 依赖"，
 * **npm 的依赖不会被自动装上**——同伴插件（状态条容器 `dsh-plugin-status-bar`）如果只写在我们的
 * package.json 里，装完就会出现"段注册了但没有容器"（插件本身不报错，界面少一块，最难查的那种）。
 *
 * 只**核对与提醒**，不替用户装：装什么、从哪装（本机 link / tgz / 仓库）是使用方的选择，
 * 一个安装脚本不该偷偷往 profile 里塞第三个包。缺了就打印该做什么，让"少一块"这件事在装的时候
 * 就看得见，而不是等用户在界面上找不到。
 */
const companions = Object.keys(pkg.dependencies ?? {});
const missing = companions.filter((name) => {
  const declared = manifest.dependencies?.[name];
  const bundled = (manifest.dsh?.profile?.bundles ?? []).includes(name);
  const unpacked = existsSync(join(PROFILE, 'node_modules', name));
  return !(declared && bundled && unpacked);
});
if (missing.length) {
  console.log(`6/6 同伴插件：**缺 ${missing.join('、')}**——我们的段会注册不上去（界面少一块，不报错）。`);
  console.log(`     装法（与安装说明里那条一致）：在 profile 目录里加依赖并 pnpm install，例如`);
  console.log(`       "dependencies": { "${missing[0]}": "file:./_plugins/${missing[0]}-<版本>.tgz" },`);
  console.log(`       "dsh": { "profile": { "bundles": [ …, "${missing[0]}" ] } }`);
} else {
  console.log(`6/6 同伴插件：${companions.join('、') || '（无）'} 都在 profile 里`);
}

/**
 * 陈旧包提醒：`_plugins/` 里同名的旧版本文件留着，下一次"按文件名猜"就会解错包——本机踩过
 * （声明 `0.1.0.tgz`，而那份的字节其实是 0.1.1 的构建，sha256 与 dist 里那份一致）。
 * 只提醒不动手：删别人的文件不是这个脚本该干的事。
 */
const stale = (() => { try { return readdirSync(plugins).filter((entry) => entry.startsWith(`${NAME}-`) && entry.endsWith('.tgz') && entry !== tarball); } catch { return []; } })();
if (stale.length) console.log(`     注意：_plugins/ 里还有旧包 ${stale.join('、')}（别再被文件名骗一次，可以自行删掉）`);

/** 装完自检：产物里必须有这次构建的标记（不然又会出现"装了个寂寞"）。 */
const text = readFileSync(join(target, 'lib/index.js'), 'utf8');
const client = readFileSync(join(target, 'lib/client.js'), 'utf8');
const has = (haystack, needle) =>
  haystack.includes(needle) || haystack.includes([...needle].map((c) => (c.codePointAt(0) > 127 ? `\\u${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` : c)).join(''));
const failed = [];
// 标记跟着**行为**走：这些字符串只有在对应功能真的进了产物时才会出现。
const checks = [
  // 标记跟着**行为**走：这几句只有在对应功能真的进了产物时才会出现。
  ['报告交付：工单只给条数 + 路径', text, ['想细报告', '报告没能落盘，工单没投']],
  ['报告落点：范围根不存在就不写', text, ['范围根指错了地方']],
  ['校验分批', text, ['复核分批', 'verifyChecks']],
  ['客户端半', client, ['核验中', '宿主半是旧代码']],
];
for (const [what, haystack, needles] of checks) for (const needle of needles) if (!has(haystack, needle)) failed.push(`${what}：产物里没有「${needle}」`);
if (failed.length) {
  console.error(`自检失败（装进去的不是这次构建）：\n  · ${failed.join('\n  · ')}`);
  process.exit(1);
}
console.log(`\n已装到 ${target}`);
console.log(`产物：${statSync(join(target, 'lib/index.js')).size} B（index.js）· ${new Date(statSync(join(target, 'lib/index.js')).mtimeMs).toLocaleString()}`);
console.log('**重启 DSH 才生效**：宿主半是被 import 一次的普通模块，改了不重启还是老代码（客户端半由 HMR 接住）。');
