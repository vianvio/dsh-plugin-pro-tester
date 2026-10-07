// vendored：plugin-shared | 同步锚点与基线校验和见 src/utils/VENDOR.json（改了这里先同步、再更新基线）
/**
 * 把"宿主半没上线"这件事实翻译成能照着做的提示。
 *
 * 为什么需要：插件分两半，只有**宿主半**能注册 RPC 通道（`ctx.connection.rpc.handle()`）。
 * 如果宿主半在加载阶段抛了异常——或者这份 DSH 缺了某个我们声明的服务——渲染端那一半照样会被
 * 服务出去（插件页、设置页都在），但通道没有，于是所有调用都变成一句
 * `transport failure for /agentmesh/panel/state: HTTP 405`：DSH 的静态前端处理器只认 GET/HEAD，
 * 没被任何人接走的 POST 就落到它身上（`dsh-host-frontend-static/lib/index.js` 里那行 405）。
 *
 * 用户拿到的就是这一句——它既没说是谁的问题，也没说下一步做什么。别人装完第一次报错时，这正是
 * 唯一能拿到手的线索，所以把它翻译成人话：**宿主半没上线 + 去哪看原因**。
 */
export interface RpcFailureHint {
  /** 这条通道属于哪个插件，例如 `agent-mesh`。 */
  label: string;
  /** 通道名，例如 `/agentmesh`。 */
  channel: string;
  /** 出错的调用，例如 `panel/state`。 */
  endpoint: string;
  /** 宿主半加载时往 stderr 打的那一行前缀，例如 `[agent-mesh-host …]`。 */
  marker: string;
}

/** 这句话的判据：DSH 客户端在通道没人接时抛的就是它（404/403 同理）。 */
const UNREACHABLE=/transport failure|HTTP\s*(?:403|404|405)\b/i;

export function describeRpcFailure(error:unknown,hint:RpcFailureHint):Error{
  const text=error instanceof Error?error.message:String(error);
  if(!UNREACHABLE.test(text))return error instanceof Error?error:new Error(text);
  const status=/\bHTTP\s*(\d{3})\b/.exec(text)?.[1]??'';
  const lines=[
    `${hint.label} 的宿主半没有上线：${hint.channel}/${hint.endpoint} 没有响应${status?`（HTTP ${status}）`:''}。`,
    '也就是说插件只在渲染端加载了——设置页、面板壳子都在，但注册 RPC 通道的那一半没跑起来。',
    '原因通常在加载阶段（DSH 的插件加载失败会写日志，而且**不会**让界面报错）。请把日志里这些行发出来：',
  ];
  return new Error([
    ...lines,
    `  · 以 ${hint.marker} 开头的行（能确认宿主半加载到了哪一步）`,
    '  · 以 [agent-mesh] / [meeting-assistant] 开头的错误行（例如 cannot get property "…" without inject）',
    '日志位置：DSH Desktop → 设置 → 导出诊断信息；或 ~/Library/Application Support/DSH Desktop/logs/dsh-<日期>.log',
    `（原始错误：${text}）`,
  ].join('\n'));
}
