/**
 * 设置表单的渲染：**它是设置，不是功能页**——这一点要用断言钉住（用户报的正是这个错）。
 *
 * 起因（用户截图，2026-10-14）：DSH 设置里的「测试专家」原来挂的是**面板本体**（探测 / 治理那些
 * 页签），于是"配置的地方"里全是干活的界面、一个开关都没有。这条测试盯三件事：
 *
 * * 表单里有开关、有"来源"、有开关文件路径；
 * * 表单里**不该**出现功能页的东西（开始执行 / 探测 / 测试方案治理那些按钮）；
 * * 表单要**指明**干活的界面在哪（对话区的那个 tab），否则人还是会去设置里找。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsForm } from '../src/pro-tester/panel/settings-form.js';

const snapshot = {
  flags: [
    { key: 'reuseChildren', label: '重跑与复核复用同一个子代理', hint: '同方向重跑接着上次那个子代理说。', value: false, source: 'default' as const },
    { key: 'keepTemp', label: '保留中间文件（排查用）', hint: '收尾清理会跳过草稿。', value: true, source: 'file' as const },
    { key: 'keepProbeSessions', label: '保留探针会话记录（排查用）', hint: '收尾时不删探针会话。', value: false, source: 'env' as const },
  ],
  paths: { home: '/Users/me/.agent-mesh/pro-tester', configFile: '/Users/me/.agent-mesh/pro-tester/config.json', runs: '/Users/me/.agent-mesh/pro-tester/runs' },
  panelHint: { where: '对话区（与「对话 / 轨迹」同一行）的「测试专家」——设置页只放开关，干活的界面在那里。', hostBuild: { marker: 'build-abc123', stale: false } },
};

/**
 * 渲染表单。`renderToStaticMarkup` **不跑 effect**，所以把"读完设置"的那一份直接喂进去
 * （与治理页的渲染测试同一种做法：状态由调用方给，组件只管画）。
 */
function render(initial?: unknown): string {
  const read = async () => initial ?? snapshot;
  return renderToStaticMarkup(createElement(SettingsForm, { call: read, initial: initial ?? snapshot } as never));
}

test('设置表单：开关 + 来源 + 开关文件路径 + "干活的地方在对话区"', () => {
  const html = render();
  assert.match(html, /重跑与复核复用同一个子代理/, '真正的开关要在设置里');
  assert.match(html, /保留中间文件/);
  assert.match(html, /来源：/, '要说清这个值是哪来的');
  assert.match(html, /来源：开关文件/, '文件里设的要标"开关文件"');
  assert.match(html, /来源：环境变量/, '环境变量压着的要标出来');
  assert.match(html, /优先于本表单/, '环境变量优先这件事必须写在脸上（否则"关了还开着"没法排查）');
  assert.match(html, /config\.json/, '要能看出开关文件在哪');
  assert.match(html, /对话区/, '要指明干活的界面在哪');
  assert.match(html, /build-abc123/, '宿主半版本要能看到（判断"改了没生效"）');
});

test('设置表单里**不该**出现功能页的东西（它不是面板）', () => {
  const html = render();
  // 只禁**功能页的动作与页签**（"复核"这类词在开关说明里合法出现，不属于功能页元素）。
  for (const forbidden of ['开始执行', '开始治理', '测试方案治理', '按提交记录', '按描述', '新建一次测试', '开始修复', '清空', '未执行']) {
    assert.doesNotMatch(html, new RegExp(forbidden), `设置页不该出现功能页的元素：${forbidden}`);
  }
});
