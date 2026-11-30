/**
 * 打包与安装器安全/功能单测：`packaging/tar-reader.mjs` + `packaging/install.mjs`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const tarReaderUrl = new URL('../packaging/tar-reader.mjs', import.meta.url).href;
const installerUrl = new URL('../packaging/install.mjs', import.meta.url).href;

async function loadPackaging() {
  const tar = (await import(tarReaderUrl)) as {
    readTarGz: (input: Buffer) => { path: string; type: string; data: Buffer; mode: number }[];
  };
  const inst = (await import(installerUrl)) as {
    validatePackageName: (name: string) => string;
    safeJoin: (base: string, rel: string) => string;
    locateProfile: (opts: { explicit?: string; profileName?: string }) => [string, string];
    runInstaller: (opts: { explicit?: string; packagesDir?: string; dryRun?: boolean; log?: (line: string) => void }) => {
      dryRun: boolean;
      packages: string[];
      unpacked?: { name: string }[];
    };
  };
  return { ...tar, ...inst };
}

function tarHeader(name: string, sizeOctal: string, type = '0'): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 'utf8');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(sizeOctal.padEnd(12, '\0').slice(0, 12), 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.write('        ', 148, 'ascii');
  header.write(type, 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i]!;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

function makeTgz(files: Record<string, string>, rawSizeOverride?: string): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const sizeField = rawSizeOverride ?? `${body.length.toString(8).padStart(11, '0')}\0`;
    chunks.push(tarHeader(name, sizeField));
    chunks.push(body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

test('tar-reader：正常解包并拦截非法八进制 size 与截断归档', async () => {
  const { readTarGz } = await loadPackaging();
  const entries = readTarGz(makeTgz({
    'package/package.json': '{"name":"demo","version":"1.0.0","main":"index.js"}\n',
    'package/index.js': 'export const ok = 1;\n',
  }));
  assert.equal(entries.length, 2);
  assert.equal(entries[1]!.path, 'package/index.js');
  assert.equal(entries[1]!.data.toString('utf8'), 'export const ok = 1;\n');

  assert.throws(() => readTarGz(makeTgz({ 'package/a.txt': 'hi' }, 'not-octal!!\0')), /尺寸字段损坏/);
  assert.throws(() => readTarGz(makeTgz({ 'package/a.txt': 'hi' }, '00000007777\0')), /被截断/);
});

test('install.mjs：包名/路径穿越校验与 dry-run / 实装流程', async () => {
  const { validatePackageName, safeJoin, locateProfile, runInstaller } = await loadPackaging();
  assert.equal(validatePackageName('dsh-plugin-pro-tester'), 'dsh-plugin-pro-tester');
  assert.equal(validatePackageName('@scope/pkg-1'), '@scope/pkg-1');
  for (const bad of ['../escape', '/abs/pkg', 'bad name', '@scope/../../x', '']) {
    assert.throws(() => validatePackageName(bad), /不合法|非法|不符合 npm 规范/);
  }
  assert.throws(() => safeJoin('/tmp/base', '../outside'), /越界/);

  const base = mkdtempSync(join(tmpdir(), 'installer-e2e-'));
  const profile = join(base, 'profile');
  const packagesDir = join(base, 'packages');
  mkdirSync(profile, { recursive: true });
  mkdirSync(packagesDir, { recursive: true });
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'test-profile', dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2));
  const tgz = join(packagesDir, 'dsh-plugin-demo-1.0.0.tgz');
  writeFileSync(tgz, makeTgz({
    'package/package.json': JSON.stringify({ name: 'dsh-plugin-demo', version: '1.0.0', main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
    'package/index.js': 'export const ok = true;\n',
    'package/cordis.patch.yml': 'plugins: {}\n',
  }));

  assert.equal(locateProfile({ explicit: profile })[1], profile);
  const dry = runInstaller({ explicit: profile, packagesDir, dryRun: true, log: () => undefined });
  assert.equal(dry.dryRun, true);
  assert.equal(existsSync(join(profile, 'node_modules', 'dsh-plugin-demo')), false, 'dry-run 不落盘');

  const real = runInstaller({ explicit: profile, packagesDir, log: () => undefined });
  assert.equal(real.unpacked?.length, 1);
  assert.equal(existsSync(join(profile, 'node_modules', 'dsh-plugin-demo', 'index.js')), true);
  const updated = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as { dsh: { profile: { bundles: string[] } } };
  assert.ok(updated.dsh.profile.bundles.includes('dsh-plugin-demo'));

  // 恶意包名与包内路径穿越必须在写盘/rmSync 前被拒绝
  const evilDir = join(base, 'evil-packages');
  mkdirSync(evilDir, { recursive: true });
  writeFileSync(join(evilDir, 'evil.tgz'), makeTgz({
    'package/package.json': JSON.stringify({ name: '../escape', version: '1.0.0', main: './index.js' }),
    'package/index.js': 'export {};\n',
  }));
  assert.throws(() => runInstaller({ explicit: profile, packagesDir: evilDir, log: () => undefined }), /非法|不合法/);

  const travDir = join(base, 'trav-packages');
  mkdirSync(travDir, { recursive: true });
  writeFileSync(join(travDir, 'trav.tgz'), makeTgz({
    'package/package.json': JSON.stringify({ name: 'demo-trav', version: '1.0.0', main: '../../outside.js' }),
    'package/index.js': 'export {};\n',
  }));
  assert.throws(() => runInstaller({ explicit: profile, packagesDir: travDir, log: () => undefined }), /越界/);
});
