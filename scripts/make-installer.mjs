#!/usr/bin/env node
/**
 * 打「发给别人的安装包」。
 *
 * 产物（都在 `dist/`，不进版本库）：
 *
 * * `dsh-plugin-pro-tester-<版本>.tgz` —— npm 包本体（与 profile 里装的是同一份字节）；
 * * `dsh-plugin-pro-tester-<版本>-安装包.zip` —— 对方要拿的那一个：
 *   `<版本>/install.mjs`、`tar-reader.mjs`、`安装说明.md`、`packages/<tgz>`；
 * * `SHA256SUMS.txt` —— 上面两个文件的校验和。
 *
 * 为什么安装器要自己解包（而不是让对方跑 `dsh plugin add`）：桌面版发行里不一定有 `dsh` 命令；
 * npm 解 tgz 也不会登记 `dsh.profile.bundles`。这两步正是"装上了但界面没变化"的常见原因。
 * 安装器只用 Node 自带能力（zlib），三平台行为一致。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const DIR = join(ROOT, 'dist');
const FOLDER = `${pkg.name}-${VERSION}`;

/* ---------------------------------------------------------------- 纯 Node 的 zip 写入 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** MS-DOS 时间戳：zip 头里只有这一种时间格式。 */
function dosStamp(date = new Date()) {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** 最小 zip：deflate（压不动就 store）+ UTF-8 文件名标志（中文名在 Windows/macOS 都不乱码）。 */
function makeZip(entries) {
  const { time, date } = dosStamp();
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const deflated = deflateRawSync(entry.data, { level: 9 });
    const packed = deflated.length < entry.data.length ? deflated : entry.data;
    const method = deflated.length < entry.data.length ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt16LE(time, 12);
    record.writeUInt16LE(date, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(packed.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(0, 30);
    record.writeUInt16LE(0, 32);
    record.writeUInt16LE(0, 34);
    record.writeUInt16LE(0, 36);
    record.writeUInt32LE(0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);

    offset += local.length + name.length + packed.length;
  }
  const centralSize = central.reduce((total, chunk) => total + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...central, end]);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

console.log(`1/4 构建 ${pkg.name}@${VERSION}…`);
execFileSync('node', ['build.mjs'], { cwd: ROOT, stdio: 'inherit' });

const work = mkdtempSync(join(tmpdir(), 'pro-tester-dist-'));
const packed = join(work, 'pack');
mkdirSync(packed, { recursive: true });

console.log('2/4 打包 npm 包…');
execFileSync('npm', ['pack', '--pack-destination', packed, '--silent'], { cwd: ROOT, stdio: 'inherit' });
const tarball = readdirSync(packed).find((name) => name.endsWith('.tgz'));
if (!tarball) throw new Error(`npm pack 没有产出 tgz（${packed}）`);

mkdirSync(DIR, { recursive: true });
const distTarball = join(DIR, `${pkg.name}-${VERSION}.tgz`);
copyFileSync(join(packed, tarball), distTarball);

console.log('3/4 组装安装器目录…');
const stage = join(work, 'stage', FOLDER);
mkdirSync(join(stage, 'packages'), { recursive: true });
copyFileSync(join(ROOT, 'packaging', 'install.mjs'), join(stage, 'install.mjs'));
copyFileSync(join(ROOT, 'packaging', 'tar-reader.mjs'), join(stage, 'tar-reader.mjs'));
copyFileSync(join(ROOT, 'packaging', '安装说明.md'), join(stage, 'README.md'));
copyFileSync(join(packed, tarball), join(stage, 'packages', `${pkg.name}-${VERSION}.tgz`));

/** 说明文档里的版本号跟着构建走，免得发出去的包里写着上一版。 */
const guide = join(stage, 'README.md');
const rendered = readFileSync(guide, 'utf8').replaceAll('{{VERSION}}', VERSION);
writeFileSync(guide, rendered);
writeFileSync(join(DIR, '安装说明.md'), rendered);

console.log('4/4 打 zip…');
const zipPath = join(DIR, `${pkg.name}-${VERSION}-安装包.zip`);
const files = [
  'install.mjs', 'tar-reader.mjs', 'README.md',
  `packages/${pkg.name}-${VERSION}.tgz`,
].map((name) => ({ name: `${FOLDER}/${name}`, data: readFileSync(join(stage, name)) }));
writeFileSync(zipPath, makeZip(files));

const sums = [distTarball, zipPath].map((file) => `${sha256(file)}  ${file.slice(DIR.length + 1)}`);
writeFileSync(join(DIR, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);

rmSync(work, { recursive: true, force: true });
for (const file of [distTarball, zipPath]) console.log(`  ${file.slice(DIR.length + 1)}  ${(readFileSync(file).length / 1024 / 1024).toFixed(2)} MiB`);
console.log(`  SHA256SUMS.txt`);
console.log('完成：把「-安装包.zip」发给对方，解压后跑 node install.mjs。');

