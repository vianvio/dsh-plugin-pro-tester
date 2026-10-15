/**
 * dsh-pro-tester —— 客户端半（显示名：测试专家）。
 *
 * 两个挂载点：
 *
 * * **对话区的视图**（`conversation.view`，id `pro-tester`）——与「对话 / 轨迹」同一行的一个 tab，
 *   点它就把对话主区切成测试专家面板。**它既是入口，也是面板的家**；
 * * 设置里的「测试专家」（`settings.section`）——**只放插件设置表单**（开关 + 只读信息），不放面板本体。
 *
 * 为什么从"右上角按钮 + 右侧共享栏"搬到这里：右侧那根栏是**窄栏**（面板里的表格、证据块、方向行
 * 在那里都要横着挤），而对话主区本来就是给"一整块内容"用的；搬过来之后入口与内容在同一个地方，
 * 不用"先点按钮、再去找面板"。（`shell.overlay` 与输入框旁那两处兜底挂载随之删掉：面板不再住在那里。）
 *
 * 面板本体在 `pro-tester/panel/`（按页签与小件分开）；这里只负责把两个挂载点接上，
 * 并把 RPC 失败翻译成人能看懂的话。
 */
import React from 'react';
import { ProTesterPanel } from './pro-tester/panel/index.js';
import { SettingsForm } from './pro-tester/panel/settings-form.js';
import { FixWatchItem } from './pro-tester/panel/watch-item.js';
import { wireWatch } from './pro-tester/panel/watch-wire.js';
import { currentSessionId, sessionCwdOf, type SessionListLike } from './pro-tester/panel/current-session.js';
import { describeRpcFailure } from './utils/rpc-error.js';
import { logRpc, sharedLog } from './utils/diag.js';

/** 构建期由 `build.mjs` 注入；源码直跑（测试）时不存在。 */
declare const __PLUGIN_VERSION__: string;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';

const diag = sharedLog('pro-tester-client');

/**
 * 需要的服务。
 *
 * `slots`（挂载点）/ `sessions`（当前会话 id 与工作区）/ `connection`（面板那条 RPC 通道）。
 * **`layout` 不再需要**：从前它只用来"关掉右侧栏里的详情"，现在面板住在对话视图里。
 * 少一个必需服务 = 这台宿主上少一道加载门槛。
 */
export const inject = ['slots', 'sessions', 'connection'];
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
   * 两件事都从 DSH 的会话状态里**现取**，不靠 slot 传参：会话可以随时切换——视图开着不动时也得跟着切。
   *
   * 「哪个会话是当前的」这份判据住在 `panel/current-session.ts`：0.2.0 把快照上的 `current`
   * 删了，只认它的写法在新版里会**静默**变成"没有工作区"（面板照开，只是找仓库时回落到宿主进程
   * 目录 → "读不到 git"，且「按描述」的范围根记成了那个目录）。这里只管把两代的形状都喂进去。
   *
   * 找仓库必须按**用户的工作区**找，不能按宿主进程的 cwd（那是 app 自己的目录）。
   */
  const currentSession = (): { id?: string; cwd?: string } => {
    try {
      const state = ctx.sessions.list.getSnapshot() as SessionListLike | undefined;
      const id = currentSessionId(state);
      const cwd = sessionCwdOf(state, id);
      return { ...(id ? { id } : {}), ...(cwd ? { cwd } : {}) };
    } catch {
      return {};
    }
  };

  /** 视图本体：填满对话主区，面板自己管内部滚动（窄栏里那套 `flex:1/minHeight:0` 照旧生效）。 */
  const ProTesterView = ({ call: viewCall, session }: { call: Call; session?: () => { id?: string; cwd?: string } }) => (
    <div style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <ProTesterPanel call={viewCall} session={session} />
    </div>
  );

  /**
   * 入口 = 面板的家：「对话 / 轨迹」那一行多一个「测试专家」tab。
   *
   * 这个 slot 的契约（DSH 0.2.0 的 `dsh-client-ui-conversation`）：**`conversation.view` 的每个注册项
   * 就是一个 tab**，`label` 是它的文字；`DefaultConversationViews` 只用 `only: <当前视图 id>` 渲染命中
   * 的那一个组件——所以注册进去的组件是**视图本体**，不是按钮。`order` 决定它在 tab 行里的位置
   * （对话在前、轨迹是 10，我们是 30）。
   */
  ctx.slots.inject('conversation.view', () =>
    ctx.slots.register(
      {
        name: 'conversation.view',
        id: 'pro-tester',
        order: 30,
        label: () => '测试专家',
        inject: () => ({ call: sessionCall, session: currentSession }),
      },
      ProTesterView,
    ),
  );

  /**
   * **修复进度**：优先注册成状态条容器（`dsh-plugin-status-bar`）里的一个**段**；容器不在时退回
   * 自己的芯片（`conversation.input.dock`）。两条路的取舍与时序写在 `panel/watch-wire.tsx` 的文件头。
   */
  /**
   * **唯一一个注入会话 id 的地方**：客户端里所有按会话取数的请求都走它。
   *
   * 真 bug（2026-10-16）：状态栏那段调 `call('pro-tester/watch')` **不带 sessionId**，而宿主是
   * `stores.for(textOf(body,'sessionId'))`——不带就落到 `__no-session__` 那个桶，那里永远没有 run，
   * 于是永远回 `null`、段永远不画（面板一直正常，因为它的每个请求都显式带了 sessionId）。
   *
   * 当时的修法是"给状态栏那条路补上 sessionId"——那只修了一半：面板那条路仍然是**每个 hook 各自
   * 记得带**，谁忘了就是同一个 bug 的第二份（端到端那条守卫测试当场就抓出了这一处）。
   * 所以现在**只留一个注入点**：面板视图、状态栏段、兜底芯片拿到的都是这个 `call`，
   * 调用方给的值优先（显式指定会话仍然有效），没给就补当前会话。
   * 会话随时可切，所以每次现取（轮询 5 秒一轮，自然跟着切）。
   */
  const sessionCall: Call = (endpoint, payload = {}) => {
    const { id } = currentSession();
    return call(endpoint, { ...(id ? { sessionId: id } : {}), ...(payload as Record<string, unknown>) });
  };

  const watch = wireWatch({
    ctx,
    call: sessionCall,
    registerFallback: () => {
      let dispose: (() => void) | undefined;
      ctx.slots.inject('conversation.input.dock', () => {
        dispose = ctx.slots.register(
          { name: 'conversation.input.dock', id: 'pro-tester-watch', order: 20, inject: () => ({ call: sessionCall }) },
          function ProTesterWatch({ call: fallbackCall }: { call: Call }) {
            // 兜底芯片同样走那个注入点（见上面 `sessionCall` 的说明）。
            return <FixWatchItem call={fallbackCall} />;
          },
        );
      });
      return () => dispose?.();
    },
  });
  void watch;

  /**
   * 设置页：**只放插件设置表单**（不放面板本体）。
   *
   * 用户口径（2026-10-14）：设置里该是"配置的地方"——把功能页挂进去会让人在设置里找活干，
   * 还找不到任何开关。干活的界面在**对话区**那个 tab（表单顶部直接写明），设置页只留开关 +
   * 只读信息（开关文件路径、状态目录、宿主半版本）。
   */
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'pro-tester',
        order: 17,
        label: () => '测试专家',
        inject: () => ({ call: sessionCall, session: currentSession }),
      },
      function ProTesterSettings({ call: settingsCall }: { call: Call }) {
        return <SettingsForm call={settingsCall} />;
      },
    ),
  );
}
