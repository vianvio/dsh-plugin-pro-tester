// @purpose 统一套件治理 UI 与事实采集单测：覆盖 GovernancePanel 受管套件页签、CaseCard 徽章、NewRunForm 向导步骤 2 及 suiteFacts 缺陷/损坏基线告警
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/governance-ui-facts.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GovernancePanel } from '../../../src/pro-tester/panel/governance.js';
import { CaseCard } from '../../../src/pro-tester/panel/governance-cases.js';
import { NewRunForm } from '../../../src/pro-tester/panel/new-run-form.js';
import { suiteFacts } from '../../../src/pro-tester/analysis/facts/suite.js';
import { scanManagedSuite } from '../../../src/pro-tester/analysis/suite-scan.js';
import type { GovernanceSnapshot } from '../../../src/pro-tester/domain/governance.js';

test('GovernancePanel 受控受管套件页签与 CaseCard 徽章完整渲染', () => {
  const snapshot: GovernanceSnapshot = {
    repo: '/tmp/repo',
    scenarios: [{ id: 'sc_1', name: '下单支付', steps: ['下单', '支付'], status: 'confirmed', at: 1 }],
    cases: [],
    suite: {
      cases: [
        {
          path: '.pro-tester/cases/e2e/pay.test.ts',
          kind: 'e2e',
          purpose: '验证下单支付主链路',
          missingHeader: false,
          scenarioId: 'sc_1',
          command: "node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/pay.test.ts'",
          lines: 95,
          tests: 3,
          asserts: 8,
          modules: ['src/pay.ts'],
          fragment: false,
          zeroAsserts: false,
        },
      ],
      e2e: 1,
      unit: 0,
      missingHeaders: 0,
      zeroAsserts: 0,
      fragments: 0,
      strayFiles: [],
      overlaps: [],
    },
    updatedAt: 1,
  };
  const html = renderToStaticMarkup(createElement(GovernancePanel, {
    call: async () => snapshot,
    state: snapshot,
    onStateChange: () => undefined,
    onReload: () => undefined,
    initialTab: 'cases',
  }));
  assert.match(html, /pay\.test\.ts/);
  assert.match(html, /验证下单支付主链路/);

  const cardHtml = renderToStaticMarkup(createElement(CaseCard, { item: snapshot.suite!.cases[0]!, scenarioName: '下单支付' }));
  assert.match(cardHtml, /下单支付/);
  assert.match(cardHtml, /3 用例 · 8 断言/);
});

test('NewRunForm 治理模式与步骤 2 方向配置渲染正常', () => {
  const step2 = renderToStaticMarkup(createElement(NewRunForm, {
    call: async () => ({}),
    mode: 'governance',
    onMode: () => undefined,
    description: '合并重复测试',
    onDescription: () => undefined,
    directions: ['suite-consolidate', 'suite-coverage', 'suite-hygiene'],
    onToggleDirection: () => undefined,
    onSelectPreset: () => undefined,
    repos: [],
    reposError: '',
    loadingRepos: false,
    onLoadRepos: () => undefined,
    selections: [],
    onToggle: () => undefined,
    onSelectNone: () => undefined,
    initialStep: 1,
    busy: false,
    onCreate: async () => undefined,
  }));
  assert.match(step2, /步骤 2 \/ 2/);
  assert.match(step2, /已选 3 个分析方向/);
});

test('scanManagedSuite 与 suiteFacts 检出未分区文件、疑似弱断言、野生残留与损坏配置告警', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'unit-suite-facts-'));
  mkdirSync(join(repo, '.pro-tester', 'cases'), { recursive: true });
  writeFileSync(join(repo, '.pro-tester', 'cases', 'flat-weak.test.ts'), "import { readFileSync } from 'node:fs';\nimport assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('regex only', () => { assert.match(readFileSync('a','utf8'), /foo/); });\n");
  writeFileSync(join(repo, '.pro-tester', 'governance.json'), '{broken');
  writeFileSync(join(repo, '.pro-tester', 'config.json'), '{broken');
  writeFileSync(join(repo, '.pro-tester', 'stray.mjs'), '// wild\n');

  const scan = scanManagedSuite(repo);
  assert.equal(scan.misplaced, 1, '平铺在 cases/ 根下的文件应标为未分区');
  assert.equal(scan.weakAsserts, 1, '纯读源码正则断言应标为疑似弱断言');
  assert.equal(scan.strayFiles.length, 1);

  const facts = await suiteFacts.collect({ root: repo, repoRoot: repo, files: [] });
  assert.match(facts[1]!.output, /governance\.json 解析失败/);
  assert.match(facts[1]!.output, /config\.json 解析失败/);
  assert.match(facts[3]!.output, /疑似弱断言 1/);
  assert.match(facts[3]!.output, /未分区 1/);
});
