/**
 * dsh-pro-tester —— 客户端半。
 *
 * 三个入口：
 *
 * * 输入框旁的「🧪 测试」按钮（`conversation.input.left`）——开/关右侧面板；
 * * 右侧那根**共享的栏**（`shell.overlay` → `DockHost`）——面板本体；`conversation.input.left`
 *   还兜底挂一份宿主，因为 `shell.overlay` 在别人的 DSH 版本里可能不存在（那会变成"设置能用、
 *   面板打不开"）；
 * * 设置里的「测试工程」（`settings.section`）——面板的同一份，外加怎么用的说明。
 *
 * 面板本体在 `pro-tester/panel/`（按页签与小件分开）；这里只负责把三个挂载点接上，
 * 并把 RPC 失败翻译成人能看懂的话。
 */
import React from 'react';
import { ProTesterPanel, ProTesterToggle } from './pro-tester/panel/index.js';
import { DockHost } from '../vendor/plugin-shared/dock/dock.js';
import { yieldRightPanel } from '../vendor/plugin-shared/right-panel.js';
import { describeRpcFailure } from '../vendor/plugin-shared/rpc-error.js';
import { logRpc, sharedLog } from '../vendor/plugin-shared/diag.js';

/** 构建期由 `build.mjs` 注入；源码直跑（测试）时不存在。 */
declare const __PLUGIN_VERSION__: string;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';

const diag = sharedLog('pro-tester-client');

export const inject = ['slots', 'sessions', 'connection', 'layout'];
type Call = (endpoint: string, payload?: unknown) => Promise<any>;

export function apply(ctx: any) {
  const call: Call = async (endpoint, payload = {}) => {
    const started = Date.now();
    let result: any;
    try {
      result = await ctx.connection.rpc.call('/pro-tester', endpoint, payload);
    } catch (error) {
      throw describeRpcFailure(error, { label: '测试工程', channel: '/pro-tester', endpoint, marker: '[pro-tester-host …]' });
    }
    if (!result.ok) {
      logRpc(diag, endpoint, { ok: false, ms: Date.now() - started, error: result.error.message });
      throw new Error(result.error.message);
    }
    logRpc(diag, endpoint, { ok: true, ms: Date.now() - started });
    return result.value;
  };
  diag.info('load', '客户端半 apply', { version: PLUGIN_VERSION });

  /**
   * 当前会话的工作区。
   *
   * 找仓库必须按**用户的工作区**找，不能按宿主进程的 cwd——那是 app 自己的目录，列出来的仓库
   * 跟用户正在做的事无关。会话可以随时切换，所以这里每次现取（与其他插件同一个写法）。
   */
  const cwdOf = (sessionId: string): string | undefined => {
    try {
      return ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd || undefined;
    } catch {
      return undefined;
    }
  };
  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.left',
        id: 'pro-tester-toggle',
        order: -98,
        inject: (sessionId: string) => ({ call, cwd: cwdOf(sessionId), sessionId, closeDetails: () => yieldRightPanel(ctx) }),
      },
      ProTesterToggle,
    ),
  );
  const DockMount = () => <DockHost />;
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'pro-tester-dock', order: 55 }, DockMount));
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({ name: 'conversation.input.left', id: 'pro-tester-dock-fallback', order: 998 }, DockMount));
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'pro-tester',
        order: 17,
        label: () => '测试工程',
        inject: () => ({ call }),
      },
      function ProTesterSettings({ call: settingsCall }: { call: Call }) {
        return (
          <div style={{ height: '60vh', minHeight: 320, border: '1px solid #ffffff1a', borderRadius: 8, overflow: 'hidden' }}>
            <ProTesterPanel call={settingsCall} />
          </div>
        );
      },
    ),
  );
}
