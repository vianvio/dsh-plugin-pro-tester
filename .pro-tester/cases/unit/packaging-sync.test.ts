// @purpose 校验依赖清单、锁文件根 importer 的键和 specifier、内联说明、安装帮助与非法包名拦截
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/packaging-sync.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { TOOL_NAMES } from '../../../src/pro-tester/tools/index.js';

const installerUrl = new URL('../../../packaging/install.mjs', import.meta.url).href;

interface PackageManifest {
  engines?: { node?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  dsh?: { permissions?: string; client?: { inject?: string[] }; optionalCompanions?: string[] };
}

interface LockfileImporterEntry {
  specifier?: string;
}

interface LockfileDoc {
  importers?: {
    '.'?: {
      dependencies?: Record<string, LockfileImporterEntry>;
      devDependencies?: Record<string, LockfileImporterEntry>;
    };
  };
}

function assertLockfileRootSync(pkg: PackageManifest, doc: LockfileDoc): void {
  const root = doc?.importers?.['.'];
  assert.ok(root, 'pnpm-lock.yaml 缺少 importers["."]');
  const lockDeps = root.dependencies ?? {};
  const lockDevDeps = root.devDependencies ?? {};

  // pnpm v9 lockfile (autoInstallPeers: true) 将 dependencies 与 peerDependencies 写入 importers['.'].dependencies
  const expectedDeps: Record<string, string> = { ...(pkg.peerDependencies ?? {}), ...(pkg.dependencies ?? {}) };
  for (const [name, spec] of Object.entries(expectedDeps)) {
    assert.equal(Object.hasOwn(lockDeps, name), true, `pnpm-lock.yaml importers['.'].dependencies 缺少完整键 ${name}`);
    assert.equal(lockDeps[name]?.specifier, spec, `pnpm-lock.yaml 依赖 ${name} 的 specifier 与 package.json 不一致`);
  }
  assert.deepEqual(Object.keys(lockDeps).sort(), Object.keys(expectedDeps).sort(), 'pnpm-lock.yaml importers["."].dependencies 键集合与 package.json 不一致');

  const expectedDevDeps = pkg.devDependencies ?? {};
  for (const [name, spec] of Object.entries(expectedDevDeps)) {
    assert.equal(Object.hasOwn(lockDevDeps, name), true, `pnpm-lock.yaml importers['.'].devDependencies 缺少完整键 ${name}`);
    assert.equal(lockDevDeps[name]?.specifier, spec, `pnpm-lock.yaml 开发依赖 ${name} 的 specifier 与 package.json 不一致`);
  }
  assert.deepEqual(Object.keys(lockDevDeps).sort(), Object.keys(expectedDevDeps).sort(), 'pnpm-lock.yaml importers["."].devDependencies 键集合与 package.json 不一致');
}

test('package.json 不含 github: 协议硬依赖，且包含 engines.node、peerDependencies.react、dsh-atomic-write 与工具数对齐', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as PackageManifest;
  assert.equal(TOOL_NAMES.length, 9);
  assert.ok(pkg.dsh?.permissions?.includes('九个 tester_* 工具'), 'permissions 描述必须与实际注册工具数一致');
  for (const [dep, spec] of Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}), ...(pkg.peerDependencies ?? {}) })) {
    assert.doesNotMatch(spec, /^github:/, `依赖 ${dep} 禁止使用 github: 协议（npm 12 EALLOWGIT）`);
  }
  assert.ok(pkg.devDependencies?.['@deepseek-ai/dsh-atomic-write'], '必须声明 @deepseek-ai/dsh-atomic-write 消除幽灵依赖');
  assert.ok(pkg.peerDependencies?.react, '必须声明 peerDependencies.react');
  assert.ok(pkg.engines?.node, '必须声明 engines.node');
  assert.equal(pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-layout'), false, 'client.inject 不应残留已删 layout 服务');
  assert.ok(pkg.dsh?.optionalCompanions?.includes('dsh-plugin-status-bar'), '可选同伴插件应清晰声明');
});

test('pnpm-lock.yaml 根 importer 覆盖 package.json 的全部 peerDependencies 与 devDependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as PackageManifest;
  const lock = parseYaml(readFileSync(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8')) as LockfileDoc;
  assertLockfileRootSync(pkg, lock);

  // 回归：同前缀包名与 specifier 漂移均须被拒绝
  const prefixed = structuredClone(lock);
  const deps = prefixed.importers!['.']!.dependencies!;
  deps['@deepseek-ai/dsh-agent-old'] = deps['@deepseek-ai/dsh-agent']!;
  delete deps['@deepseek-ai/dsh-agent'];
  assert.throws(() => assertLockfileRootSync(pkg, prefixed), /缺少完整键 @deepseek-ai\/dsh-agent/);

  const drifted = structuredClone(lock);
  drifted.importers!['.']!.dependencies!['@deepseek-ai/cordis']!.specifier = '0.0.0-test';
  assert.throws(() => assertLockfileRootSync(pkg, drifted), /@deepseek-ai\/cordis 的 specifier/);
});

test('build.mjs 在 atomic-write 导入 dsh-error 时不再标注为零依赖', () => {
  const atomicWriteJs = readFileSync(new URL('../../../node_modules/@deepseek-ai/dsh-atomic-write/lib/index.js', import.meta.url), 'utf8');
  if (atomicWriteJs.includes('@deepseek-ai/dsh-error')) {
    const buildMjs = readFileSync(new URL('../../../build.mjs', import.meta.url), 'utf8');
    assert.equal(buildMjs.includes('它零依赖、147 行'), false, 'build.mjs 注释不应继续称 atomic-write 零依赖、147 行');
    assert.match(buildMjs, /@deepseek-ai\/dsh-error/);
  }
});

test('packaging/install.mjs 暴露合法性校验与离线帮助文本', async () => {
  const mod = (await import(installerUrl)) as { helpText: () => string; validatePackageName: (name: string) => string };
  assert.match(mod.helpText(), /--profile/);
  assert.throws(() => mod.validatePackageName('../bad'), /非法|不合法/);
});
