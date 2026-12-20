/**
 * dsh-pro-tester —— 客户端半（显示名：测试专家）。
 *
 * 主要挂载点：
 *
 * * **对话区的视图**（`conversation.view`，id `pro-tester`）——与「对话 / 轨迹」同一行的一个 tab，
 *   点它就把对话主区切成测试专家面板。**它既是入口，也是面板的家**；
 * * 新会话输入框下的「测试专家」（`conversation.input.dock`）——空白会话没有 tab，点这里打开同一份表单；
 * * 设置里的「测试专家」（`settings.section`）——**只放插件设置表单**（开关 + 只读信息），不放面板本体。
 *
 * 为什么从"右上角按钮 + 右侧共享栏"搬到这里：右侧那根栏是**窄栏**（面板里的表格、证据块、方向行
 * 在那里都要横着挤），而对话主区本来就是给"一整块内容"用的；搬过来之后入口与内容在同一个地方，
 * 不用"先点按钮、再去找面板"。（`shell.overlay` 与输入框旁那两处兜底挂载随之删掉：面板不再住在那里。）
 *
 * 面板本体在 `pro-tester/panel/`（按页签与小件分开）；这里只负责把挂载点接上，
 * 并把 RPC 失败翻译成人能看懂的话。
 */
import { ProTesterPanel, type PanelProps } from './pro-tester/panel/index.js';
import { SettingsForm } from './pro-tester/panel/settings-form.js';
import { NewConversationEntry } from './pro-tester/panel/new-conversation-entry.js';
import { bindPanelSession } from './pro-tester/panel/session-binding.js';
import { FixWatchItem } from './pro-tester/panel/watch-item.js';
import { wireWatch } from './pro-tester/panel/watch-wire.js';
import { currentSessionId, sessionCwdOf, type SessionListLike } from './pro-tester/panel/current-session.js';
import { describeRpcFailure } from './utils/rpc-error.js';
import { logRpc, redactSecrets, sharedLog } from './utils/diag.js';

/** 构建期由 `build.mjs` 注入；源码直跑（测试）时不存在。 */
declare const __PLUGIN_VERSION__: string;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';

const diag = sharedLog('pro-tester-client');

/** Error fields must survive JSON serialization and be redacted before entering the buffer. */
function failureData(error: unknown) {
  const failure = error as { name?: unknown; message?: unknown; stack?: unknown } | null;
  return {
    error: redactSecrets(String(failure?.message ?? error)),
    name: redactSecrets(String(failure?.name ?? 'Error')),
    stack: redactSecrets(String(failure?.stack ?? '')),
    version: PLUGIN_VERSION,
  };
}

/**
 * 需要的服务。
 *
 * `slots`（挂载点）/ `sessions`（当前会话 id 与工作区）/ `connection`（面板那条 RPC 通道）。
 * **`layout` 不再需要**：从前它只用来"关掉右侧栏里的详情"，现在面板住在对话视图里。
 * 少一个必需服务 = 这台宿主上少一道加载门槛。
 */
export const inject = ['slots', 'sessions', 'connection'];
type Call = (endpoint: string, payload?: unknown) => Promise<any>;

/** The slot must shrink inside DSH's resident conversation scrollport and isolate z-index from the active tab bar. */
export function ProTesterView(props: PanelProps) {
  return (
    <div data-pro-tester-view="" style={{ flex: '1 1 0', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', isolation: 'isolate' }}>
      <ProTesterPanel key={props.sessionId ?? props.session?.().id} {...props} />
    </div>
  );
}

export function apply(ctx: any) {
  const call: Call = async (endpoint, payload = {}) => {
    const started = Date.now();
    let result: any;
    try {
      result = await ctx.connection.rpc.call('/pro-tester', endpoint, payload);
    } catch (error) {
      diag.warn('rpc', `${endpoint} 传输失败`, {
        ...failureData(error), endpoint, stage: 'transport',
        sessionId: (payload as { sessionId?: unknown })?.sessionId,
        ms: Date.now() - started,
      });
      throw describeRpcFailure(error, { label: '测试专家', channel: '/pro-tester', endpoint, marker: '[pro-tester-host …]' });
    }
    const sid = typeof (payload as { sessionId?: unknown })?.sessionId === 'string' ? (payload as { sessionId: string }).sessionId : undefined;
    if (!result.ok) {
      logRpc(diag, endpoint, { ok: false, ms: Date.now() - started, error: result.error.message, ...(sid ? { sessionId: sid } : {}), ...(result.error?.code ? { code: result.error.code } : {}) });
      throw new Error(result.error.message);
    }
    logRpc(diag, endpoint, { ok: true, ms: Date.now() - started, ...(sid ? { sessionId: sid } : {}) });
    return result.value;
  };
  diag.info('load', '客户端半 apply', { version: PLUGIN_VERSION });

  /**
   * 当前会话（id + 工作区）。
   *
   * 用于旧宿主未传 slot 会话 id 时确定初始归属；面板创建后由 panelBinding 固定，不再随界面切换。
   *
   * 「哪个会话是当前的」这份判据住在 `panel/current-session.ts`：0.2.0 把快照上的 `current`
   * 删了，只认它的写法在新版里会**静默**变成"没有工作区"（面板照开，只是找仓库时回落到宿主进程
   * 目录 → "读不到 git"，且「按描述」的范围根记成了那个目录）。这里只管把两代的形状都喂进去。
   *
   * 找仓库必须按**用户的工作区**找，不能按宿主进程的 cwd（那是 app 自己的目录）。
   */
  const currentSession = (sessionId?: string): { id?: string; cwd?: string } => {
    try {
      const state = ctx.sessions.list.getSnapshot() as SessionListLike | undefined;
      const id = sessionId ?? currentSessionId(state);
      const cwd = sessionCwdOf(state, id);
      return { ...(id ? { id } : {}), ...(cwd ? { cwd } : {}) };
    } catch (error) {
      diag.warn('session', '读取会话快照失败', { ...failureData(error), stage: 'session-snapshot', sessionId });
      throw error;
    }
  };

  /**
   * **唯一一个注入会话 id 的地方**：客户端里所有按会话取数的请求都走它。
   * 必须声明在 `panelBinding` 与 `conversation.view` 之前（避免同步 inject 触发 TDZ），
   * 且注入的 `sessionId` 放在展开后，防止 `{ sessionId: undefined }` 覆盖有效会话 id。
   */
  const sessionCall: Call = async (endpoint, payload = {}) => {
    const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const explicitId = typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : undefined;
    const id = explicitId ?? currentSession().id;
    return call(endpoint, { ...record, ...(id ? { sessionId: id } : {}) });
  };

  const panelBinding = (sessionId?: string) => {
    const owner = currentSession(sessionId);
    return bindPanelSession(sessionCall, owner, (id) => {
      try { return currentSession(id).cwd; }
      catch { return undefined; } // currentSession 已记录告警，宿主仍可按 id 解析。
    });
  };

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
        inject: (sessionId?: string) => panelBinding(sessionId),
      },
      ProTesterView,
    ),
  );

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'pro-tester-new', order: 30, inject: (sessionId?: string) => {
      const binding = panelBinding(sessionId);
      return { call: binding.call, panelSession: binding.session };
    } },
    NewConversationEntry,
  ));

  const watch = wireWatch({
    ctx,
    call: sessionCall,
    onWarn: (message, data) => diag.warn('watch', message, data),
    registerFallback: () => {
      let cancelled = false;
      let dispose: (() => void) | undefined;
      const stopInject = ctx.slots.inject('conversation.input.dock', () => {
        if (cancelled) return;
        dispose = ctx.slots.register(
          { name: 'conversation.input.dock', id: 'pro-tester-watch', order: 20, inject: () => ({ call: sessionCall }) },
          function ProTesterWatch({ call: fallbackCall }: { call: Call }) {
            // 兜底芯片同样走那个注入点（见上面 `sessionCall` 的说明）。
            return <FixWatchItem call={fallbackCall} />;
          },
        );
      });
      return () => {
        cancelled = true;
        if (typeof stopInject === 'function') stopInject();
        dispose?.();
        dispose = undefined;
      };
    },
  });
  void watch;

  /**
   * 设置页：**只放插件设置表单**（全局级挂载，传基础 `call`，不耦合当前会话快照）。
   */
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'pro-tester',
        order: 17,
        label: () => '测试专家',
        inject: () => ({ call }),
      },
      function ProTesterSettings({ call: settingsCall }: { call: Call }) {
        return <SettingsForm call={settingsCall} />;
      },
    ),
  );
}
