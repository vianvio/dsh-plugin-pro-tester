/**
 * dsh-pro-tester —— 客户端半（显示名：测试专家）。
 *
 * 三个挂载点：
 *
 * * 会话头部**右上角工具区**的「🧪 测试专家」按钮（`conversation.session.header.utilities`）——开/关右侧面板；
 * * 右侧那根**共享的栏**（`shell.overlay` → `DockHost`）——面板本体；输入框旁还兜底挂一份宿主，
 *   因为 `shell.overlay` 在别人的 DSH 版本里可能不存在（那会变成"设置能用、面板打不开"）；
 * * 设置里的「测试专家」（`settings.section`）——面板的同一份，外加怎么用的说明。
 *
 * 面板本体在 `pro-tester/panel/`（按页签与小件分开）；这里只负责把三个挂载点接上，
 * 并把 RPC 失败翻译成人能看懂的话。
 */
import React from 'react';
import { ProTesterPanel, ProTesterToggle } from './pro-tester/panel/index.js';
import { DockHost } from './utils/dock/dock.js';
import { yieldRightPanel } from './utils/right-panel.js';
import { describeRpcFailure } from './utils/rpc-error.js';
import { logRpc, sharedLog } from './utils/diag.js';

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
      throw describeRpcFailure(error, { label: '测试专家', channel: '/pro-tester', endpoint, marker: '[pro-tester-host …]' });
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
   * 当前会话（id + 工作区）。
   *
   * 两件事都从 DSH 的会话状态里**现取**，不靠 slot 传参：头部/输入框这些 slot 的 `inject`
   * 都是无参调用的（DSH 自己的 agent-preset 也是这么读 `snapshot.current` 的），而且会话可以随时
   * 切换——面板开着不动时也得跟着切。
   *
   * 找仓库必须按**用户的工作区**找，不能按宿主进程的 cwd（那是 app 自己的目录）。
   */
  const currentSession = (): { id?: string; cwd?: string } => {
    try {
      const state = ctx.sessions.list.getSnapshot();
      const id: string | undefined = state?.current;
      return { ...(id ? { id } : {}), ...(id && state.byId?.[id]?.cwd ? { cwd: state.byId[id].cwd } : {}) };
    } catch {
      return {};
    }
  };
  /**
   * 入口：会话头部的**右上角工具区**。
   *
   * DSH 的会话头部把右侧分成三块（从左到右）：`header.actions` → `header.utilities` → `header.corner`。
   * 放 utilities：与模型/布局那些控件同一排（右上角），又不占最角上留给窗口控件的那格。
   * 输入框旁不再挂按钮——同一件事有一个入口就够了；面板容器仍保留 shell.overlay 与输入框旁的兜底挂载。
   */
  ctx.slots.inject('conversation.session.header.utilities', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.header.utilities',
        id: 'pro-tester-toggle',
        order: 20,
        inject: () => ({ call, session: currentSession, closeDetails: () => yieldRightPanel(ctx) }),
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
        label: () => '测试专家',
        inject: () => ({ call, session: currentSession }),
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
