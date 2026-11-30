#!/usr/bin/env node
/**
 * 测试专家（dsh-plugin-pro-tester）离线安装器。
 *
 * 目标：**对方解压后跑一条 `node install.mjs` 就装好**，不需要 `dsh` 命令、不需要 npm / pnpm、
 * 不需要联网。它只做四件事：
 *
 * 1. 找到 DSH profile（`--profile` → `DSH_PROFILE_DIR` → `DSH_HOME/profiles/<名字>` → `~/.dsh/profiles/<名字>`）；
 * 2. 把 `packages/*.tgz` 复制进 `<profile>/_plugins/`；
 * 3. 解到 `<profile>/node_modules/<包名>/`，并把产物 mtime 落成现在（面板靠它判断"进程里是不是旧代码"）；
 * 4. 把依赖声明与 `dsh.profile.bundles` 指到新包（不做的后果：下次 pnpm install 静默换回旧代码）。
 *
 * 安全边界：只写目标 profile 的 `_plugins/`、`node_modules/<合法 npm 包名>/` 与 `package.json`；
 * 包名、包内路径与 `main` 入口均强制经 `validatePackageName` + `safeJoin` 边界校验，改清单前先备份。
 */
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTarGz } from './tar-reader.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OPTIONAL_COMPANIONS = ['dsh-plugin-status-bar'];
const NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

export function helpText() {
  return `测试专家（dsh-plugin-pro-tester）安装器

用法：
  node install.mjs                       # 装到 ~/.dsh/profiles/desktop
  node install.mjs --profile <目录>      # 指定 profile 目录
  node install.mjs --profile-name <名字> # 指定 profile 名字（默认 desktop）
  node install.mjs --dry-run             # 只看要做什么，不写任何文件

装完重启 DSH 才生效。`;
}

/** 校验 npm 包名：拒绝路径穿越、反斜杠、空名或非法作用域格式，防止 `rmSync` 越界删除目录。 */
export function validatePackageName(name) {
  if (typeof name !== 'string' || !name || name.length > 214) {
    throw new Error(`包名不合法：${JSON.stringify(name)}`);
  }
  if (name.includes('\\') || name.split('/').some((seg) => seg === '.' || seg === '..' || !seg)) {
    throw new Error(`包名含非法路径片段：${JSON.stringify(name)}`);
  }
  if (!NPM_PACKAGE_NAME_RE.test(name)) {
    throw new Error(`包名不符合 npm 规范：${JSON.stringify(name)}`);
  }
  return name;
}

/** 严格路径拼接：解析结果必须落在 `root` 目录内（含 `root` 本身仅在允许时），越界直接抛错。 */
export function safeJoin(root, relativePath, { allowRoot = false } = {}) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\0') || relativePath.includes('\\')) {
    throw new Error(`包内路径不合法：${JSON.stringify(relativePath)}`);
  }
  const rootResolved = resolve(root);
  const target = resolve(rootResolved, relativePath);
  const base = rootResolved + sep;
  if (target === rootResolved) {
    if (allowRoot) return target;
    throw new Error(`包内路径不能指向根目录本身：${relativePath}`);
  }
  if (!target.startsWith(base)) throw new Error(`包内路径越界：${relativePath}`);
  return target;
}

export function locateProfile({ explicit, profileName = 'desktop', env = process.env, home = homedir() } = {}) {
  const candidates = [];
  if (explicit) candidates.push(['--profile', resolve(explicit)]);
  if (env.DSH_PROFILE_DIR) candidates.push(['DSH_PROFILE_DIR', resolve(env.DSH_PROFILE_DIR)]);
  if (env.DSH_HOME) candidates.push(['DSH_HOME', join(resolve(env.DSH_HOME), 'profiles', profileName)]);
  candidates.push(['~/.dsh（DSH 默认 home）', join(home, '.dsh', 'profiles', profileName)]);

  const looksLikeProfile = (dir) => {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) return false;
    try {
      const json = JSON.parse(readFileSync(manifest, 'utf8'));
      const declared = Object.keys({ ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}) });
      return Boolean(json.dsh?.profile) || declared.some((name) => name.startsWith('dsh-')) || existsSync(join(dir, 'node_modules'));
    } catch {
      return false;
    }
  };

  if (explicit && !looksLikeProfile(resolve(explicit))) {
    throw new Error(`--profile 指的不是 DSH profile：${resolve(explicit)}（里面没有可读的 package.json）`);
  }
  const found = candidates.find(([, dir]) => looksLikeProfile(dir));
  if (!found) {
    const tried = candidates.map(([why, dir]) => `  · ${dir}  （${why}）`).join('\n');
    throw new Error(`找不到装着 DSH 的 profile。找过：\n${tried}\n请用 --profile <profile 目录> 指过去（例如 ~/.dsh/profiles/desktop）`);
  }
  return found;
}

/** 离线安装主流程（可供单测直接调用，不调用 `process.exit`）。 */
export function runInstaller(options = {}) {
  const packagesDir = options.packagesDir ?? join(HERE, 'packages');
  const dryRun = Boolean(options.dryRun);
  const log = options.log ?? ((line) => console.log(line));
  const [why, profileDir] = options.profileDir
    ? ['options.profileDir', resolve(options.profileDir)]
    : locateProfile({
        explicit: options.explicit,
        profileName: options.profileName ?? options.env?.DSH_PROFILE ?? process.env.DSH_PROFILE ?? 'desktop',
        env: options.env ?? process.env,
      });

  if (!existsSync(packagesDir)) throw new Error(`分发包不完整：缺少 ${packagesDir}（要连同 packages/ 一起解压）`);
  const tarballs = readdirSync(packagesDir).filter((name) => name.endsWith('.tgz')).sort();
  if (!tarballs.length) throw new Error(`分发包不完整：${packagesDir} 里没有 .tgz`);

  const packages = tarballs.map((file) => {
    const buffer = readFileSync(join(packagesDir, file));
    const entries = readTarGz(buffer).filter((entry) => entry.path.startsWith('package/'));
    const manifestEntry = entries.find((entry) => entry.path === 'package/package.json');
    if (!manifestEntry) throw new Error(`${file} 不是 npm 包（没有 package/package.json）`);
    const manifest = JSON.parse(manifestEntry.data.toString('utf8'));
    if (!manifest.name || !manifest.version) throw new Error(`${file} 的 package.json 缺少 name/version`);
    validatePackageName(manifest.name);
    // 预校验包内所有路径与 main 字段，任一非法路径在动磁盘前直接失败。
    const nodeModulesRoot = join(profileDir, 'node_modules');
    const target = safeJoin(nodeModulesRoot, manifest.name);
    for (const item of entries) {
      const rel = item.path.slice('package/'.length);
      if (rel) safeJoin(target, rel);
    }
    safeJoin(target, typeof manifest.main === 'string' ? manifest.main : 'index.js');
    return { file, buffer, entries, manifest };
  });

  log(`目标 profile：${profileDir}`);
  log(`      （${why}）`);
  for (const entry of packages) log(`  · ${entry.manifest.name}@${entry.manifest.version}  ←  ${entry.file}`);

  const manifestPath = join(profileDir, 'package.json');
  const originalText = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(originalText);
  const previous = { ...(manifest.dependencies ?? {}) };
  const previousBundles = [...(manifest.dsh?.profile?.bundles ?? [])];

  manifest.dependencies = { ...(manifest.dependencies ?? {}) };
  for (const entry of packages) manifest.dependencies[entry.manifest.name] = `file:./_plugins/${entry.file}`;
  manifest.dsh = manifest.dsh ?? {};
  manifest.dsh.profile = { ...(manifest.dsh.profile ?? {}) };
  const bundles = new Set(manifest.dsh.profile.bundles ?? []);
  const addedBundles = [];
  for (const entry of packages) {
    if (!bundles.has(entry.manifest.name)) addedBundles.push(entry.manifest.name);
    bundles.add(entry.manifest.name);
  }

  const companionNotes = [];
  for (const name of OPTIONAL_COMPANIONS) {
    if (packages.some((entry) => entry.manifest.name === name)) continue;
    if (!existsSync(join(profileDir, 'node_modules', name))) continue;
    if (!bundles.has(name)) { bundles.add(name); addedBundles.push(name); companionNotes.push(`已把已安装的 ${name} 补进 bundles`); }
  }
  manifest.dsh.profile.bundles = [...bundles];

  const dependencyChanges = Object.entries(manifest.dependencies)
    .filter(([name, spec]) => previous[name] !== spec)
    .map(([name, spec]) => `${name}: ${previous[name] ?? '（无）'} → ${spec}`);

  log(`依赖声明：${dependencyChanges.length ? '' : '无需改动'}`);
  for (const line of dependencyChanges) log(`  · ${line}`);
  log(`bundles：${addedBundles.length ? `新增 ${addedBundles.join('、')}` : '无需改动'}`);
  for (const line of companionNotes) log(`  · ${line}`);

  if (dryRun) {
    log('\n--dry-run：以上是计划，没有写任何文件。');
    return { profileDir, dryRun: true, packages: packages.map((p) => p.manifest.name), addedBundles, dependencyChanges };
  }

  const pluginsDir = join(profileDir, '_plugins');
  mkdirSync(pluginsDir, { recursive: true });
  const nodeModulesRoot = join(profileDir, 'node_modules');
  mkdirSync(nodeModulesRoot, { recursive: true });

  const stamp = new Date();
  const unpacked = [];
  for (const entry of packages) {
    const { manifest: meta } = entry;
    validatePackageName(meta.name);
    const target = safeJoin(nodeModulesRoot, meta.name);

    copyFileSync(join(packagesDir, entry.file), join(pluginsDir, entry.file));
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });

    let files = 0;
    for (const item of entry.entries) {
      const rel = item.path.slice('package/'.length);
      if (!rel) continue;
      const out = safeJoin(target, rel);
      if (item.type === 'dir') { mkdirSync(out, { recursive: true }); continue; }
      if (item.type !== 'file') continue;
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, item.data, { mode: item.mode || 0o644 });
      files += 1;
    }

    for (const name of ['package.json', 'lib/index.js', 'lib/client.js', 'index.js', 'client.js']) {
      const file = safeJoin(target, name);
      if (existsSync(file)) utimesSync(file, stamp, stamp);
    }

    const mainRel = typeof meta.main === 'string' ? meta.main : 'index.js';
    const main = safeJoin(target, mainRel);
    if (!existsSync(main)) throw new Error(`${meta.name} 解包后找不到入口 ${mainRel}（包不完整）`);
    log(`已解包 ${meta.name}：${files} 个文件，${statSync(main).size} B 入口（${mainRel}）`);
    unpacked.push({ name: meta.name, files, main });
  }

  const backup = `${manifestPath}.bak-${Date.now()}`;
  writeFileSync(backup, originalText);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  log(`profile 清单已更新（备份：${basename(backup)}）`);

  if (!previousBundles.length) {
    log('注意：这个 profile 的 package.json 原本没有 dsh.profile.bundles；已补上。若 DSH 版本较老不认它，请手动登记这两个包。');
  }

  log(`\n装好了。重启 DSH 后生效（宿主半只加载一次，不重启还是旧代码）。`);
  log(`确认：对话区「对话 / 轨迹」那一行出现「测试专家」。`);
  return { profileDir, dryRun: false, packages: packages.map((p) => p.manifest.name), addedBundles, dependencyChanges, backup, unpacked };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const hasFlag = (name) => argv.includes(name);
  const flagValue = (name) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
  if (hasFlag('--help') || hasFlag('-h')) {
    console.log(helpText());
    process.exit(0);
  }
  try {
    runInstaller({
      dryRun: hasFlag('--dry-run'),
      profileName: flagValue('--profile-name') ?? process.env.DSH_PROFILE ?? 'desktop',
      explicit: flagValue('--profile'),
    });
  } catch (error) {
    console.error(`安装失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
