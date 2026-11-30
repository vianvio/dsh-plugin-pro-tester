/**
 * 方案 B 单入口渲染测试：
 * - 取消顶栏「探测 / 测试方案治理」双能力切换；
 * - 统一入口含顶栏「场景与套件基线」抽屉、新建测试中的「治理测试套件」模式；
 * - 场景卡片与顶部覆盖率读同一份 `isScenarioCovered` / `scenarioCoverRefs` 判据（彻底消除顶部 100%、卡片标缺口）；
 * - 实时展示 `.pro-tester/cases/` 磁盘盘点、重复候选与野生残留提示。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GovernancePanel } from '../src/pro-tester/panel/governance.js';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import type { GovernanceSnapshot } from '../src/pro-tester/domain/governance.js';

test('场景与套件基线：四数、发起套件治理、场景覆盖单一判据（磁盘 @scenario 绑定不标缺口）', () => {
  const state: GovernanceSnapshot = {
    repo: '/work/alpha',
    scenarios: [
      // 注意：刻意不写旧 coveredBy，全靠 suite.cases 的 scenarioId 绑定——验证顶部与卡片判据一致！
      { id: 'sc_1', name: '新用户下单到支付成功', steps: ['加购', '下单', '支付'], status: 'confirmed', at: 1 },
      { id: 'sc_2', name: '退款到账', steps: ['申请退款', '审核', '到账'], status: 'confirmed', at: 2 },
      { id: 'sc_3', name: '优惠券叠加', steps: ['领券', '下单'], status: 'proposed', at: 3 },
    ],
    cases: [],
    suite: {
      cases: [
        {
          path: '.pro-tester/cases/e2e/checkout.test.mjs',
          kind: 'e2e',
          purpose: '走通下单到支付',
          missingHeader: false,
          scenarioId: 'sc_1',
          command: 'node --test .pro-tester/cases/e2e/checkout.test.mjs',
          lines: 40,
          tests: 2,
          asserts: 4,
          modules: ['src/checkout.ts'],
          fragment: false,
          zeroAsserts: false,
        },
      ],
      e2e: 1,
      unit: 0,
      missingHeaders: 0,
      zeroAsserts: 0,
      fragments: 0,
      strayFiles: ['.pro-tester/probe5/'],
      overlaps: [],
    },
    coverage: { e2e: 0.62, total: 0.8, command: 'npx c8 npm run e2e', output: '62% / 80%', at: 4 },
    updatedAt: 5,
  };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state, onStartGovernance: () => undefined } as never));
  assert.match(html, /场景与套件基线/);
  assert.match(html, /场景数量/);
  assert.match(html, /场景覆盖率/);
  assert.match(html, /端到端覆盖率/);
  assert.match(html, /总覆盖率/);
  assert.match(html, /发起套件治理/);
  assert.match(html, /加购/);
  assert.match(html, /→/);
  assert.match(html, /\.pro-tester\/cases\/e2e\/checkout\.test\.mjs/, 'sc_1 的真实覆盖文件要展示在卡片上');
  assert.match(html, /缺口 1 个：退款到账/, '只有真正没覆盖的 sc_2 算缺口');
  assert.match(html, /野生残留 1/);
  assert.match(html, /这条要做/);
  assert.match(html, /不需要/);
  assert.match(html, /62% &lt; 70%（还差 8%）/);
});

test('方案 B 单入口：没有双能力顶栏切换，新建测试直接含「治理测试套件」与顶栏基线抽屉', () => {
  const state = { run: null, parallelism: { available: false, providers: [], reason: '没有子代理' } };
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state, cwd: '/work/alpha' } as never));
  assert.match(html, /测试专家/);
  assert.match(html, /场景与套件基线/, '顶栏提供轻量的基线抽屉入口');
  assert.match(html, /治理测试套件/, '新建测试步骤 1 直接提供统一的治理模式');
  assert.match(html, /下一步/);
  assert.doesNotMatch(html, /测试方案治理/, '旧的独立顶栏「测试方案治理」tab 不再出现');
});

test('基线刚打开时不撒谎：场景 0 个 → 场景覆盖率是「未开始」，不是 100%', () => {
  const state: GovernanceSnapshot = { repo: '/work/alpha', scenarios: [], cases: [], updatedAt: 0 };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state } as never));
  assert.match(html, /未开始/, '还没谈覆盖就说"未开始"');
  assert.doesNotMatch(html, /100%/, '一个场景都没确认时不许显示 100%');
  assert.match(html, /还没有场景/);
});

test('GovernancePanel 受管套件页签（CaseCard 徽章）与 NewRunForm 治理/描述/步骤 2 渲染', async () => {
  const { CaseCard } = await import('../src/pro-tester/panel/governance-cases.js');
  const { NewRunForm } = await import('../src/pro-tester/panel/new-run-form.js');
  const state: GovernanceSnapshot = {
    repo: '/work/alpha',
    scenarios: [{ id: 'sc_1', name: '登录主链路', steps: ['登录'], status: 'confirmed', at: 1 }],
    cases: [],
    suite: {
      cases: [
        {
          path: '.pro-tester/cases/unit/auth-frag.test.ts',
          kind: 'unit',
          purpose: 'auth 单测',
          missingHeader: true,
          command: "node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/auth-frag.test.ts'",
          lines: 20,
          tests: 1,
          asserts: 0,
          modules: ['src/auth.ts'],
          fragment: true,
          zeroAsserts: true,
          weakAsserts: true,
          misplaced: true,
        },
      ],
      e2e: 0,
      unit: 1,
      missingHeaders: 1,
      zeroAsserts: 1,
      fragments: 1,
      misplaced: 1,
      weakAsserts: 1,
      strayFiles: ['.pro-tester/wild.mjs'],
      strayTotal: 12,
      overlaps: [{ why: '同模块分散覆盖', anchor: 'src/auth.ts', files: ['a.test.ts', 'b.test.ts'], suggestion: '合并' }],
    },
    updatedAt: 5,
  };
  const casesHtml = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, state, initialTab: 'cases', initialCaseFilter: 'issues' } as never));
  assert.match(casesHtml, /auth-frag\.test\.ts/);
  assert.match(casesHtml, /重复 \/ 碎片整合候选（1 组）/);
  assert.match(casesHtml, /检测到 12 个/);

  const cardLegacy = renderToStaticMarkup(createElement(CaseCard, {
    item: { id: 'c1', kind: 'e2e', purpose: '旧台账用例', code: 'assert.ok(1)', target: '.pro-tester/cases/e2e/c1.test.mjs', status: 'kept', at: 1 },
    scenarioName: '登录主链路',
  }));
  assert.match(cardLegacy, /旧台账用例/);
  assert.match(cardLegacy, /登录主链路/);

  const step1Gov = renderToStaticMarkup(createElement(NewRunForm, {
    call: async () => ({}), mode: 'governance', onMode: () => {}, description: '合并碎片', onDescription: () => {},
    directions: ['suite-consolidate'], onToggleDirection: () => {}, onSelectPreset: () => {},
    repos: [], reposError: '', loadingRepos: false, onLoadRepos: () => {},
    selections: [], onToggle: () => {}, onSelectNone: () => {}, baseline: state, busy: false, onCreate: async () => {},
  }));
  assert.match(step1Gov, /本次治理重点/);
  assert.match(step1Gov, /场景与套件基线/);

  const step2Desc = renderToStaticMarkup(createElement(NewRunForm, {
    call: async () => ({}), mode: 'describe', onMode: () => {}, description: '验证登录', onDescription: () => {},
    directions: ['behavior'], onToggleDirection: () => {}, onSelectPreset: () => {},
    repos: [], reposError: '', loadingRepos: false, onLoadRepos: () => {},
    selections: [], onToggle: () => {}, onSelectNone: () => {}, initialStep: 1, busy: false, onCreate: async () => {},
  }));
  assert.match(step2Desc, /步骤 2 \/ 2/);
  assert.match(step2Desc, /开始执行/);
});
