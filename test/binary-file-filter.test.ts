/**
 * **二进制文件闸**：图片/字体/归档及含 NUL (`0x00`) 字节的文件不进事实作用域、也不被当文本源码读取。
 *
 * 真实事故（会话 3b0e3dce）：git 提交范围里包含两张内容相同的 `.png` 图片，旧实现：
 * 1. `scopesOfRun()` 对 git 目标只判 `isFile()`，把 `.png` / `.ttf` 全放进了 `FactScope.files`；
 * 2. `readSource()` 直接 `readFileSync(file, 'utf8')`，把 PNG 中的 `0x00` 解码成 JS 字符串里的 `\u0000`；
 * 3. `duplicateFacts` 的语句级克隆把含 11 个 `\u0000` 的二进制行拼进子代理提示词，导致下游走 `argv` 的
 *    runner 启动时直接报 `nul byte found in provided data`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collectFacts, languageCoverageFactsOf, renderFacts } from '../src/pro-tester/analysis/collect.js';
import { duplicateFacts } from '../src/pro-tester/analysis/facts/duplicates.js';
import { MAX_FILE_BYTES, isBinaryBuffer, isBinaryFile, isBinaryPath } from '../src/pro-tester/analysis/fs.js';
import { readSource } from '../src/pro-tester/analysis/reads.js';
import { strategyById } from '../src/pro-tester/analysis/registry.js';
import { scopesOfRun } from '../src/pro-tester/analysis/scope.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';

/** 构造模拟 PNG 字节：带 PNG 魔数和多行连续含 NUL 的二进制负载（复现真实克隆命中形状）。 */
function fakePngBytes(): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const line = Buffer.from('B\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\'\n', 'latin1');
  return Buffer.concat([header, ...Array.from({ length: 12 }, () => line)]);
}

test('二进制识别：按后缀与 NUL 字节嗅探都能命中，正常文本与缺失路径不误伤', () => {
  const root = mkdtempSync(join(tmpdir(), 'pro-tester-binary-'));
  const png = join(root, 'chart.png');
  const font = join(root, 'font.ttf');
  const unknownBin = join(root, 'blob.custom');
  const textTs = join(root, 'app.ts');
  const textYaml = join(root, 'taxonomy.yaml');

  writeFileSync(png, fakePngBytes());
  writeFileSync(font, Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x0f]));
  writeFileSync(unknownBin, Buffer.from('magic-header\x00binary-payload\n', 'latin1'));
  writeFileSync(textTs, 'export const answer = 42;\n', 'utf8');
  writeFileSync(textYaml, 'canonical: root\nkind: topic\n', 'utf8');

  assert.equal(isBinaryPath(png), true);
  assert.equal(isBinaryPath(font), true);
  assert.equal(isBinaryPath(textTs), false);
  assert.equal(isBinaryPath(textYaml), false);

  assert.equal(isBinaryBuffer(Buffer.from('abc\x00def', 'latin1')), true);
  assert.equal(isBinaryBuffer(Buffer.from('plain utf-8 中文\n', 'utf8')), false);

  assert.equal(isBinaryFile(png), true);
  assert.equal(isBinaryFile(font), true);
  assert.equal(isBinaryFile(unknownBin), true, '未知后缀但含 NUL 字节的文件也必须识别为二进制');
  assert.equal(isBinaryFile(textTs), false);
  assert.equal(isBinaryFile(textYaml), false);
  assert.equal(isBinaryFile(join(root, 'missing.custom')), false, '不存在的路径给 false');
  assert.equal(isBinaryFile(root), false, '目录不是二进制文件');
});

test('readSource：拒读二进制与任意位置含 NUL 的文件，同时保留超限与 ENOENT 语义', () => {
  const root = mkdtempSync(join(tmpdir(), 'pro-tester-read-bin-'));
  const png = join(root, 'a.png');
  const lateNul = join(root, 'late-nul.txt');
  const hugeDb = join(root, 'huge.db');
  const ok = join(root, 'ok.ts');

  writeFileSync(png, fakePngBytes());
  // NUL 出现在 8 KiB 嗅探窗口之后，第二道防线（整份 Buffer 检查）仍必须拦住。
  writeFileSync(lateNul, Buffer.concat([Buffer.alloc(10_000, 0x61), Buffer.from([0x00]), Buffer.from('tail\n')]));
  writeFileSync(hugeDb, '');
  truncateSync(hugeDb, MAX_FILE_BYTES + 1);
  writeFileSync(ok, 'export const ok = true;\n', 'utf8');

  const pngRes = readSource(png);
  assert.equal(pngRes.ok, false);
  assert.match(pngRes.ok === false ? pngRes.reason : '', /二进制/);

  const lateRes = readSource(lateNul);
  assert.equal(lateRes.ok, false);
  assert.match(lateRes.ok === false ? lateRes.reason : '', /NUL/);

  const hugeRes = readSource(hugeDb);
  assert.equal(hugeRes.ok, false);
  assert.match(hugeRes.ok === false ? hugeRes.reason : '', /20MB/, '超限体量闸必须优先于后缀检查');

  const missingPng = readSource(join(root, 'nope.png'));
  assert.equal(missingPng.ok, false);
  assert.match(missingPng.ok === false ? missingPng.reason : '', /ENOENT/, '不存在的 .png 应如实报 ENOENT');

  const okRes = readSource(ok);
  assert.deepEqual(okRes, { ok: true, text: 'export const ok = true;\n' });
});

test('scopesOfRun（git 目标）与 duplicates/languages/renderFacts：剔除 PNG/TTF 等二进制文件且绝不向提示词泄漏 NUL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pro-tester-scope-bin-'));
  mkdirSync(join(root, 'docs', 'assets'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });

  const pngA = 'docs/assets/ab_per_station_funnel.png';
  const pngB = 'docs/assets/final_figure1_zigzag_funnel.png';
  const font = 'docs/assets/font.ttf';
  const unknownBin = 'docs/assets/raw.hub';
  const tsFile = 'src/index.ts';
  const yamlFile = 'docs/taxonomy.yaml';

  const pngBytes = fakePngBytes();
  writeFileSync(join(root, pngA), pngBytes);
  writeFileSync(join(root, pngB), pngBytes);
  writeFileSync(join(root, font), Buffer.from([0x00, 0x01, 0x00, 0x00]));
  writeFileSync(join(root, unknownBin), Buffer.from('HUB\x00\x00\x01\n', 'latin1'));
  writeFileSync(join(root, tsFile), 'export const value = 1;\n', 'utf8');
  writeFileSync(join(root, yamlFile), 'canonical: a\nkind: b\n', 'utf8');

  const run = {
    ...EMPTY_RUN('run_bin', '提交记录：1 项', { repo: root, paths: [] }),
    scope: {
      repo: root,
      paths: [],
      targets: [
        {
          repo: root,
          name: 'medicine-rss',
          kind: 'branch' as const,
          ref: 'codex/conference-video-ingest',
          label: '分支改动',
          commits: [],
          files: [pngA, pngB, font, unknownBin, tsFile, yamlFile],
        },
      ],
    },
  };

  const scopes = scopesOfRun(run);
  assert.equal(scopes.length, 1);
  assert.deepEqual(
    scopes[0]!.files.map((file) => file.slice(root.length + 1)).sort(),
    [yamlFile, tsFile],
    'git 目标作用域只应保留文本/源码文件，二进制文件全部剔除',
  );

  // 语言覆盖统计不再把 .png / .ttf 当成“源文件语言”报出来。
  const langText = languageCoverageFactsOf(scopes).map((f) => f.output).join('\n');
  assert.doesNotMatch(langText, /\.png|\.ttf|\.hub/);

  // 即使有人绕过 scopesOfRun 直接把两张相同 PNG 塞给 duplicateFacts，readSource 第二道防线也绝不产出克隆或 NUL。
  const directDupFacts = await duplicateFacts.collect({
    root,
    repoRoot: root,
    files: [join(root, pngA), join(root, pngB), join(root, tsFile)],
  });
  const directCombined = directDupFacts.map((f) => `${f.command}\n${f.output}`).join('\n');
  assert.equal(directCombined.includes('\u0000'), false, 'duplicates 事实输出中绝不允许出现 NUL 字节');
  assert.doesNotMatch(directCombined, /ab_per_station_funnel\.png:558/, 'PNG 不能被当成语句级克隆行号报出');

  // 完整走一遍 duplication 策略采集 + 提示词渲染。
  const { facts, failed } = await collectFacts(strategyById('duplication')!, scopes);
  assert.equal(failed.length, 0);
  const rendered = renderFacts(facts);
  assert.equal(rendered.includes('\u0000'), false, '渲染后的事实提示词绝不能含 NUL 字节');

  // 防御性验证：就算外部命令事实本身携带 NUL，renderFacts 也会清洗掉。
  const sanitized = renderFacts([{ command: 'cmd\u0000arg', output: 'line1\u0000\u0000line2', exitCode: 0 }]);
  assert.equal(sanitized.includes('\u0000'), false);
  assert.match(sanitized, /line1\uFFFD\uFFFDline2/);
});
