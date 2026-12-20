// @purpose 端到端场景 sc_install / sc_mx0ik7p1_4：离线安装器打包解包 → 构建产物 lib/index.js 宿主加载、卸载与重载 → 设置并发写盘/环境来源/表单渲染/损坏拒写与重启可追溯脱敏日志 → 源码入口 ProTesterView 层叠隔离与会话身份
// @scenario sc_mx0ik7p1_4
// @scenario sc_install
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/install-and-load.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import '../../../test/helpers/scratch.js';
import { fakeHost, invoker, loadBuiltHost } from '../../../test/helpers/built-host.js';
import { ProTesterView } from '../../../src/client.js';
import { SettingsForm } from '../../../src/pro-tester/panel/settings-form.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';

const installerUrl = new URL('../../../packaging/install.mjs', import.meta.url).href;
const builtHostHelperUrl = new URL('../../../test/helpers/built-host.ts', import.meta.url).href;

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

test('sc_mx0ik7p1_4：并发设置保存、环境来源与表单渲染、损坏拒写及重载/重启后脱敏日志可追溯', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('未构建 lib/index.js');

  const prevHome = process.env.MESH_PRO_TESTER_HOME;
  const prevReuse = process.env.DSH_PRO_TESTER_REUSE_CHILDREN;
  const home = mkdtempSync(join(tmpdir(), 'e2e-settings-diag-'));
  const configFile = join(home, 'config.json');
  const marker = `e2e-settings-${Date.now()}`;
  const syntheticPw = 'synthetic_pw_v18_998877';
  const syntheticBearer = 'sk-syntheticV18Token1234567890';
  process.env.MESH_PRO_TESTER_HOME = home;
  delete process.env.DSH_PRO_TESTER_REUSE_CHILDREN;

  const start = () => {
    const h = fakeHost();
    host.apply(h.ctx as never);
    assert.ok(h.registered.length >= 1, '应用后必须注册面板通道');
    return { ...h, call: invoker(h.registered[0]!) };
  };

  let a: ReturnType<typeof start> | undefined;
  let b: ReturnType<typeof start> | undefined;
  try {
    a = start();
    const saves = await Promise.all([
      a.call('pro-tester/settings-save', { key: 'autoRunCases', value: true }),
      a.call('pro-tester/settings-save', { key: 'reuseChildren', value: true }),
    ]);
    assert.ok(saves.every((res) => res.result.ok), '并发保存两个布尔开关必须全部成功');
    assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), { autoRunCases: true, reuseChildren: true });

    const invalid = await a.call('pro-tester/settings-save', { key: 'autoRunCases', value: 'yes' });
    assert.equal(invalid.result.ok, false, '非布尔值必须拒绝保存');
    assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), { autoRunCases: true, reuseChildren: true });

    const fileSnap = (await a.call('pro-tester/settings', {})).result.value;
    assert.equal(fileSnap.flags.find((f: { key: string }) => f.key === 'autoRunCases')?.source, 'file');
    assert.equal(fileSnap.flags.find((f: { key: string }) => f.key === 'reuseChildren')?.source, 'file');

    host.diag.warn('probe-settings', `${marker} password=${syntheticPw} Bearer ${syntheticBearer}`);
    const firstDiag = await a.call('pro-tester/diagnostics', {});
    assert.equal(firstDiag.result.ok, true);

    a.dispose();
    assert.equal(a.registered.length, 0, '卸载后路由必须清空');
    a = undefined;

    process.env.DSH_PRO_TESTER_REUSE_CHILDREN = '0';
    b = start();
    const envSnap = (await b.call('pro-tester/settings', {})).result.value;
    const autoFlag = envSnap.flags.find((f: { key: string }) => f.key === 'autoRunCases');
    const reuseFlag = envSnap.flags.find((f: { key: string }) => f.key === 'reuseChildren');
    assert.equal(autoFlag?.source, 'file');
    assert.equal(autoFlag?.value, true);
    assert.equal(reuseFlag?.source, 'env');
    assert.equal(reuseFlag?.value, false);

    const formHtml = renderToStaticMarkup(createElement(SettingsForm, { call: async () => envSnap, initial: envSnap }));
    assert.match(formHtml, /来源：环境变量/);
    assert.match(formHtml, /DSH_PRO_TESTER_REUSE_CHILDREN/);
    assert.match(formHtml, /查看宿主诊断日志/);

    const afterDiag = await b.call('pro-tester/diagnostics', {});
    assert.equal(afterDiag.result.ok, true);
    const logFile = String(afterDiag.result.value.logFile ?? '');
    assert.equal(resolve(logFile).startsWith(`${join(resolve(home), 'logs')}/`), true, '持久日志必须落在隔离 home/logs 下');
    assert.equal(existsSync(logFile), true, '持久 JSONL 日志文件必须已落盘');

    const jsonl = readFileSync(logFile, 'utf8');
    for (const content of [String(firstDiag.result.value.report), String(afterDiag.result.value.report), jsonl]) {
      assert.match(content, new RegExp(marker));
      assert.match(content, /password=<redacted>/);
      assert.match(content, /Bearer <redacted>/);
      assert.equal(content.includes(syntheticPw), false, '明文密码不得出现在报告或持久日志');
      assert.equal(content.includes(syntheticBearer), false, '明文 Bearer 令牌不得出现在报告或持久日志');
    }
    const line = jsonl.trim().split('\n').map((row) => JSON.parse(row) as { pid: number; level: string; scope: string; message: string; buildMarker: string })
      .find((row) => row.message.includes(marker));
    assert.ok(line, '持久 JSONL 必须包含本次诊断记录');
    assert.equal(line.pid, process.pid);
    assert.equal(line.level, 'warn');
    assert.equal(line.scope, 'probe-settings');
    assert.equal(typeof line.buildMarker, 'string');

    // 独立新进程重启验证：能读回磁盘 config.json（并受 env 覆盖）与上一进程的持久脱敏 JSONL。
    const childScript = `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      const { fakeHost, invoker, loadBuiltHost } = await import(process.env.PRO_TESTER_BUILT_HOST_URL);
      const host = await loadBuiltHost();
      assert.ok(host);
      const h = fakeHost();
      host.apply(h.ctx);
      try {
        const call = invoker(h.registered[0]);
        const snap = (await call('pro-tester/settings', {})).result.value;
        const autoFlag = snap.flags.find((f) => f.key === 'autoRunCases');
        const reuseFlag = snap.flags.find((f) => f.key === 'reuseChildren');
        assert.equal(autoFlag?.source, 'file');
        assert.equal(autoFlag?.value, true);
        assert.equal(reuseFlag?.source, 'env');
        assert.equal(reuseFlag?.value, false);
        const diagRes = (await call('pro-tester/diagnostics', {})).result.value;
        const raw = readFileSync(diagRes.logFile, 'utf8');
        const found = raw.trim().split('\\n').map((row) => JSON.parse(row)).find((row) => row.message.includes(process.env.PRO_TESTER_LOG_MARKER));
        assert.ok(found);
        assert.equal(found.pid, Number(process.env.PRO_TESTER_PARENT_PID));
        assert.match(found.message, /password=<redacted>/);
        assert.match(found.message, /Bearer <redacted>/);
        assert.equal(raw.includes(process.env.PRO_TESTER_PW_SECRET), false);
        assert.equal(raw.includes(process.env.PRO_TESTER_BEARER_SECRET), false);
      } finally {
        h.dispose();
      }
    `;
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childScript], {
      env: {
        ...process.env,
        MESH_PRO_TESTER_HOME: home,
        DSH_PRO_TESTER_REUSE_CHILDREN: '0',
        PRO_TESTER_BUILT_HOST_URL: builtHostHelperUrl,
        PRO_TESTER_LOG_MARKER: marker,
        PRO_TESTER_PARENT_PID: String(process.pid),
        PRO_TESTER_PW_SECRET: syntheticPw,
        PRO_TESTER_BEARER_SECRET: syntheticBearer,
      },
      stdio: 'pipe',
    });

    writeFileSync(configFile, '{bad');
    const rejected = await b.call('pro-tester/settings-save', { key: 'autoRunCases', value: false });
    assert.equal(rejected.result.ok, false, '配置文件损坏时必须拒绝覆写');
    assert.match(rejected.result.error?.message ?? '', /损坏.*拒绝覆写/);
    assert.equal(readFileSync(configFile, 'utf8'), '{bad');

    const degraded = await b.call('pro-tester/settings', {});
    assert.equal(degraded.result.ok, true, '配置文件损坏时读设置应降级返回而不是崩溃');
    assert.ok(
      host.diag.list().some((entry: { level: string; message: string }) => entry.level === 'warn' && entry.message.includes('开关文件读取异常')),
      '配置文件损坏时必须在诊断日志留下警告',
    );
  } finally {
    a?.dispose();
    b?.dispose();
    if (prevHome === undefined) delete process.env.MESH_PRO_TESTER_HOME;
    else process.env.MESH_PRO_TESTER_HOME = prevHome;
    if (prevReuse === undefined) delete process.env.DSH_PRO_TESTER_REUSE_CHILDREN;
    else process.env.DSH_PRO_TESTER_REUSE_CHILDREN = prevReuse;
    rmSync(home, { recursive: true, force: true });
  }
});

test('sc_install：源码入口 ProTesterView 建立独立层叠上下文且绑定当前会话', () => {
  for (const id of ['alpha', 'beta']) {
    const view = ProTesterView({ sessionId: id, session: () => ({ id: 'other' }), call: async () => null });
    assert.equal(view.props.style.isolation, 'isolate');
    assert.equal(view.props.style.overflow, 'hidden');
    assert.equal(view.props.children.key, id);
  }
  const fallbackView = ProTesterView({ session: () => ({ id: 'fallback' }), call: async () => null });
  assert.equal(fallbackView.props.children.key, 'fallback');
});
