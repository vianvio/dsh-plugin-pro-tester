// @purpose 统一套件治理 UI 与事实采集单测：覆盖 GovernancePanel 受管套件页签、CaseCard 徽章、NewRunForm 向导步骤 2 及 suiteFacts 缺陷/损坏基线告警
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/governance-ui-facts.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GovernancePanel } from '../../../src/pro-tester/panel/governance.js';
import { CaseCard } from '../../../src/pro-tester/panel/governance-cases.js';
import { NewRunForm } from '../../../src/pro-tester/panel/new-run-form.js';
import { suiteFacts } from '../../../src/pro-tester/analysis/facts/suite.js';
import { scanManagedSuite } from '../../../src/pro-tester/analysis/suite-scan.js';
import {
  applyScenarioRejection,
  formatCaseHeader,
  parseCaseHeader,
  stripScenarioHeaderLine,
} from '../../../src/pro-tester/domain/governance-cases.js';
import { scenarioCoverRefs, scenarioStats, type GovernanceSnapshot } from '../../../src/pro-tester/domain/governance.js';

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

test('多行 @scenario 解析/格式化/剥离、无效登记检出与面板徽章筛选', async (t) => {
  const header = formatCaseHeader({
    id: 'multi',
    kind: 'e2e',
    purpose: '共享模块',
    scenarioId: 'sc_1',
    scenarioIds: ['sc_1', 'sc_2', 'sc_1'],
  });
  assert.match(header, /\/\/ @scenario sc_1\n\/\/ @scenario sc_2\n/);
  const parsed = parseCaseHeader(`${header}// @scenario \n// @scenario sc_a sc_b\n// @scenario sc_x,sc_y\n// @scenarios note\n`);
  assert.equal(parsed.scenarioId, 'sc_1');
  assert.deepEqual(parsed.scenarioIds, ['sc_1', 'sc_2']);
  assert.deepEqual(parsed.invalidScenarios, ['（空）', 'sc_a sc_b', 'sc_x,sc_y']);
  assert.equal(parseCaseHeader('# @purpose py\n# @scenario sc_py\n# @scenario sc_py2\n').scenarioIds?.length, 2);

  const bodyWithLateComment = `${header}${Array.from({ length: 22 }, () => '// pad').join('\n')}\n// @scenario sc_1\n`;
  const stripped = stripScenarioHeaderLine(bodyWithLateComment, 'sc_1');
  assert.doesNotMatch(stripped.split('\n').slice(0, 20).join('\n'), /@scenario sc_1\b/);
  assert.match(stripped, /@scenario sc_2\b/);
  assert.match(stripped.split('\n').slice(20).join('\n'), /@scenario sc_1\b/, '超过 20 行头部的正文注释不应被剥离');

  // 缺 governance.json 时合法语法不误报无效；写入 governance.json 后立即识别未登记 id（验证缓存签名含 governance.json）
  const repo = mkdtempSync(join(tmpdir(), 'unit-multi-sc-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, '.pro-tester', 'cases', 'e2e'), { recursive: true });
  writeFileSync(
    join(repo, '.pro-tester', 'cases', 'e2e', 'both.test.ts'),
    "// @purpose 共享\n// @scenario sc_1\n// @scenario sc_2\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.ok(1); });\n",
  );
  writeFileSync(
    join(repo, '.pro-tester', 'cases', 'e2e', 'no-sc.test.ts'),
    "// @purpose 缺场景\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.ok(1); });\n",
  );
  const noGov = scanManagedSuite(repo);
  assert.equal(noGov.e2e, 2);
  assert.equal(noGov.missingHeaders, 0);
  assert.equal(noGov.missingScenarios, 1);
  assert.equal(noGov.invalidScenarios, 0);

  writeFileSync(join(repo, '.pro-tester', 'governance.json'), JSON.stringify({
    repo,
    scenarios: [{ id: 'sc_1', name: '场景一', steps: ['1'], status: 'confirmed', at: 1 }],
    cases: [],
    updatedAt: 1,
  }));
  const withGov = scanManagedSuite(repo);
  assert.equal(withGov.invalidScenarios, 1);
  assert.deepEqual(withGov.cases.find((c) => c.path.endsWith('/both.test.ts'))?.invalidScenarios, ['sc_2']);

  const facts = await suiteFacts.collect({ root: repo, repoRoot: repo, files: [] });
  assert.match(facts[0]!.output, /\[场景:sc_1、sc_2\]/);
  assert.match(facts[0]!.output, /\[无效场景:sc_2\]/);
  assert.match(facts[3]!.output, /缺 @scenario 1/);
  assert.match(facts[3]!.output, /无效 @scenario 1/);

  // 面板筛选与徽章展示多场景与缺/无效 @scenario
  const snapshot: GovernanceSnapshot = {
    repo,
    scenarios: [{ id: 'sc_1', name: '场景一', steps: ['1'], status: 'confirmed', at: 1 }],
    cases: [],
    suite: withGov,
    updatedAt: 1,
  };
  assert.deepEqual(scenarioCoverRefs(snapshot.scenarios[0]!, withGov.cases), ['.pro-tester/cases/e2e/both.test.ts']);
  assert.equal(scenarioStats(snapshot, withGov.cases).covered, 1);
  const html = renderToStaticMarkup(createElement(GovernancePanel, {
    call: async () => snapshot,
    state: snapshot,
    onStateChange: () => undefined,
    onReload: () => undefined,
    initialTab: 'cases',
    initialCaseFilter: 'issues',
  }));
  assert.match(html, /缺 @scenario 1/);
  assert.match(html, /无效 @scenario 1/);
  assert.match(html, /both\.test\.ts/);
  assert.match(html, /no-sc\.test\.ts/);
  assert.match(html, /场景一、sc_2/);

  // applyScenarioRejection：外部多场景条目只解绑不误删；同单场景重复台账均标记 dropped
  const state: GovernanceSnapshot = {
    repo,
    scenarios: [
      { id: 'sc_1', name: '一', steps: ['1'], status: 'confirmed', at: 1 },
      { id: 'sc_2', name: '二', steps: ['2'], status: 'confirmed', at: 1 },
    ],
    cases: [
      { id: 'ext_shared', kind: 'e2e', purpose: '外部共享', code: '', target: 'test/shared.test.ts', scenarioId: 'sc_1', scenarioIds: ['sc_1', 'sc_2'], status: 'kept', at: 1 },
      { id: 'dup_1', kind: 'e2e', purpose: '重复 1', code: '', target: '.pro-tester/cases/e2e/dup.test.ts', scenarioId: 'sc_1', status: 'kept', at: 1 },
      { id: 'dup_2', kind: 'e2e', purpose: '重复 2', code: '', target: '.pro-tester/cases/e2e/dup.test.ts', scenarioId: 'sc_1', status: 'kept', at: 1 },
    ],
    updatedAt: 1,
  };
  let seq = 0;
  const plan = applyScenarioRejection(state, 'sc_1', [], () => `d_${++seq}`, 2);
  assert.deepEqual(plan.unlinkFiles, [], '外部文件绝不加入磁盘改头列表');
  assert.deepEqual(plan.retainedCases, ['test/shared.test.ts']);
  assert.equal(state.cases.find((c) => c.id === 'ext_shared')?.status, 'kept');
  assert.equal(state.cases.find((c) => c.id === 'ext_shared')?.scenarioId, 'sc_2');
  assert.equal(state.cases.find((c) => c.id === 'ext_shared')?.scenarioIds, undefined);
  assert.equal(state.cases.find((c) => c.id === 'dup_1')?.status, 'dropped');
  assert.equal(state.cases.find((c) => c.id === 'dup_2')?.status, 'dropped');
});
