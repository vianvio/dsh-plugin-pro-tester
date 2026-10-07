// vendored：plugin-shared | 同步锚点与基线校验和见 src/utils/VENDOR.json（改了这里先同步、再更新基线）
/**
 * 诊断日志：关键路径都留痕，出事时用一个 id 把整台机器的现场拉回来。
 *
 * 起因是一次真实的失败：别人装完之后界面上只有一句
 * `transport failure for /agentmesh/panel/state: HTTP 405`。那句里既没有原因也没有下一步，而
 * **插件在两台机器上跑，日志在对方的机器上**——我这边什么都看不到，只能靠来回问。这个模块要解决的
 * 就是那件事：把"看现场"变成"知道一个 id 就够了"。
 *
 * 三样东西：
 *
 * 1. **两份日志各记一份**（宿主半、客户端半各一个 `DiagLog`），关键路径都写：加载、通道注册、每一次
 *    RPC、发现扫描、匹配/工具位置/配置写入、面板开关、栏的挂载与接管、麦克风动作。
 * 2. **consumer 端 id**：由**客户端半**生成并存在 `localStorage` 里（`c-xxxxxxxx`）。为什么由客户端
 *    生成而不是宿主半：宿主半没上线时也要能报出 id——那正是最需要它的场合。它会出现在界面的报错里。
 * 3. **本地合并与导出**：客户端半把自己的日志交给宿主半，宿主半合并成一份报告；
 *    操作者从面板复制或下载诊断报告。
 *
 * 边界要说清：**合并要宿主半在线**。宿主半没上线时，界面上的「复制/下载诊断
 * 报告」是唯一的出路——所以本地导出始终可用。
 */

/** 一条记录。`data` 里只放结构化的短字段，不要把整段文本塞进来。 */
export interface DiagEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  /** 哪一半、哪一块：`host`/`client`/`dock`/`rpc`/`scan`/`meeting`… */
  scope: string;
  message: string;
  data?: Record<string, unknown>;
}

/**
 * 环形缓冲的长度。
 *
 * 400 条看着够用，实际不够：面板每 3 秒轮询一次，而一次轮询要写好几条（客户端请求 + 宿主收到 +
 * 扫描结论 + 两次成功），于是一份报告只剩最后两三分钟——用户"打不开面板"的动作往往发生在更早，
 * 现场已经被冲掉了（`c-ecb79562` 那份报告就是这样：400 里 280 条是轮询）。现在 2000 条，并且
 * 成功调用按端点限流记录（见 `infoThrottled`），两条一起才让"关键路径的痕迹"活到我去看的时候。
 */
const MAX_ENTRIES = 2000;

/**
 * 报告里必须抹掉的东西。
 *
 * 报告可能被复制或交给别人，所以**密钥不是"尽量别写"，而是"写了也会被抹"**：
 * 万一日志里出现 `apiKey=…`、`password: …`、Bearer 令牌或一整个连接 JSON，这里兜底。
 */
export function redactSecrets(text: string): string {
  return text
    // **先处理 Bearer**：`authorization: Bearer <token>` 里如果先跑 key 规则，`Bearer` 这个词会被
    // 当成"值"吃掉，后面那句 Bearer 规则就再也匹配不到，**令牌反而原样留下**。
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer <redacted>')
    // key 名要连变形一起认：`x-api-key`、`api_key`、`apikey`、`access_token`、`authorization`
    // 都是同一种东西的不同拼法。判据不写在调用点，只在这里——它是**兜底**，而兜底漏一种写法
    // 就等于没兜（真发现：`curl -H "x-api-key: …"` 原样进了报告）。
    .replace(/([\w-]*(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]*"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, '$1<redacted>')
    .replace(/\bendpoint_[A-Za-z0-9._-]{8,}\b/g, 'endpoint_<redacted>')
    .replace(/(sup_[a-z0-9]{6,32})/g, (match) => match) // 供给 id 是公开标识，留着好对账
    .replace(/(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, 'dsh-auth-<redacted>');
}

/** 一条日志，附带一份人读的报告文本。 */
export class DiagLog {
  private entries: DiagEntry[] = [];
  /** 限流状态：key → {上次记录时间, 期间累计次数}。 */
  private throttle = new Map<string, {at: number; suppressed: number}>();
  readonly source: string;
  constructor(source: string) { this.source = source; }

  private push(level: DiagEntry['level'], scope: string, message: string, data?: Record<string, unknown>): DiagEntry {
    const entry: DiagEntry = { at: Date.now(), level, scope, message, ...(data && Object.keys(data).length ? { data } : {}) };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    // 控制台那一份保持在：应用日志（DSH Desktop 自己的日志文件）是另一个入口，两边都要有。
    // **级别走对应的 console 通道**（error → console.error、warn → console.warn、info → console.info）：
    // 从前三条都写 console.warn，级别只存在于内存条目里，出了进程就只剩一个字符，下游没法按级别分流。
    const line = redactSecrets(`[${this.source}] ${scope}: ${message}${data ? ` ${JSON.stringify(data)}` : ''}`);
    if (level === 'error') console.error(`✖ ${line}`);
    else if (level === 'warn') console.warn(`⚠ ${line}`);
    else console.info(line);
    return entry;
  }
  info(scope: string, message: string, data?: Record<string, unknown>) { return this.push('info', scope, message, data); }
  /**
   * 限流的 info：同 `key` 在 `ms` 内只记一条，并把这段时间里的次数带在 `n` 上。
   *
   * 用于**成功**路径（面板每 3 秒的轮询、每次扫描）：它们数量大、信息量低，会把自己之外的一切冲出
   * 缓冲区。失败永远不经过这里——那才是要留住的。
   */
  infoThrottled(key: string, scope: string, message: string, data: Record<string, unknown> = {}, ms = 30_000) {
    const now = Date.now();
    const last = this.throttle.get(key);
    if (last && now - last.at < ms) { last.suppressed += 1; return; }
    // `sinceLast` = 上一个窗口里被压掉的次数：只说"刚才又发生了 6 次"，比把每条都记下来有用
    // 得多（既看得出轮询有多密，又不占缓冲区）。第一次不发这个字段。
    const suppressed = last?.suppressed ?? 0;
    this.throttle.set(key, {at: now, suppressed: 0});
    return this.push('info', scope, message, {...data, ...(suppressed ? {sinceLast: suppressed} : {})});
  }
  warn(scope: string, message: string, data?: Record<string, unknown>) { return this.push('warn', scope, message, data); }
  error(scope: string, message: string, data?: Record<string, unknown>) { return this.push('error', scope, message, data); }

  list(): DiagEntry[] { return [...this.entries]; }
  clear() { this.entries = []; }
  /**
   * 把另一半的日志并进来（客户端半 → 宿主半）。
   *
   * 按 (时间, scope, message) 去重：客户端半会反复推同一批（每次推送带全量环形缓冲），不去重的话
   * 报告里同一件事会重复几十遍，把真正有用的几行埋掉。
   */
  adopt(entries: DiagEntry[], source?: string) {
    /**
     * 去重的键**必须带上前缀**：客户端半每次推的是全量缓冲，而存下来的 scope 带 `client/` 前缀，
     * 用不带前缀的键去比就永远"没见过"，同一件事会被记二十遍（第一版就是这么错的，测试当场抓到）。
     */
    const keyOf = (at: number, scope: string, message: string) => `${at}|${scope}|${message}`;
    const seen = new Set(this.entries.map(entry => keyOf(entry.at, entry.scope, entry.message)));
    for (const entry of entries) {
      const scope = source ? `${source}/${entry.scope}` : entry.scope;
      const key = keyOf(entry.at, scope, entry.message);
      if (seen.has(key)) continue;
      seen.add(key);
      this.entries.push({ ...entry, scope });
    }
    this.entries.sort((left, right) => left.at - right.at);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
  }
}

/**
 * 按名字取一份日志：同一份产物里多次加载（HMR 换 bundle、两个插件各打一份）时复用同一个环形缓冲。
 *
 * 挂在全局对象上而不是模块里，理由与侧栏名单一样：模块会被换成新的，全局不会——HMR 之后还翻得到
 * 上一次那份日志，往往正是需要的那一段。
 */
export function sharedLog(source: string): DiagLog {
  const registry = globalThis as unknown as {__dshDiagLogs?: Map<string, DiagLog>};
  const logs = registry.__dshDiagLogs ??= new Map<string, DiagLog>();
  const known = logs.get(source);
  if (known) return known;
  const created = new DiagLog(source);
  logs.set(source, created);
  return created;
}

/**
 * 一次 RPC 调用怎么记。
 *
 * **成功要限流，失败不限流**——这条规则是用户报出来的：会议开关每 1.5 秒轮询一次 `status`，
 * 而原来每次调用都记"开始 + ok"，于是日志被 `rpc: status ok {"ms":0}` 刷满（他自己看到的那个刷屏）。
 * 轮询成功是**预期内的常态**：记它一次（外加"上一个窗口又发生了 N 次"）就够回答"轮询有多密"，
 * 而失败永远逐条记——那才是要看的东西。
 *
 * 另外**不再单独记"开始"**：一次调用一行，成功那行带耗时；失败那行带原因。
 */
export function logRpc(log: DiagLog, endpoint: string, outcome: {ok: boolean; ms: number; error?: string}) {
  if (outcome.ok) {
    log.infoThrottled(`rpc:${endpoint}`, 'rpc', `${endpoint} ok`, {ms: outcome.ms});
    return;
  }
  log.warn('rpc', `${endpoint} 失败`, {ms: outcome.ms, error: outcome.error ?? '（没有错误信息）'});
}

/** consumer 端 id 存在这里：与宿主半无关，宿主半没上线时它照样在。 */
const CONSUMER_KEY = 'mesh.diag.consumer';

/** 一个短 id，人念得出来、也念得对（8 位十六进制）。 */
const shortId = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');

/**
 * 这台机器上**消费端**的 id（`c-xxxxxxxx`）。
 *
 * 由客户端半生成、存 `localStorage`，所以换浏览器会换一个 id——那是对的：报告是"这一次安装 + 这个
 * 浏览器"的现场。宿主半收到客户端日志时用它关联本地报告。
 */
export function consumerId(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): string {
  try {
    const known = storage?.getItem(CONSUMER_KEY);
    if (known && /^c-[0-9a-f]{8}$/.test(known)) return known;
    const created = `c-${shortId()}`;
    storage?.setItem(CONSUMER_KEY, created);
    return created;
  } catch {
    return `c-${shortId()}`;
  }
}

/** 报告文本：人读的头部 + 逐行日志。 */
export function formatReport(input: { plugin: string; version: string; consumerId?: string | null; hostId?: string | null; extra?: Record<string, unknown>; entries: DiagEntry[] }): string {
  const head = [
    `# ${input.plugin} 诊断报告`,
    `生成时间：${new Date().toISOString()}`,
    `consumer 端 id：${input.consumerId ?? '（未知：这一半没拿到）'}`,
    `宿主端 id：${input.hostId ?? '（未知）'}`,
    `版本：${input.version}`,
    ...Object.entries(input.extra ?? {}).map(([key, value]) => `${key}：${typeof value === 'string' ? value : JSON.stringify(value)}`),
  ];
  const lines = input.entries.map(entry => {
    const stamp = new Date(entry.at).toISOString().slice(11, 23);
    const level = entry.level === 'error' ? 'E' : entry.level === 'warn' ? 'W' : 'I';
    return `${stamp} [${level}] ${entry.scope}: ${entry.message}${entry.data ? ` ${JSON.stringify(entry.data)}` : ''}`;
  });
  return redactSecrets([...head, '', '## 日志（时间顺序）', ...lines, ''].join('\n'));
}
