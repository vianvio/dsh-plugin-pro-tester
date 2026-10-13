/**
 * 「测试方案治理」的渲染（与「探测」同级的能力入口）：四个数字、场景流程、单测卡片、入口不带徽标。
 *
 * 从 `panel-tabs.test.ts` 里按主题切出来的（那个文件管"探测"那两张脸的渲染）：一个文件一个主题，
 * 免得两个都贴着 260 行预算、改哪边都得先读一遍另一个。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GovernancePanel } from '../src/pro-tester/panel/governance.js';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import { emptyPanelState } from './helpers/panel-fixture.js';

test('测试方案治理是**能力级**入口（与探测同级，仍在测试专家里）：四个数字 + 开始治理都在', () => {
  const state = {
    repo: '/work/alpha',
    scenarios: [
      { id: 'sc_1', name: '新用户下单到支付成功', steps: ['加购', '下单', '支付'], status: 'confirmed', coveredBy: ['e2e/checkout.spec.ts'], at: 1 },
      { id: 'sc_2', name: '退款到账', steps: ['申请退款', '审核', '到账'], status: 'confirmed', at: 2 },
      { id: 'sc_3', name: '优惠券叠加', steps: ['领券', '下单'], status: 'proposed', at: 3 },
    ],
    coverage: { e2e: 0.62, total: 0.8, command: 'npx c8 npm run e2e', output: '62% / 80%', at: 4 },
    updatedAt: 5,
  };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state } as never));
  assert.match(html, /测试方案治理/);
  assert.match(html, /场景数量/);
  assert.match(html, /场景覆盖率/);
  assert.match(html, /端到端覆盖率/);
  assert.match(html, /总覆盖率/);
  assert.match(html, /开始治理/);
  // 场景流程：步骤按顺序连起来，缺口那条要点名（已确认 + 没有 coveredBy）。
  assert.match(html, /加购/);
  assert.match(html, /→/);
  assert.match(html, /缺口 1 个：退款到账/);
  // 待确认的候选要能当场拍板（人的判断不必绕模型）。
  assert.match(html, /这条要做/);
  assert.match(html, /不需要/);
  assert.match(html, /62% &lt; 70%（还差 8%）/, '没达标要把差多少说出来（HTML 里 `<` 是转义的）');
});

test('**没有 run 也要能进测试方案治理**（真 bug：它原来在"已经有 run"那一支里，于是看不到）', () => {
  const state = { run: null, parallelism: { available: false, providers: [], reason: '没有子代理' } };
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state, cwd: '/work/alpha' } as never));
  // 能力切换在最外层：空会话（面板显示的是新建表单）也看得到它。
  assert.match(html, /探测/, '能力切换要在（哪怕还没有 run）');
  assert.match(html, /测试方案治理/);
  assert.match(html, /新建并开跑|开始执行/, '默认仍然是探测那一侧的入口（新建表单）');
  // 入口是"去哪一项能力"，不该带数字徽标（数字属于那一项能力自己的抬头）。
  assert.doesNotMatch(html, /测试方案治理\s*\d/, '能力入口上不许有数字');
});

test('治理刚打开时不撒谎：场景 0 个 → 场景覆盖率是「未开始」，不是 100%', () => {
  const state = { repo: '/work/alpha', scenarios: [], updatedAt: 0 };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state } as never));
  assert.match(html, /未开始/, '还没谈覆盖就说"未开始"');
  assert.doesNotMatch(html, /100%/, '一个场景都没确认时不许显示 100%（会被读成已达标）');
  assert.match(html, /还没有场景/, '说清下一步：先设计业务链路再与用户确认');
});
