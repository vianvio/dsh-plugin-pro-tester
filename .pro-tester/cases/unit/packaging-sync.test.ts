// @purpose 打包与依赖契约同步单测：校验 package.json 无未钉版本 github: 依赖、pnpm-lock.yaml 与声明同步、安装脚本同伴插件提示完整（整合原打包同步碎片）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/packaging-sync.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { TOOL_NAMES } from '../../../src/pro-tester/tools/index.js';

const installerUrl = new URL('../../../packaging/install.mjs', import.meta.url).href;

test('package.json 不含 github: 协议硬依赖，且包含 engines.node、peerDependencies.react、dsh-atomic-write 与工具数对齐', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
    version: string;
    engines?: { node?: string };
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    dsh?: { version?: string; permissions?: string; client?: { inject?: string[] }; optionalCompanions?: string[] };
  };
  assert.equal(pkg.version, pkg.dsh?.version, 'package.json version 与 dsh.version 必须一致');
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
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const lock = readFileSync(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8');
  const rootSection = lock.split('\npackages:\n')[0] ?? '';
  for (const name of [...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]) {
    assert.ok(rootSection.includes(name), `pnpm-lock.yaml 根 importer 缺少 ${name}`);
  }
});

test('packaging/install.mjs 暴露合法性校验与离线帮助文本', async () => {
  const mod = (await import(installerUrl)) as { helpText: () => string; validatePackageName: (name: string) => string };
  assert.match(mod.helpText(), /--profile/);
  assert.equal(mod.validatePackageName('dsh-plugin-pro-tester'), 'dsh-plugin-pro-tester');
  assert.throws(() => mod.validatePackageName('../bad'), /非法|不合法/);
});
