// @purpose 端到端场景 sc_install：离线安装器打包解包 → 构建产物 lib/index.js 宿主加载、设置读写、面板 RPC 通信与卸载全清理
// @scenario sc_install
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/install-and-load.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import '../../../test/helpers/scratch.js';
import { fakeHost, invoker, loadBuiltHost } from '../../../test/helpers/built-host.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';

const installerUrl = new URL('../../../packaging/install.mjs', import.meta.url).href;

function makeMiniTgz(pkgJson: Record<string, unknown>): Buffer {
  const files: Record<string, string> = {
    'package/package.json': `${JSON.stringify(pkgJson, null, 2)}\n`,
    'package/lib/index.js': 'export const apply = () => {};\n',
    'package/lib/client.js': 'window.__ModuleLoader__ && 1;\n',
    'package/cordis.patch.yml': 'plugins: {}\n',
  };
  const chunks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const hdr = Buffer.alloc(512, 0);
    hdr.write(name, 0, 'utf8');
    hdr.write('0000644\0', 100, 'ascii');
    hdr.write('0000000\0', 108, 'ascii');
    hdr.write('0000000\0', 116, 'ascii');
    hdr.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    hdr.write('00000000000\0', 136, 'ascii');
    hdr.write('        ', 148, 'ascii');
    hdr.write('0', 156, 'ascii');
    hdr.write('ustar\0', 257, 'ascii');
    hdr.write('00', 263, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i]!;
    hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    chunks.push(hdr, body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

test('sc_install：离线安装器写入 profile 并校验 bundles 与备份文件', async () => {
  const { runInstaller } = (await import(installerUrl)) as {
    runInstaller: (opts: Record<string, unknown>) => { unpacked: { name: string }[]; backup: string };
  };
  const root = mkdtempSync(join(tmpdir(), 'e2e-install-'));
  const profile = join(root, 'profile');
  const pkgs = join(root, 'packages');
  mkdirSync(profile, { recursive: true });
  mkdirSync(pkgs, { recursive: true });
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'desktop', dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2));
  writeFileSync(join(pkgs, 'dsh-plugin-pro-tester-0.3.0.tgz'), makeMiniTgz({
    name: 'dsh-plugin-pro-tester',
    version: '0.3.0',
    main: './lib/index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));

  const out = runInstaller({ explicit: profile, packagesDir: pkgs, log: () => undefined });
  assert.equal(out.unpacked.length, 1);
  assert.equal(existsSync(out.backup), true, '改写 profile 清单前必须留备份');
  const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as { dsh: { profile: { bundles: string[] } } };
  assert.ok(manifest.dsh.profile.bundles.includes('dsh-plugin-pro-tester'));
});

test('sc_install：构建产物宿主半 apply → 设置读写 → 诊断端点 → 卸载路由清理', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('未构建 lib/index.js');
  const built = fakeHost();
  host.apply(built.ctx as never);
  assert.equal(built.tools.length, 9);
  assert.equal(built.skills.length, 1);
  assert.ok(built.registered.length >= 1);

  const invoke = invoker(built.registered[0]!);
  const settings = await invoke('pro-tester/settings', {});
  assert.equal(settings.result.ok, true);
  assert.ok(Array.isArray(settings.result.value.flags));
  const saved = await invoke('pro-tester/settings-save', { key: 'autoRunCases', value: true });
  assert.equal(saved.result.ok, true);
  const diag = await invoke('pro-tester/diagnostics', {});
  assert.equal(diag.result.ok, true);
  assert.match(diag.result.value.report, /诊断报告/);

  built.dispose();
  assert.equal(built.registered.length, 0, '卸载后路由必须清空');
});

test('sc_install：旧端点 pro-tester/govern 返回明确升级迁移提示', async () => {
  const store = new RunStore(scratchPath(`e2e-govern-dep-${Date.now()}.json`));
  const reply = await handlePanelEndpoint('pro-tester/govern', {}, { storeFor: () => store, log: () => undefined } as never);
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /pro-tester\/new.*governance/);
});
