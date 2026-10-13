import { createRequire as __proTesterCreateRequire } from 'node:module'; const require = __proTesterCreateRequire(import.meta.url);

// src/pro-tester/host/diagnostics.ts
import { fileURLToPath } from "node:url";

// src/utils/host-build.ts
import { statSync } from "node:fs";
function bundleMtime(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}
function describeHostBuild(input, read2 = bundleMtime) {
  const diskMtime = input.bundlePath ? read2(input.bundlePath) : null;
  const stale = diskMtime !== null && input.loadedMtime !== null && diskMtime > input.loadedMtime + 1e3;
  return {
    marker: input.marker,
    loadedAt: input.loadedAt,
    uptimeMs: Date.now() - input.loadedAt,
    bundlePath: input.bundlePath,
    loadedMtime: input.loadedMtime,
    diskMtime,
    stale
  };
}

// src/utils/diag.ts
var MAX_ENTRIES = 2e3;
function redactSecrets(text2) {
  return text2.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer <redacted>").replace(/([\w-]*(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]*"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, "$1<redacted>").replace(/\bendpoint_[A-Za-z0-9._-]{8,}\b/g, "endpoint_<redacted>").replace(/(sup_[a-z0-9]{6,32})/g, (match) => match).replace(/(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, "dsh-auth-<redacted>");
}
var DiagLog = class {
  entries = [];
  /** 限流状态：key → {上次记录时间, 期间累计次数}。 */
  throttle = /* @__PURE__ */ new Map();
  source;
  constructor(source) {
    this.source = source;
  }
  push(level, scope, message2, data) {
    const entry = { at: Date.now(), level, scope, message: message2, ...data && Object.keys(data).length ? { data } : {} };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    const line = redactSecrets(`[${this.source}] ${scope}: ${message2}${data ? ` ${JSON.stringify(data)}` : ""}`);
    if (level === "error") console.error(`\u2716 ${line}`);
    else if (level === "warn") console.warn(`\u26A0 ${line}`);
    else console.info(line);
    return entry;
  }
  info(scope, message2, data) {
    return this.push("info", scope, message2, data);
  }
  /**
   * 限流的 info：同 `key` 在 `ms` 内只记一条，并把这段时间里的次数带在 `n` 上。
   *
   * 用于**成功**路径（面板每 3 秒的轮询、每次扫描）：它们数量大、信息量低，会把自己之外的一切冲出
   * 缓冲区。失败永远不经过这里——那才是要留住的。
   */
  infoThrottled(key, scope, message2, data = {}, ms = 3e4) {
    const now = Date.now();
    const last = this.throttle.get(key);
    if (last && now - last.at < ms) {
      last.suppressed += 1;
      return;
    }
    const suppressed = last?.suppressed ?? 0;
    this.throttle.set(key, { at: now, suppressed: 0 });
    return this.push("info", scope, message2, { ...data, ...suppressed ? { sinceLast: suppressed } : {} });
  }
  warn(scope, message2, data) {
    return this.push("warn", scope, message2, data);
  }
  error(scope, message2, data) {
    return this.push("error", scope, message2, data);
  }
  list() {
    return [...this.entries];
  }
  clear() {
    this.entries = [];
  }
  /**
   * 把另一半的日志并进来（客户端半 → 宿主半）。
   *
   * 按 (时间, scope, message) 去重：客户端半会反复推同一批（每次推送带全量环形缓冲），不去重的话
   * 报告里同一件事会重复几十遍，把真正有用的几行埋掉。
   */
  adopt(entries, source) {
    const keyOf = (at, scope, message2) => `${at}|${scope}|${message2}`;
    const seen = new Set(this.entries.map((entry) => keyOf(entry.at, entry.scope, entry.message)));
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
};
function sharedLog(source) {
  const registry = globalThis;
  const logs = registry.__dshDiagLogs ??= /* @__PURE__ */ new Map();
  const known = logs.get(source);
  if (known) return known;
  const created = new DiagLog(source);
  logs.set(source, created);
  return created;
}
function logRpc(log, endpoint, outcome) {
  if (outcome.ok) {
    log.infoThrottled(`rpc:${endpoint}`, "rpc", `${endpoint} ok`, { ms: outcome.ms });
    return;
  }
  log.warn("rpc", `${endpoint} \u5931\u8D25`, { ms: outcome.ms, error: outcome.error ?? "\uFF08\u6CA1\u6709\u9519\u8BEF\u4FE1\u606F\uFF09" });
}
var CONSUMER_KEY = "mesh.diag.consumer";
var shortId = () => Math.floor(Math.random() * 4294967295).toString(16).padStart(8, "0");
function consumerId(storage = typeof localStorage === "undefined" ? void 0 : localStorage) {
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
function formatReport(input) {
  const head = [
    `# ${input.plugin} \u8BCA\u65AD\u62A5\u544A`,
    `\u751F\u6210\u65F6\u95F4\uFF1A${(/* @__PURE__ */ new Date()).toISOString()}`,
    `consumer \u7AEF id\uFF1A${input.consumerId ?? "\uFF08\u672A\u77E5\uFF1A\u8FD9\u4E00\u534A\u6CA1\u62FF\u5230\uFF09"}`,
    `\u5BBF\u4E3B\u7AEF id\uFF1A${input.hostId ?? "\uFF08\u672A\u77E5\uFF09"}`,
    `\u7248\u672C\uFF1A${input.version}`,
    ...Object.entries(input.extra ?? {}).map(([key, value]) => `${key}\uFF1A${typeof value === "string" ? value : JSON.stringify(value)}`)
  ];
  const lines2 = input.entries.map((entry) => {
    const stamp = new Date(entry.at).toISOString().slice(11, 23);
    const level = entry.level === "error" ? "E" : entry.level === "warn" ? "W" : "I";
    return `${stamp} [${level}] ${entry.scope}: ${entry.message}${entry.data ? ` ${JSON.stringify(entry.data)}` : ""}`;
  });
  return redactSecrets([...head, "", "## \u65E5\u5FD7\uFF08\u65F6\u95F4\u987A\u5E8F\uFF09", ...lines2, ""].join("\n"));
}

// src/pro-tester/host/diagnostics.ts
var PLUGIN_VERSION = true ? "0.1.1" : "0.0.0-dev";
var BUILD_MARKER = `pro-tester-host ${(/* @__PURE__ */ new Date()).toISOString()}`;
var diag = sharedLog("pro-tester-host");
var BUNDLE_PATH = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return "";
  }
})();
var hostBuild = () => describeHostBuild({ marker: BUILD_MARKER, bundlePath: BUNDLE_PATH, loadedAt: Date.now(), loadedMtime: bundleMtime(BUNDLE_PATH) });

// src/utils/rpc-channel.ts
var MAX_BODY_BYTES = 1024 * 1024;
var watchdogMs = () => Number(process.env.MESH_RPC_WATCHDOG_MS ?? 2e4);
function installRpcChannel(input) {
  const { ctx, channel, dispatch: dispatch2, label, log } = input;
  let live = false;
  let via = "none";
  const direct = ctx;
  const readDirect = (read2) => {
    try {
      return read2();
    } catch {
      return void 0;
    }
  };
  const directScope = {
    webServer: readDirect(() => direct.webServer),
    connection: readDirect(() => direct.connection)
  };
  const tryRegister = (scope) => {
    const webServer = scope.webServer;
    const connection = scope.connection;
    const fence2 = connection?.requestRejection;
    if (typeof webServer?.register !== "function" || typeof fence2 !== "function") {
      log.warn("rpc", `${channel} \u8FD9\u6761 context \u4E0A\u770B\u4E0D\u5230 webServer/\u4FE1\u4EFB\u68C0\u67E5`, { webServer: typeof webServer?.register === "function", requestRejection: typeof fence2 === "function" });
      return false;
    }
    try {
      webServer.register({ kind: "prefix", path: channel, handler: makeOwnHandler({ channel, dispatch: dispatch2, label, fence: fence2, connection, log }) });
      log.info("rpc", `${channel} \u5DF2\u6CE8\u518C\uFF08\u63D2\u4EF6\u81EA\u5DF1\u7684\u8DEF\u7531\uFF09`);
      live = true;
      via = "own";
      return true;
    } catch (error) {
      const text2 = error instanceof Error ? error.message : String(error);
      if (/duplicate/i.test(text2)) {
        log.info("rpc", `${channel} \u5DF2\u7531\u5176\u4ED6\u5B9E\u4F8B\u6CE8\u518C`, { detail: text2 });
        live = true;
        via = "own";
        return true;
      }
      log.warn("rpc", `${channel} \u81EA\u5DF1\u6302\u8DEF\u7531\u5931\u8D25`, { error: text2 });
      return false;
    }
  };
  if (tryRegister(directScope)) {
    finish();
    return;
  }
  input.scopedToServices(ctx, ["connection", "webServer"], (scoped) => {
    if (tryRegister(scoped)) return;
    try {
      scoped.connection?.rpc?.handle(channel, dispatch2);
      log.info("rpc", `${channel} \u5DF2\u6CE8\u518C\uFF08DSH connection\uFF09`);
      live = true;
      via = "connection";
    } catch (error) {
      log.error("rpc", `${channel} \u4E09\u79CD\u6CE8\u518C\u65B9\u5F0F\u90FD\u5931\u8D25`, { error: error instanceof Error ? error.message : String(error), hint: "\u5BA2\u6237\u7AEF\u4F1A\u770B\u5230 HTTP 405" });
    }
  });
  finish();
  function finish() {
    const watchdog = setTimeout(() => {
      if (live) return;
      const reason = "\u6CE8\u518C\u672A\u5B8C\u6210\uFF1Aconnection/webServer \u81F3\u5C11\u7F3A\u4E00\u4E2A\uFF0C\u6216\u51E0\u79CD\u6CE8\u518C\u65B9\u5F0F\u90FD\u5931\u8D25\uFF08\u8BE6\u89C1 rpc \u65E5\u5FD7\u884C\uFF09";
      log.error("rpc", `${channel} \u8D85\u65F6\u4ECD\u672A\u6CE8\u518C\u6210\u529F\uFF08\u5BA2\u6237\u7AEF\u4F1A\u770B\u5230 HTTP 405\uFF09`, { afterMs: watchdogMs() });
      input.onFailure?.(reason);
    }, watchdogMs());
    /* 变异：去掉 watchdog 的 unref（原样：watchdog.unref?.();） */
  }
}
function makeOwnHandler(input) {
  const { channel, dispatch: dispatch2, label, fence: fence2, connection, log } = input;
  return async (request, response) => {
    if ((request.method ?? "GET") !== "POST") {
      log.warn("rpc", `${channel} \u6536\u5230\u975E POST \u8BF7\u6C42\uFF08\u56DE 404\uFF09`, { method: request.method ?? "GET", url: request.url });
      response.writeHead(404);
      response.end("not found");
      return;
    }
    const rejection = fence2.call(connection, request);
    if (rejection !== void 0) {
      log.warn("rpc", `${channel} \u88AB\u4FE1\u4EFB\u68C0\u67E5\u6321\u4E0B\uFF08\u56DE ${rejection}\uFF09`, { status: rejection, url: request.url });
      response.writeHead(rejection);
      response.end(rejection === 401 ? "unauthorized" : "forbidden");
      return;
    }
    const endpoint = new URL(request.url ?? "/", "http://dsh.internal").pathname.slice(channel.length).replace(/^\//, "");
    const body = await readBody(request);
    if (body === void 0) {
      log.warn("rpc", `${channel} \u8BF7\u6C42\u4F53\u8FC7\u5927\uFF08\u56DE 413\uFF09`, { url: request.url });
      response.writeHead(413, { connection: "close" });
      response.end();
      return;
    }
    let envelope;
    try {
      envelope = JSON.parse(body);
    } catch {
      envelope = void 0;
    }
    const rpcId = typeof envelope?.rpcId === "string" ? envelope.rpcId : "invalid";
    const reply = (result) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "server-response", rpcId, result }));
    };
    if (!envelope || envelope.type !== "client-request" || typeof envelope.method !== "string") {
      log.warn("rpc", `${channel} \u6536\u5230\u7684\u4E0D\u662F client-request \u4FE1\u5C01`, { rpcId, type: envelope?.type ?? null, url: request.url });
      reply({ ok: false, error: { code: "gateway/bad-request", message: "invalid client-request envelope", details: {} } });
      return;
    }
    if (endpoint === "" || envelope.method !== endpoint) {
      log.warn("rpc", `${channel} \u7AEF\u70B9\u4E0E\u65B9\u6CD5\u5BF9\u4E0D\u4E0A\uFF08\u5BA2\u6237\u7AEF\u62FC\u9519\u4E86\uFF1F\uFF09`, { rpcId, method: envelope.method, endpoint });
      reply({ ok: false, error: { code: "gateway/bad-request", message: `method ${JSON.stringify(String(envelope.method))} does not match endpoint ${JSON.stringify(endpoint)}`, details: {} } });
      return;
    }
    try {
      reply(await dispatch2(envelope.method, envelope.payload));
    } catch (error) {
      reply({ ok: false, error: { code: `${label}/error`, message: error instanceof Error ? error.message : String(error), details: {} } });
    }
  };
}
function readBody(request) {
  return new Promise((resolve8) => {
    const chunks = [];
    let received = 0;
    let done2 = false;
    const finish = (value) => {
      if (!done2) {
        done2 = true;
        resolve8(value);
      }
    };
    const declared = request.headers["content-length"];
    if (typeof declared === "string" && Number(declared) > MAX_BODY_BYTES) {
      finish(void 0);
      return;
    }
    request.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      received += buffer.byteLength;
      if (received > MAX_BODY_BYTES) {
        finish(void 0);
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => finish(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => finish(void 0));
  });
}

// src/utils/host-scope.ts
function scopedToServices(ctx, services, run3) {
  const injectable = ctx;
  if (typeof injectable?.inject === "function") {
    injectable.inject(services, (scoped) => run3(scoped));
    return;
  }
  run3(ctx);
}

// src/pro-tester/persistence/mutations.ts
import { randomUUID } from "node:crypto";

// src/pro-tester/domain/redact.ts
function redactSecrets2(text2) {
  return text2.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer <redacted>").replace(/([\w-]*(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]*"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, "$1<redacted>").replace(/\bendpoint_[A-Za-z0-9._-]{8,}\b/g, "endpoint_<redacted>").replace(/(sup_[a-z0-9]{6,32})/g, (match) => match).replace(/(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, "dsh-auth-<redacted>");
}

// src/pro-tester/domain/run.ts
var EMPTY_RUN = (id, title, scope) => ({
  id,
  title,
  scope,
  phase: "scout",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  tasks: [],
  findings: [],
  evidence: [],
  plan: { unit: [], e2e: [] },
  events: []
});
var PHASES = [
  { id: "scout", label: "\u4FA6\u5BDF", hint: "\u5148\u770B\u771F\u5B9E\u5165\u53E3\u4E0E\u771F\u5B9E\u6570\u636E\uFF0C\u4E0D\u731C" },
  { id: "dispatch", label: "\u5E76\u884C\u5206\u6D3E", hint: "\u6309\u6A21\u5757\u5207\u7247\uFF0C\u591A\u4E2A\u5B50\u4EE3\u7406\u540C\u65F6\u8DD1" },
  { id: "verify", label: "\u9A8C\u8BC1", hint: "\u6BCF\u6761\u53D1\u73B0\u90FD\u8981\u6709\u8DD1\u8FC7\u7684\u547D\u4EE4\u4E0E\u8F93\u51FA" },
  { id: "report", label: "\u62A5\u544A", hint: "\u53EF\u590D\u73B0 bug \u5217\u8868 + \u65B9\u6848 + \u6539\u8FDB\u610F\u89C1" }
];
function directionOf(run3, source) {
  const task = run3.tasks.find((candidate) => candidate.id === source);
  return task?.strategyLabel ?? (source === "host" ? HOST_DIRECTION : CUSTOM_DIRECTION);
}
var HOST_DIRECTION = "\u5BBF\u4E3B";
var CUSTOM_DIRECTION = "\u81EA\u5B9A\u4E49\u63A2\u9488";
function isTaskActive(task) {
  return task.state === "queued" || task.state === "running";
}
function hasActiveTasks(run3) {
  return run3.tasks.some(isTaskActive);
}
function taskOutcome(task) {
  if (task.state === "queued" || task.state === "running") return "active";
  return task.state;
}
function taskSucceeded(task) {
  return taskOutcome(task) === "ok";
}
function taskFailed(task) {
  const outcome = taskOutcome(task);
  return outcome === "failed" || outcome === "aborted";
}
function taskTally(tasks) {
  const tally = { total: tasks.length, ok: 0, failed: 0, aborted: 0, active: 0 };
  for (const task of tasks) {
    const outcome = taskOutcome(task);
    if (outcome === "active") tally.active += 1;
    else tally[outcome] += 1;
  }
  return tally;
}
function tallyLine(tally) {
  const parts = [];
  if (tally.ok) parts.push(`\u5B8C\u6210 ${tally.ok}`);
  if (tally.failed) parts.push(`\u5931\u8D25 ${tally.failed}`);
  if (tally.aborted) parts.push(`\u5DF2\u4E2D\u6B62 ${tally.aborted}`);
  if (tally.active) parts.push(`\u5728\u8DD1 ${tally.active}`);
  return `\u63A2\u9488 ${tally.total} \u4E2A${parts.length ? `\uFF08${parts.join(" / ")}\uFF09` : ""}`;
}
function phaseFor(run3) {
  if (hasActiveTasks(run3)) return "dispatch";
  if (run3.tasks.length || run3.findings.length) return run3.reportAt ? "done" : "verify";
  return "scout";
}
function syncPhase(run3) {
  run3.phase = phaseFor(run3);
  return run3;
}
function latestAttempts(run3) {
  const byKey = /* @__PURE__ */ new Map();
  for (const task of run3.tasks) {
    const key = task.strategy ? `strategy:${task.strategy}` : `task:${task.id}`;
    const known = byKey.get(key);
    if (known) {
      known.task = task;
      known.attempts += 1;
    } else {
      byKey.set(key, { task, attempts: 1 });
    }
  }
  return [...byKey.values()];
}
function formatMs(ms) {
  const seconds = Math.max(0, Math.round(ms / 1e3));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

// src/pro-tester/domain/types.ts
var FINDING_KINDS = ["bug", "architecture", "implementation", "duplication", "test-gap", "risk", "dead-code"];
var SEVERITIES = ["blocker", "major", "minor", "nit"];
var TASK_STATES = ["queued", "running", "ok", "failed", "aborted"];
var CHECK_STATUSES = ["fixed", "unfixed", "unclear", "obsolete"];
var MAX_EVENTS = 300;
var MAX_EVIDENCE = 200;
var MAX_OUTPUT_CHARS = 8e3;

// src/pro-tester/domain/evidence.ts
function evidenceLevelOf(input) {
  if (input.executed === false) return "static";
  const command = (input.command ?? "").trim();
  const output = (input.output ?? "").trim();
  return command.length > 0 && output.length > 0 ? "verified" : "static";
}
function isDecisive(evidence) {
  return evidenceLevelOf(evidence) === "verified";
}
function isReproducible(finding) {
  return finding.evidenceLevel === "verified" && finding.evidenceIds.length > 0;
}
var EVIDENCE_LEVEL_LABEL = { verified: "\u5DF2\u9A8C\u8BC1", static: "\u4EC5\u9759\u6001" };
function evidenceLevelLabel(level) {
  return EVIDENCE_LEVEL_LABEL[level];
}
function clipOutput(text2, limit = MAX_OUTPUT_CHARS) {
  if (text2.length <= limit) return { text: text2, truncated: false };
  const head = Math.ceil(limit * 0.6);
  const tail = limit - head;
  return { text: `${text2.slice(0, head)}
\u2026\uFF08\u4E2D\u95F4\u7701\u7565 ${text2.length - limit} \u5B57\u7B26\uFF09\u2026
${text2.slice(-tail)}`, truncated: true };
}

// src/pro-tester/domain/case.ts
var CASE_DIR = ".pro-tester";
var CASE_OUTCOMES = ["caught", "passed", "timeout", "not-run"];
function isCaseOutcome(value) {
  return typeof value === "string" && CASE_OUTCOMES.includes(value);
}
function caseOutcomeLabel(outcome) {
  switch (outcome) {
    case "caught":
      return "\u6293\u4F4F\u73B0\u8C61";
    case "passed":
      return "\u901A\u8FC7";
    case "timeout":
      return "\u8D85\u65F6";
    case "not-run":
      return "\u6CA1\u8DD1\u8D77\u6765";
  }
}
function caseOutcomeNote(outcome) {
  switch (outcome) {
    case "caught":
      return "\u65AD\u8A00\u5931\u8D25\uFF1A\u73B0\u8C61\u88AB\u8FD9\u6761\u7528\u4F8B\u6293\u4F4F\u4E86\uFF0C\u90A3\u6BB5\u8F93\u51FA\u5C31\u662F\u8BC1\u636E\u3002";
    case "passed":
      return "\u901A\u8FC7\uFF1A\u8FD9\u6761\u8DEF\u5F84\u5F53\u524D\u6CA1\u95EE\u9898\u2014\u2014\u53EF\u80FD\u5DF2\u7ECF\u4FEE\u597D\u4E86\uFF0C\u53EF\u4EE5\u590D\u6838\u4E00\u6B21\u3002";
    case "timeout":
      return "\u8D85\u65F6\uFF1A\u5BBF\u4E3B\u628A\u5B83\u8FDE\u540C\u6574\u7EC4\u5B50\u8FDB\u7A0B\u6740\u6389\u4E86\u2014\u2014\u8FD9\u6761\u7528\u4F8B\u6CA1\u7ED9\u51FA\u7ED3\u8BBA\uFF0C\u8981\u4E48\u7ED9\u5B83\u81EA\u5DF1\u7684\u8D85\u65F6\u3001\u8981\u4E48\u7F29\u5C0F\u8303\u56F4\u518D\u8DD1\u3002";
    case "not-run":
      return "\u6CA1\u8DD1\u8D77\u6765\uFF1A\u547D\u4EE4\u4E0D\u5B58\u5728 / \u4E0D\u53EF\u6267\u884C / \u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5728\u2014\u2014\u8FD9\u4E00\u6761\u4E0D\u6784\u6210\u4EFB\u4F55\u8BC1\u636E\uFF0C\u5148\u628A\u8DD1\u6CD5\u4FEE\u5BF9\u3002";
  }
}
function outcomeOfRun(raw) {
  if (raw.started === false || raw.exitCode === 126 || raw.exitCode === 127) return "not-run";
  if (raw.timedOut === true || raw.exitCode === 124) return "timeout";
  return raw.exitCode === 0 ? "passed" : "caught";
}
function caseOutcomeOf(run3) {
  if (!run3) return void 0;
  return run3.outcome ?? outcomeOfRun({ exitCode: run3.exitCode });
}
function normalizeCase(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
  const item = raw;
  const code = typeof item.code === "string" ? item.code : "";
  const target = typeof item.target === "string" && item.target.trim() ? item.target.trim() : void 0;
  const command = typeof item.command === "string" && item.command.trim() ? item.command.trim() : void 0;
  const run3 = normalizeCaseRun(item.run);
  if (!code.trim() && !target && !command && !run3) return void 0;
  return { code, ...target ? { target } : {}, ...command ? { command } : {}, ...run3 ? { run: run3 } : {} };
}
function normalizeCaseRun(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
  const run3 = raw;
  if (typeof run3.evidenceId !== "string" || !run3.evidenceId) return void 0;
  return {
    at: typeof run3.at === "number" && Number.isFinite(run3.at) ? run3.at : 0,
    exitCode: typeof run3.exitCode === "number" && Number.isFinite(run3.exitCode) ? run3.exitCode : 1,
    evidenceId: run3.evidenceId,
    command: typeof run3.command === "string" ? run3.command : "",
    ...isCaseOutcome(run3.outcome) ? { outcome: run3.outcome } : {}
  };
}
function isRunnable(item) {
  return typeof item?.code === "string" && item.code.trim().length > 0;
}
function caseOf(finding) {
  return finding.case && isRunnable(finding.case) ? finding.case : void 0;
}
function mergeCase(before, incoming) {
  if (!before) return incoming;
  if (before.run) return before;
  const target = incoming.target ?? before.target;
  const command = incoming.command ?? before.command;
  return {
    code: incoming.code.trim() ? incoming.code : before.code,
    ...target ? { target } : {},
    ...command ? { command } : {},
    ...incoming.run ? { run: incoming.run } : {}
  };
}
function caseStats(findings) {
  let runnable = 0;
  let ran = 0;
  let caught = 0;
  let passing = 0;
  let timeout = 0;
  let notRun = 0;
  for (const finding of findings) {
    if (!isRunnable(finding.case)) continue;
    runnable += 1;
    const outcome = caseOutcomeOf(finding.case?.run);
    if (!outcome) continue;
    ran += 1;
    if (outcome === "caught") caught += 1;
    else if (outcome === "passed") passing += 1;
    else if (outcome === "timeout") timeout += 1;
    else notRun += 1;
  }
  return { total: findings.length, runnable, missing: findings.length - runnable, ran, caught, passing, timeout, notRun };
}

// src/pro-tester/persistence/events.ts
function pushEvent(run3, phase, message2, data) {
  run3.events.push({ at: Date.now(), phase, message: message2, ...data ? { data } : {} });
  if (run3.events.length > MAX_EVENTS) run3.events.splice(0, run3.events.length - MAX_EVENTS);
  run3.updatedAt = Date.now();
  return syncPhase(run3);
}

// src/pro-tester/persistence/evict.ts
var EVICTION_NOTICE_STEP = 100;
var droppedSinceNotice = /* @__PURE__ */ new WeakMap();
function evictEvidence(run3) {
  if (run3.evidence.length <= MAX_EVIDENCE) return;
  const dropped = run3.evidence.splice(0, run3.evidence.length - MAX_EVIDENCE);
  const gone = new Set(dropped.map((item) => item.id));
  const downgraded = [];
  for (const finding of run3.findings) {
    if (!finding.evidenceIds.some((id) => gone.has(id))) continue;
    finding.evidenceIds = finding.evidenceIds.filter((id) => !gone.has(id));
    if (!finding.evidenceIds.length && finding.evidenceLevel === "verified") {
      finding.evidenceLevel = "static";
      downgraded.push(finding.id);
    }
  }
  for (const task of run3.tasks) {
    if (task.evidenceIds.some((id) => gone.has(id))) task.evidenceIds = task.evidenceIds.filter((id) => !gone.has(id));
  }
  let cleanedChecks = 0;
  for (const result of Object.values(run3.checklist?.results ?? {})) {
    if (!result.evidenceIds?.some((id) => gone.has(id))) continue;
    result.evidenceIds = result.evidenceIds.filter((id) => !gone.has(id));
    cleanedChecks += 1;
  }
  const pending = (droppedSinceNotice.get(run3) ?? 0) + dropped.length;
  if (downgraded.length || cleanedChecks) {
    droppedSinceNotice.set(run3, 0);
    const pieces = [`\u6700\u8001\u7684 ${pending} \u6761\u88AB\u4E22\u5F03`];
    if (downgraded.length) pieces.push(`${downgraded.length} \u6761\u53D1\u73B0\u5931\u53BB\u4E86\u552F\u4E00\u7684\u8BC1\u636E\uFF0C\u5DF2\u5982\u5B9E\u964D\u56DE"\u4EC5\u9759\u6001"`);
    if (cleanedChecks) pieces.push(`${cleanedChecks} \u6761\u590D\u6838\u7ED3\u8BBA\u91CC\u88AB\u9A71\u9010\u7684\u8BC1\u636E\u5F15\u7528\u5DF2\u540C\u6B65\u6E05\u6389`);
    pushEvent(run3, "note", `\u8BC1\u636E\u8D85\u8FC7\u4E0A\u9650\uFF08${MAX_EVIDENCE} \u6761\uFF09\uFF0C${pieces.join("\uFF1B")}`, {
      dropped: pending,
      ...downgraded.length ? { downgraded } : {},
      ...cleanedChecks ? { cleanedChecks } : {}
    });
    return;
  }
  if (pending >= EVICTION_NOTICE_STEP) {
    droppedSinceNotice.set(run3, 0);
    pushEvent(run3, "note", `\u8BC1\u636E\u8D85\u8FC7\u4E0A\u9650\uFF08${MAX_EVIDENCE} \u6761\uFF09\uFF1A\u7D2F\u8BA1\u4E22\u5F03\u6700\u8001\u7684 ${pending} \u6761\uFF08\u5176\u4F59\u53D1\u73B0\u7684\u8BC1\u636E\u4ECD\u7136\u5B8C\u6574\uFF09`, { dropped: pending });
    return;
  }
  droppedSinceNotice.set(run3, pending);
}

// src/pro-tester/persistence/mutations.ts
var newId = (prefix) => `${prefix}_${randomUUID().slice(0, 8)}`;
var planItemId = () => newId("plan");
function createRun(title, scope) {
  return EMPTY_RUN(newId("run"), title, scope);
}
function recordEvidence(run3, input) {
  const clipped = clipOutput(redactSecrets2(input.output));
  const evidence = {
    id: newId("ev"),
    command: redactSecrets2(input.command),
    ...input.cwd ? { cwd: input.cwd } : {},
    ...input.exitCode === void 0 ? {} : { exitCode: input.exitCode },
    output: clipped.text,
    ...clipped.truncated ? { truncated: true } : {},
    at: Date.now(),
    source: input.source
  };
  run3.evidence.push(evidence);
  evictEvidence(run3);
  return evidence;
}
var FindingRefused = class extends Error {
  constructor(message2) {
    super(message2);
    this.name = "FindingRefused";
  }
};
function recordFinding(run3, input, now = Date.now()) {
  const title = input.title.trim();
  if (!title) throw new FindingRefused('\u53D1\u73B0\u5FC5\u987B\u6709\u6807\u9898\uFF1A\u4E00\u53E5\u8BDD\u8BF4\u6E05"\u54EA\u91CC\u3001\u4EC0\u4E48\u73B0\u8C61"\u3002');
  if (!input.cause.trim()) throw new FindingRefused("\u53D1\u73B0\u5FC5\u987B\u5199\u6839\u56E0\uFF08\u5177\u4F53\u5230 file:line \u4E0E\u90A3\u53E5\u5224\u65AD\uFF09\u3002\u53EA\u8BF4\u73B0\u8C61\u4E0D\u53EB\u53D1\u73B0\u3002");
  const evidenceIds = [...input.evidenceIds ?? []];
  const inline = input.evidence;
  let inlineArchived;
  if (inline && ((inline.command ?? "").trim().length > 0 || (inline.output ?? "").trim().length > 0)) {
    inlineArchived = recordEvidence(run3, {
      command: inline.command ?? "",
      ...inline.cwd ? { cwd: inline.cwd } : {},
      ...inline.exitCode === void 0 ? {} : { exitCode: inline.exitCode },
      output: inline.output ?? "",
      source: input.source
    });
    evidenceIds.push(inlineArchived.id);
  }
  const decisive = [inlineArchived, ...evidenceIds.map((id) => run3.evidence.find((item2) => item2.id === id))].find((item2) => item2 !== void 0 && isDecisive(item2));
  const level = evidenceLevelOf({ executed: decisive !== void 0, command: decisive?.command, output: decisive?.output });
  const item = normalizeCase(input.case);
  const existing = run3.findings.find((finding2) => finding2.title === title && finding2.where === input.where);
  if (existing) {
    for (const id of evidenceIds) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    if (item) existing.case = mergeCase(existing.case, item);
    if (level === "verified" && existing.evidenceLevel === "static") {
      existing.evidenceLevel = "verified";
      existing.repro = input.repro?.length ? input.repro : existing.repro;
      if (input.observed) existing.observed = input.observed;
      if (input.evidence?.exitCode !== void 0) existing.at = now;
    }
    run3.updatedAt = now;
    syncPhase(run3);
    return { finding: existing, duplicate: true };
  }
  const finding = {
    id: newId("f"),
    title,
    kind: input.kind,
    severity: input.severity,
    area: input.area.trim() || "\u672A\u5206\u7C7B",
    ...input.where ? { where: input.where } : {},
    evidenceLevel: level,
    repro: (input.repro ?? []).map((step) => step.trim()).filter(Boolean),
    ...input.expected ? { expected: input.expected } : {},
    ...input.observed ? { observed: input.observed } : {},
    cause: input.cause.trim(),
    ...input.fix ? { fix: input.fix } : {},
    ...input.test ? { test: input.test } : {},
    ...item ? { case: item } : {},
    evidenceIds,
    source: input.source,
    at: now
  };
  run3.findings.push(finding);
  run3.updatedAt = now;
  syncPhase(run3);
  return { finding, duplicate: false };
}
function startTask(run3, input) {
  const task = {
    id: newId("t"),
    label: input.label,
    area: input.area,
    prompt: input.prompt,
    state: "queued",
    provider: input.provider,
    startedAt: Date.now(),
    ...input.strategy ? { strategy: input.strategy } : {},
    ...input.strategyLabel ? { strategyLabel: input.strategyLabel } : {},
    ...input.checkOf ? { checkOf: input.checkOf } : {},
    findingIds: [],
    evidenceIds: [],
    commandsRun: 0
  };
  run3.tasks.push(task);
  run3.updatedAt = Date.now();
  syncPhase(run3);
  return task;
}
function settleTask(run3, task, patch) {
  Object.assign(task, patch, { endedAt: Date.now() });
  run3.updatedAt = Date.now();
  syncPhase(run3);
}
var ORPHAN_REASON = "\u8FD9\u6B21\u5206\u6D3E\u5728\u5BBF\u4E3B\u91CD\u542F/\u91CD\u8F7D\u65F6\u65AD\u4E86\uFF1A\u8FD9\u4E2A\u63A2\u9488\u7684\u7ED3\u679C\u6CA1\u6709\u56DE\u6765\u3002\u53EF\u4EE5\u91CD\u8DD1\u8FD9\u4E2A\u65B9\u5411\uFF08\u9762\u677F\u4E0A\u7684\u300C\u91CD\u8DD1\u300D\uFF09\u3002";
function settleOrphans(run3, reason = ORPHAN_REASON) {
  const orphans = run3.tasks.filter(isTaskActive);
  for (const task of orphans) settleTask(run3, task, { state: "failed", error: reason });
  return orphans.length;
}
function markReported(run3, reportPath, refreshed = true, at = Date.now()) {
  if (refreshed || run3.reportAt === void 0) {
    run3.reportAt = at;
    run3.reportWrittenAt = at;
  }
  if (reportPath) run3.reportPath = reportPath;
  return syncPhase(run3);
}
function recordCheckResult(run3, findingId, result) {
  const checklist = run3.checklist ??= {};
  checklist.results = { ...checklist.results ?? {} };
  checklist.results[findingId] = {
    status: result.status,
    at: Date.now(),
    ...result.note ? { note: result.note } : {},
    ...result.evidenceIds?.length ? { evidenceIds: result.evidenceIds } : {},
    ...result.taskId ? { taskId: result.taskId } : {}
  };
  checklist.checkedAt = Date.now();
  run3.updatedAt = Date.now();
}
function dismissChecks(run3, ids, dismissed = true) {
  const checklist = run3.checklist ??= {};
  const current = new Set(checklist.dismissed ?? []);
  for (const id of ids) {
    if (dismissed) current.add(id);
    else current.delete(id);
  }
  checklist.dismissed = [...current];
  run3.updatedAt = Date.now();
}

// src/pro-tester/domain/panel-payload.ts
var PANEL_TASK_FIELDS = [
  "id",
  "label",
  "area",
  "state",
  "provider",
  "startedAt",
  "endedAt",
  "strategy",
  "strategyLabel",
  "summary",
  "findingIds",
  "evidenceIds",
  "commandsRun",
  "error",
  "childId"
];
function panelTask(task) {
  const picked = {};
  for (const field of PANEL_TASK_FIELDS) picked[field] = task[field];
  return picked;
}
function panelRun(run3) {
  if (!run3) return null;
  return structuredClone({ ...run3, tasks: run3.tasks.map(panelTask) });
}
function panelRevision(run3, storeRevision) {
  return `${storeRevision}.${run3?.id ?? ""}.${run3?.updatedAt ?? 0}`;
}

// src/pro-tester/git/targets.ts
import { realpathSync } from "node:fs";
import { resolve as resolve2, relative as relative2 } from "node:path";

// src/pro-tester/git/exec.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var run = promisify(execFile);
var activeGitReads = 0;
var peakGitReads = 0;
var waitingSlots = [];
var GIT_CONCURRENCY = 4;
async function acquireSlot() {
  if (activeGitReads < GIT_CONCURRENCY) {
    activeGitReads += 1;
    return;
  }
  await new Promise((resolve8) => waitingSlots.push(resolve8));
}
function releaseSlot() {
  const next = waitingSlots.shift();
  if (next) {
    next();
    return;
  }
  activeGitReads -= 1;
}
async function git(cwd, args, maxBuffer = 4 * 1024 * 1024) {
  await acquireSlot();
  if (activeGitReads > peakGitReads) peakGitReads = activeGitReads;
  try {
    const { stdout } = await run("git", ["-c", "core.quotePath=false", ...args], { cwd, maxBuffer, windowsHide: true });
    return stdout;
  } finally {
    releaseSlot();
  }
}
async function mapPool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (; ; ) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
async function gitRead(root, args) {
  return git(root, args);
}
function message(error) {
  if (error && typeof error === "object") {
    const stderr = error.stderr;
    if (typeof stderr === "string" && stderr.trim()) return stderr.trim().split("\n")[0];
    const text2 = error.message;
    if (typeof text2 === "string") return text2.split("\n")[0];
  }
  return String(error);
}

// src/pro-tester/git/scan.ts
import { readdirSync, existsSync, statSync as statSync2 } from "node:fs";
import { join, basename, sep } from "node:path";

// src/pro-tester/domain/skip-dirs.ts
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "build", "out", "target", "vendor", "lib", "coverage", ".git", ".venv", "venv", "__pycache__"]);
var ARTIFACT_DIRS = [".pro-tester", ".probes"];
function isArtifactPath(relativePath) {
  const clean = relativePath.replace(/^\.\//, "").replace(/\/+$/, "");
  return ARTIFACT_DIRS.some((dir) => clean === dir || clean.startsWith(`${dir}/`));
}

// src/pro-tester/git/parse.ts
function parseStatus(porcelain) {
  const lines2 = porcelain.split("\n").filter((line) => line.length > 0).filter((line) => !isArtifactPath(statusPath(line)));
  if (!lines2.length) return null;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const sample = [];
  for (const line of lines2) {
    const code = line.slice(0, 2);
    if (code === "??") untracked += 1;
    else {
      if (code[0] !== " " && code[0] !== "?" && code[0] !== "!") staged += 1;
      if (code[1] !== " " && code[1] !== "?" && code[1] !== "!") unstaged += 1;
    }
    if (sample.length < 8) sample.push(statusPath(line));
  }
  return { staged, unstaged, untracked, files: lines2.length, sample };
}
function statusPath(line) {
  const rest = line.slice(3);
  const path = isRenameLike(line.slice(0, 2)) ? afterRenameArrow(rest) : rest;
  return unquotePath(path.trim());
}
var isRenameLike = (code) => code.includes("R") || code.includes("C");
function afterRenameArrow(rest) {
  let inQuotes = false;
  let split = -1;
  for (let i = 0; i < rest.length; i += 1) {
    const char = rest[i];
    if (inQuotes && char === "\\") {
      i += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && rest.startsWith(" -> ", i)) split = i + 4;
  }
  return split >= 0 ? rest.slice(split) : rest;
}
function unquotePath(path) {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"')) return path;
  const body = path.slice(1, -1);
  const bytes = [];
  const simple = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = body[i + 1];
    if (next === void 0) break;
    i += 1;
    if (next >= "0" && next <= "7") {
      let octal = next;
      while (octal.length < 3 && body[i + 1] !== void 0 && body[i + 1] >= "0" && body[i + 1] <= "7") {
        octal += body[i + 1];
        i += 1;
      }
      bytes.push(parseInt(octal, 8) & 255);
      continue;
    }
    if (simple[next] !== void 0) bytes.push(simple[next]);
  }
  return Buffer.from(bytes).toString("utf8");
}
var lines = (text2) => text2.split("\n").map((line) => line.trim()).filter(Boolean);

// src/pro-tester/git/scan.ts
async function repoRootOf(cwd) {
  try {
    const out = await gitRead(cwd, ["rev-parse", "--show-toplevel"]);
    return out.trim() || null;
  } catch {
    return null;
  }
}
function looksLikeHostDir(cwd) {
  const normalized = `${cwd}${sep}`;
  return normalized.includes(`${sep}.dsh${sep}profiles${sep}`) || normalized.includes(`${sep}node_modules${sep}`);
}
function emptyScanNote(cwd, facts) {
  const reasons = [];
  const exists = existsSync(cwd);
  let isDir = false;
  try {
    isDir = exists && statSync2(cwd).isDirectory();
  } catch {
    isDir = false;
  }
  if (!exists) reasons.push("\u8FD9\u4E2A\u76EE\u5F55\u4E0D\u5B58\u5728");
  else if (!isDir) reasons.push("\u8FD9\u4E0D\u662F\u4E00\u4E2A\u76EE\u5F55");
  else if (!facts.listed) reasons.push("\u8FD9\u4E2A\u76EE\u5F55\u8BFB\u4E0D\u51FA\u6765\uFF08\u6743\u9650\uFF1F\uFF09");
  else if (!facts.enclosing)
    reasons.push("\u5B83\u81EA\u5DF1\u4E0D\u5728\u4EFB\u4F55 git \u4ED3\u5E93\u91CC\uFF08\u5411\u4E0A\u627E\u8FC7\uFF09\uFF0C\u5B83\u4E0B\u9762\u4E00\u5C42\u4E5F\u6CA1\u6709\u5E26 .git \u7684\u5B50\u76EE\u5F55");
  const hostHint = looksLikeHostDir(cwd) ? "\u8FD9\u4E2A\u8DEF\u5F84\u50CF\u662F**\u5BBF\u4E3B\u81EA\u5DF1\u7684**\u76EE\u5F55\uFF08profile \u6216\u67D0\u4E2A\u5305\u7684 node_modules\uFF09\uFF0C\u4E0D\u662F\u4F1A\u8BDD\u5DE5\u4F5C\u533A\u2014\u2014\u591A\u534A\u662F\u8C03\u7528\u65F6\u6CA1\u5E26 cwd\u3001\u56DE\u843D\u5230\u4E86\u5BBF\u4E3B\u8FDB\u7A0B\u7684\u76EE\u5F55\u3002" : "";
  const head = `\u5728 ${cwd} \u91CC\u4E00\u4E2A git \u4ED3\u5E93\u90FD\u6CA1\u627E\u5230${reasons.length ? `\uFF1A${reasons.join("\uFF1B")}` : ""}\u3002`;
  return [head, hostHint, "\u8981\u6D4B\u54EA\u4E2A\u5DE5\u4F5C\u533A\u5C31\u663E\u5F0F\u4F20 cwd\uFF08\u9ED8\u8BA4\u503C\u662F**\u8FD9\u6B21\u8C03\u7528\u6240\u5C5E\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u533A**\uFF09\u3002"].filter(Boolean).join(" ");
}
async function scanRepos(options) {
  const maxRepos = options.maxRepos ?? 12;
  const roots = /* @__PURE__ */ new Set();
  const enclosing = await repoRootOf(options.cwd);
  if (enclosing) roots.add(enclosing);
  let listed = true;
  try {
    for (const entry of readdirSync(options.cwd, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const candidate = join(options.cwd, entry.name);
      if (existsSync(join(candidate, ".git"))) roots.add(candidate);
    }
  } catch {
    listed = false;
  }
  const all = [...roots];
  const chosen = all.slice(0, maxRepos);
  const repos = await mapPool(chosen, GIT_CONCURRENCY, (root) => scanRepo(root, options));
  return {
    cwd: options.cwd,
    repos,
    skipped: Math.max(0, all.length - chosen.length),
    // 空手而归时必须带一句诊断——**空数组不能当成"这里没有仓库"的答案**（见 `parse.ts` 的 `note`）。
    ...repos.length ? {} : { note: emptyScanNote(options.cwd, { enclosing, listed }) }
  };
}
async function scanRepo(root, options = {}) {
  const maxCommits = options.maxCommits ?? 30;
  const maxBranches = options.maxBranches ?? 20;
  const base = { root, name: basename(root) || root, branch: null, uncommitted: null, branches: [], commits: [] };
  try {
    try {
      const head = (await gitRead(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
      base.branch = head && head !== "HEAD" ? head : null;
    } catch (error) {
      const text2 = message(error);
      if (!/ambiguous argument|unknown revision|does not have any commits/i.test(text2)) throw error;
      base.branch = null;
    }
    const statusJob = (async () => {
      try {
        base.uncommitted = parseStatus(await gitRead(root, ["status", "--porcelain"]));
      } catch (error) {
        base.error = `git status \u5931\u8D25\uFF1A${message(error)}`;
      }
    })();
    const branchJob = (async () => {
      try {
        const format = "%(refname:short)	%(objectname:short)	%(subject)	%(committerdate:short)";
        const out = await gitRead(root, ["branch", "--format=" + format, "--sort=-committerdate"]);
        const current = base.branch;
        base.branches = out.split("\n").filter(Boolean).slice(0, maxBranches).map((line) => {
          const [name2 = "", objectname = "", subject = "", date = ""] = line.split("	");
          return { name: name2, current: name2 === current, head: objectname, subject, date };
        });
      } catch (error) {
        base.error = `${base.error ? `${base.error}\uFF1B` : ""}git branch \u5931\u8D25\uFF1A${message(error)}`;
      }
    })();
    const logJob = (async () => {
      try {
        const format = "%H%x09%h%x09%s%x09%an%x09%ad%x09%D";
        const out = await gitRead(root, ["log", `--max-count=${maxCommits}`, "--date=short", "--format=" + format]);
        base.commits = out.split("\n").filter(Boolean).map((line) => {
          const [sha = "", short = "", subject = "", author = "", date = "", refs = ""] = line.split("	");
          return { sha, short, subject, author, date, ...refs.trim() ? { refs: refs.trim() } : {} };
        });
      } catch (error) {
        const text2 = message(error);
        if (!/does not have any commits yet|unknown revision|bad default revision/i.test(text2)) {
          base.error = `${base.error ? `${base.error}\uFF1B` : ""}git log \u5931\u8D25\uFF1A${text2}`;
        }
      }
    })();
    await Promise.all([statusJob, branchJob, logJob]);
  } catch (error) {
    base.error = message(error);
  }
  return base;
}
async function baseBranchOf(root, candidates2 = ["main", "master", "develop", "trunk"]) {
  const found = await mapPool(candidates2, GIT_CONCURRENCY, async (name2) => {
    try {
      await gitRead(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name2}`]);
      return name2;
    } catch {
      return null;
    }
  });
  return found.find((name2) => name2 !== null) ?? null;
}

// src/pro-tester/git/selections.ts
var TARGET_KINDS = ["uncommitted", "commit", "branch"];
function parseSelections(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const selections = [];
  const items = [];
  list.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      items.push({ problem: { index, kind: "", error: `targets[${index}] \u4E0D\u662F\u4E00\u6761\u9009\u62E9\uFF08\u8981 {repo, kind, ref}\uFF09` } });
      return;
    }
    const record = entry;
    const kind = String(record.kind ?? "");
    const ref = typeof record.ref === "string" && record.ref.trim() ? record.ref.trim() : void 0;
    const repo = typeof record.repo === "string" ? record.repo.trim() : "";
    if (!repo) {
      items.push({ problem: { index, kind, ...ref ? { ref } : {}, error: `targets[${index}] \u6CA1\u6709\u4ED3\u5E93\u6839\uFF08repo \u4E3A\u7A7A\uFF09\u2014\u2014\u5C55\u5F00\u4E0D\u51FA\u8303\u56F4\uFF0C\u8BF7\u6307\u540D\u4E00\u4E2A\u4ED3\u5E93\uFF08tester_targets \u8FD4\u56DE\u7684 root\uFF09\u3002` } });
      return;
    }
    if (!TARGET_KINDS.includes(kind)) {
      items.push({ problem: { index, kind, ...ref ? { ref } : {}, error: `targets[${index}] \u7684 kind \u4E0D\u8BA4\u8BC6\uFF1A${kind || "(\u7A7A)"}\uFF08\u53EA\u652F\u6301 uncommitted / commit / branch\uFF09\u3002` } });
      return;
    }
    const selection = { repo, kind, ...ref ? { ref } : {} };
    selections.push(selection);
    items.push({ selection });
  });
  return { selections, items };
}
function problemTarget(problem) {
  const kind = TARGET_KINDS.includes(problem.kind) ? problem.kind : "commit";
  return {
    repo: "",
    name: "(\u6CA1\u6709\u6307\u5B9A\u4ED3\u5E93)",
    kind,
    ...problem.ref ? { ref: problem.ref } : {},
    label: `\u65E0\u6548\u7684\u9009\u62E9\uFF08targets[${problem.index}]\uFF09`,
    commits: [],
    files: [],
    error: problem.error
  };
}

// src/pro-tester/analysis/fs.ts
import { readdirSync as readdirSync2, statSync as statSync3 } from "node:fs";
import { dirname, join as join2, relative, resolve } from "node:path";
var SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|kt|swift)$/;
function isFile(path) {
  try {
    return statSync3(path).isFile();
  } catch {
    return false;
  }
}
function isDirectory(path) {
  try {
    return statSync3(path).isDirectory();
  } catch {
    return false;
  }
}
function isSourceFile(path) {
  return SOURCE_FILE.test(path);
}
var TEST_PATH = /(^|[\\/])(test|tests|__tests__|spec)[\\/]|\.(test|spec)\.[^.]+$/;
function isTestPath(path) {
  return TEST_PATH.test(path);
}
function listAllFilesUnder(dir, limit = 2e3) {
  return listUnder(dir, limit, () => true);
}
function listFilesUnder(dir, limit = 2e3) {
  return listUnder(dir, limit, isSourceFile);
}
function listUnder(dir, limit, keep) {
  const out = [];
  const walk = (current) => {
    if (out.length >= limit) return;
    let entries;
    try {
      entries = readdirSync2(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.name.startsWith(".")) continue;
      const full = join2(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (keep(entry.name)) {
        try {
          if (statSync3(full).isFile()) out.push(full);
        } catch {
        }
      }
    }
  };
  walk(dir);
  return out;
}
function showPath(root, file) {
  const rel = relative(root, file);
  return rel.startsWith("..") ? file : rel;
}
function findRepoRoot(start) {
  let current = resolve(start);
  for (let depth = 0; depth < 12; depth += 1) {
    for (const marker of [".git", "package.json"]) {
      try {
        statSync3(join2(current, marker));
        return current;
      } catch {
      }
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolve(start);
}

// src/pro-tester/git/targets.ts
var MAX_FILES = 200;
var MAX_COMMITS = 100;
var statusPaths = (text2) => text2.split("\n").filter((line) => line.length > 3).map(statusPath).filter(Boolean).filter((path) => !isArtifactPath(path));
async function expandDirs(root, paths) {
  const out = [];
  for (const path of paths) {
    const abs = resolve2(root, path);
    if (!isDirectory(abs)) {
      out.push(path);
      continue;
    }
    for (const file of listAllFilesUnder(abs)) out.push(relative2(root, file));
  }
  return out;
}
async function filesOfCommit(root, sha) {
  const out = await gitRead(root, ["show", "--name-only", "--format=", "--root", sha]);
  return lines(out).filter((path) => !isArtifactPath(path)).slice(0, MAX_FILES);
}
async function commitsOfRange(root, range) {
  const out = await gitRead(root, ["log", `--max-count=${MAX_COMMITS}`, "--format=%H%x09%s", range]);
  return lines(out).map((line) => {
    const [sha = "", subject = ""] = line.split("	");
    return { sha, subject };
  });
}
async function expandTarget(selection, scan) {
  const real = (path) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const repo = scan.repos.find((candidate) => real(candidate.root) === real(selection.repo)) ?? scan.repos.find((candidate) => candidate.name === selection.repo) ?? (scan.repos.length === 1 ? scan.repos[0] : void 0);
  const root = repo?.root ?? selection.repo;
  const name2 = repo?.name ?? root;
  const base = { repo: root, name: name2, kind: selection.kind, ...selection.ref ? { ref: selection.ref } : {}, label: "", commits: [], files: [] };
  try {
    if (selection.kind === "uncommitted") {
      const status = await gitRead(root, ["status", "--porcelain"]);
      base.files = (await expandDirs(root, statusPaths(status))).slice(0, MAX_FILES);
      base.label = `\u672A\u63D0\u4EA4\u6539\u52A8\uFF08${base.files.length} \u4E2A\u6587\u4EF6\uFF09`;
      return base;
    }
    if (selection.kind === "commit") {
      const ref2 = selection.ref ?? "HEAD";
      const sha = (await gitRead(root, ["rev-parse", ref2])).trim();
      const subject = (await gitRead(root, ["log", "-1", "--format=%s", sha])).trim();
      base.ref = sha;
      base.commits = [{ sha, subject }];
      base.files = await filesOfCommit(root, sha);
      base.label = `\u63D0\u4EA4 ${sha.slice(0, 8)} ${subject.slice(0, 60)}\uFF08${base.files.length} \u4E2A\u6587\u4EF6\uFF09`;
      return base;
    }
    const ref = selection.ref ?? repo?.branch ?? "HEAD";
    base.ref = ref;
    const baseBranch = await baseBranchOf(root);
    if (!baseBranch || baseBranch === ref) {
      const sha = (await gitRead(root, ["rev-parse", ref])).trim();
      base.base = baseBranch ?? void 0;
      const single = await singleCommitRange(root, sha, ref);
      base.commits = single.commits;
      base.files = single.files;
      if (single.error) base.error = single.error;
      base.label = single.label(baseBranch);
      return base;
    }
    base.base = baseBranch;
    base.commits = await commitsOfRange(root, `${baseBranch}..${ref}`);
    const out = await gitRead(root, ["diff", "--name-only", `${baseBranch}...${ref}`]);
    base.files = lines(out).filter((path) => !isArtifactPath(path)).slice(0, MAX_FILES);
    base.label = `\u5206\u652F ${ref} \u76F8\u5BF9 ${baseBranch}\uFF08${base.commits.length} \u4E2A\u63D0\u4EA4 / ${base.files.length} \u4E2A\u6587\u4EF6\uFF09`;
    return base;
  } catch (error) {
    base.label = `${selection.kind === "commit" ? "\u63D0\u4EA4" : selection.kind === "branch" ? "\u5206\u652F" : "\u672A\u63D0\u4EA4\u6539\u52A8"} ${selection.ref ?? ""}`.trim();
    base.error = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return base;
  }
}
async function expandSelectionInput(raw, cwd) {
  const { items, selections } = parseSelections(raw);
  if (!items.length) return [];
  const scan = selections.length ? await scanRepos({ cwd }) : { cwd, repos: [], skipped: 0 };
  return mapPool(items, GIT_CONCURRENCY, (item) => "problem" in item ? Promise.resolve(problemTarget(item.problem)) : expandTarget(item.selection, scan));
}
async function singleCommitRange(root, sha, ref) {
  const short = sha.slice(0, 8);
  let commits = [];
  let rangeError;
  try {
    commits = await commitsOfRange(root, `${sha}~1..${ref}`);
  } catch (error) {
    rangeError = message(error);
  }
  let files = [];
  let filesError;
  try {
    files = await filesOfCommit(root, sha);
  } catch (error) {
    filesError = message(error);
  }
  const rootCommit = Boolean(rangeError) && /unknown revision|bad revision|ambiguous argument|does not have any commits/i.test(rangeError);
  if (!rangeError && !filesError) {
    return {
      commits,
      files,
      label: (baseBranch) => baseBranch ? `\u5206\u652F ${ref}\uFF08\u5C31\u5728\u57FA\u7EBF\u4E0A\uFF1A\u6700\u8FD1 1 \u6B21\u63D0\u4EA4 / ${files.length} \u4E2A\u6587\u4EF6\uFF09` : `\u5206\u652F ${ref}\uFF08\u627E\u4E0D\u5230\u57FA\u7EBF\u5206\u652F main/master/develop/trunk\uFF1A\u6309\u6700\u8FD1 1 \u6B21\u63D0\u4EA4\u7B97 / ${files.length} \u4E2A\u6587\u4EF6\uFF09`
    };
  }
  if (rootCommit && !filesError) {
    const subject = (await gitRead(root, ["log", "-1", "--format=%s", sha]).catch(() => "")).trim();
    return {
      commits: [{ sha, subject }],
      files,
      label: (baseBranch) => baseBranch ? `\u5206\u652F ${ref}\uFF08\u5C31\u5728\u57FA\u7EBF\u4E0A\uFF1B${short} \u662F\u4ED3\u5E93\u7684\u7B2C\u4E00\u4E2A\u63D0\u4EA4\uFF0C\u6CA1\u6709\u7236\u63D0\u4EA4\u53EF\u6BD4\u8F83\uFF1A\u6309\u5B83\u81EA\u5DF1\u7B97 / ${files.length} \u4E2A\u6587\u4EF6\uFF09` : `\u5206\u652F ${ref}\uFF08\u627E\u4E0D\u5230\u57FA\u7EBF\u5206\u652F main/master/develop/trunk\uFF1B${short} \u662F\u4ED3\u5E93\u7684\u7B2C\u4E00\u4E2A\u63D0\u4EA4\uFF0C\u6CA1\u6709\u7236\u63D0\u4EA4\u53EF\u6BD4\u8F83\uFF1A\u6309\u5B83\u81EA\u5DF1\u7B97 / ${files.length} \u4E2A\u6587\u4EF6\uFF09`
    };
  }
  const reason = rangeError ?? filesError ?? "\u672A\u77E5\u539F\u56E0";
  return {
    commits: filesError ? [] : commits,
    files: filesError ? [] : files,
    error: `\u8FD9\u6B21\u63D0\u4EA4\u7684\u6E05\u5355\u8BFB\u4E0D\u51FA\u6765\uFF08git log ${short}~1..${ref} \u5931\u8D25\uFF1A${reason}\uFF09`,
    label: (baseBranch) => baseBranch ? `\u5206\u652F ${ref}\uFF08\u5C31\u5728\u57FA\u7EBF\u4E0A\uFF1B\u8FD9\u6B21\u63D0\u4EA4\u7684\u6E05\u5355\u8BFB\u4E0D\u51FA\u6765\u2014\u2014${reason}\uFF09` : `\u5206\u652F ${ref}\uFF08\u627E\u4E0D\u5230\u57FA\u7EBF\u5206\u652F main/master/develop/trunk\uFF1B\u8FD9\u6B21\u63D0\u4EA4\u7684\u6E05\u5355\u4E5F\u8BFB\u4E0D\u51FA\u6765\u2014\u2014${reason}\uFF09`
  };
}

// src/pro-tester/panel-rpc/panel-deps.ts
var textOf = (body, key) => typeof body[key] === "string" && body[key].trim() ? body[key].trim() : void 0;
function cwdForPanel(deps, body) {
  const asked = textOf(body, "cwd");
  if (asked) return { cwd: asked, source: "body" };
  const fromSession = deps.sessionCwd?.(textOf(body, "sessionId"));
  if (typeof fromSession === "string" && fromSession.trim()) return { cwd: fromSession.trim(), source: "session" };
  return { cwd: process.cwd(), source: "process" };
}
var probeDeps = (deps, body) => ({
  store: deps.storeFor(textOf(body, "sessionId")),
  sessionId: textOf(body, "sessionId"),
  subagents: deps.subagents,
  parent: deps.resolveParent?.(textOf(body, "sessionId")),
  // 用**这个会话共享的**取消信号：用户点「停止」时它会被 abort，驱动力即取消子代理（见 host/run-control.ts）。
  signal: deps.signalFor?.(textOf(body, "sessionId")) ?? new AbortController().signal,
  webRecipe: deps.webRecipe,
  contractRecipe: deps.contractRecipe,
  cleanup: deps.cleanup,
  registerCases: deps.registerCases,
  trackChild: deps.trackChild,
  log: deps.log,
  logWarn: deps.logWarn
});
var mainStatus = (deps, body) => {
  const parent = deps.resolveParent?.(textOf(body, "sessionId"));
  return { status: typeof parent?.status === "string" ? parent.status : null };
};
async function expandSelections(body, cwd) {
  return expandSelectionInput(body.targets, cwd);
}

// src/pro-tester/domain/scope.ts
function describeScope(scope) {
  if (scope.targets?.length) {
    const parts = scope.targets.map(
      (target) => target.error ? `${target.label || `\u4ED3\u5E93 ${target.name}`}\uFF08\u5C55\u5F00\u5931\u8D25\uFF1A${target.error}\uFF09` : target.label || `\u4ED3\u5E93 ${target.name}`
    );
    return `${parts.join("\uFF1B")}${scope.paths.length ? ` \xB7 \u53E6\u770B ${scope.paths.join("\u3001")}` : ""}`;
  }
  if (scope.paths.length) return scope.paths.join(" \xB7 ");
  if (scope.mode === "describe") return scope.claim?.trim() || "\u6A21\u578B\u81EA\u884C\u5224\u65AD";
  if (scope.repo) return `\u4ED3\u5E93 ${scope.repo}`;
  return "\u672A\u6307\u5B9A";
}
function buildScope(input) {
  const targets = input.targets ?? [];
  const claim = input.claim?.trim();
  return {
    paths: input.paths ?? [],
    repo: input.repo?.trim() || input.cwd,
    ...claim ? { claim } : {},
    mode: input.mode ?? (targets.length ? "git" : "describe"),
    targets,
    ...input.strategies?.length ? { strategies: input.strategies } : {}
  };
}
function describeTargets(targets) {
  if (!targets.length) return "";
  return targets.map((target) => {
    const where = `\u4ED3\u5E93 ${target.name}\uFF08${target.repo}\uFF09`;
    if (target.error) return `${where}\uFF1A${target.label} \u2014\u2014 **\u5C55\u5F00\u5931\u8D25\uFF1A${target.error}**\uFF08\u5148\u628A\u5B83\u4FEE\u597D\u518D\u770B\uFF0C\u522B\u731C\uFF09`;
    const parts = [`${where}\uFF1A${target.label}`];
    if (target.base) parts.push(`\u57FA\u7EBF\uFF1A${target.base}`);
    if (target.commits.length) parts.push(`\u63D0\u4EA4\uFF1A${target.commits.slice(0, 20).map((commit) => `${commit.sha.slice(0, 8)} ${commit.subject.slice(0, 50)}`).join("\uFF1B")}`);
    if (target.files.length) parts.push(`\u6539\u52A8\u6587\u4EF6\uFF1A${target.files.slice(0, 40).join(", ")}${target.files.length > 40 ? ` \u2026\uFF08\u5171 ${target.files.length} \u4E2A\uFF09` : ""}`);
    return parts.join("\n  ");
  }).join("\n");
}

// src/pro-tester/domain/finding.ts
var KIND_LABEL = {
  bug: "\u5B9E\u73B0\u9519\u8BEF",
  architecture: "\u67B6\u6784\uFF1A\u62BD\u8C61\u5206\u5C42",
  implementation: "\u5B9E\u73B0\u7F3A\u9677",
  duplication: "\u91CD\u590D\u4EE3\u7801",
  "test-gap": "\u6D4B\u8BD5\u7F3A\u53E3",
  risk: "\u98CE\u9669",
  "dead-code": "\u53EF\u5220\u51CF\uFF1A\u6B7B\u4EE3\u7801 / \u7A7A\u8F6C\u95ED\u73AF"
};
var SEVERITY_LABEL = { blocker: "\u963B\u585E", major: "\u91CD\u8981", minor: "\u6B21\u8981", nit: "\u7EC6\u8282" };
function kindLabel(kind) {
  return KIND_LABEL[kind] ?? kind;
}
function severityLabel(severity) {
  return SEVERITY_LABEL[severity] ?? severity;
}
function scorecard(run3) {
  const byKind = Object.fromEntries(FINDING_KINDS.map((kind) => [kind, 0]));
  const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]));
  let verified = 0;
  for (const finding of run3.findings) {
    byKind[finding.kind] += 1;
    bySeverity[finding.severity] += 1;
    if (finding.evidenceLevel === "verified") verified += 1;
  }
  const total = run3.findings.length;
  return {
    total,
    verified,
    static: total - verified,
    blockers: bySeverity.blocker,
    verifiedShare: total === 0 ? 1 : verified / total,
    byKind,
    bySeverity
  };
}
function compareFindings(left, right) {
  const severity = SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity);
  if (severity !== 0) return severity;
  const level = (left.evidenceLevel === "verified" ? 0 : 1) - (right.evidenceLevel === "verified" ? 0 : 1);
  if (level !== 0) return level;
  return left.at - right.at;
}

// src/pro-tester/domain/checklist.ts
function checkStatusLabel(status) {
  switch (status) {
    case "open":
      return "\u5F85\u68C0\u67E5";
    case "fixed":
      return "\u5DF2\u4FEE\u590D";
    case "unfixed":
      return "\u4ECD\u672A\u4FEE\u590D";
    case "unclear":
      return "\u8BF4\u4E0D\u6E05";
    // 修复之后原判据/位置可能已经不存在（重构、接口换掉、文件删了）——复核要能如实说"场景已变"。
    case "obsolete":
      return "\u573A\u666F\u5DF2\u53D8";
  }
}
function latestCheckTask(run3, findingId) {
  for (let index = run3.tasks.length - 1; index >= 0; index -= 1) {
    const task = run3.tasks[index];
    if (task.checkOf === findingId) return task;
  }
  return void 0;
}
function checkItemOf(run3, finding) {
  const result = run3.checklist?.results?.[finding.id];
  const latest = latestCheckTask(run3, finding.id);
  const checking = Boolean(latest && isTaskActive(latest));
  const checkFailed = !checking && latest !== void 0 && taskFailed(latest);
  return {
    finding,
    ...result ? { status: result.status, result } : { status: "open" },
    ...checking ? { checking: true } : {},
    ...checkFailed ? { checkFailed: true } : {},
    ...checkFailed && latest?.error ? { checkError: latest.error } : {},
    ...latest && (checking || checkFailed) ? { checkTaskId: latest.id } : {}
  };
}
function checklistOf(run3) {
  const dismissed = new Set(run3.checklist?.dismissed ?? []);
  return run3.findings.filter((finding) => !dismissed.has(finding.id)).sort(compareFindings).map((finding) => checkItemOf(run3, finding));
}
function verifyTargets(run3) {
  return checklistOf(run3).filter((item) => item.status === "open" || item.status === "unfixed");
}
function fixTargets(run3) {
  return checklistOf(run3).filter((item) => item.status === "open" || item.status === "unfixed" || item.status === "obsolete");
}
function checklistStats(run3) {
  const items = checklistOf(run3);
  const stats = {
    total: items.length,
    dismissed: run3.checklist?.dismissed?.length ?? 0,
    open: 0,
    fixed: 0,
    unfixed: 0,
    unclear: 0,
    obsolete: 0,
    checking: 0,
    ...run3.checklist?.checkedAt ? { checkedAt: run3.checklist.checkedAt } : {}
  };
  for (const item of items) {
    if (item.status === "open") stats.open += 1;
    else if (item.status === "fixed") stats.fixed += 1;
    else if (item.status === "unfixed") stats.unfixed += 1;
    else if (item.status === "obsolete") stats.obsolete += 1;
    else stats.unclear += 1;
    if (item.checking) stats.checking += 1;
  }
  return stats;
}

// src/pro-tester/domain/plan.ts
function normalizePlanItem(raw, fallbackId) {
  if (typeof raw === "string") return { id: `plan_${fallbackId}`, title: raw.trim() || "(\u6CA1\u6709\u6807\u9898)", code: "" };
  const item = raw ?? {};
  const fallback = { id: typeof item.id === "string" && item.id ? item.id : `plan_${fallbackId}`, title: typeof item.title === "string" ? item.title : "(\u6CA1\u6709\u6807\u9898)", code: "" };
  const normalized = normalizeCase(item) ?? { code: "" };
  return { ...fallback, code: normalized.code, ...normalized.target ? { target: normalized.target } : {}, ...normalized.command ? { command: normalized.command } : {} };
}
function allPlanItems(run3) {
  return [
    ...(run3.plan?.unit ?? []).map((item, index) => ({ kind: "unit", item: normalizePlanItem(item, `unit_${index}`) })),
    ...(run3.plan?.e2e ?? []).map((item, index) => ({ kind: "e2e", item: normalizePlanItem(item, `e2e_${index}`) }))
  ];
}
function planStats(run3) {
  const items = allPlanItems(run3).map((entry) => entry.item);
  return {
    unit: run3.plan?.unit?.length ?? 0,
    e2e: run3.plan?.e2e?.length ?? 0,
    runnable: items.filter(isRunnable).length
  };
}

// src/pro-tester/method/text.ts
var fence = (text2, language = "") => {
  const longest = Math.max(3, ...Array.from(text2.matchAll(/`+/g), (match) => match[0].length + 1));
  const barrier = "`".repeat(longest);
  return `${barrier}${language}
${text2}
${barrier}`;
};
var commandBlock = (input) => `### ${input.index + 1}. \`${input.command || "(\u6CA1\u6709\u547D\u4EE4)"}\`${input.exitCode === void 0 ? "" : ` \u2192 exit ${input.exitCode}`}
${fence(input.output || "(\u65E0\u8F93\u51FA)")}`;

// src/pro-tester/domain/strategy.ts
var STRATEGY_IDS = ["architecture", "pattern", "duplication", "test-gap", "behavior", "logging", "performance", "deletable", "lifecycle", "security", "contract"];
var LEGACY_STRATEGY_IDS = { implementation: "behavior" };
function strategyIdOf(raw) {
  if (!raw) return void 0;
  const direct = STRATEGY_IDS.includes(raw) ? raw : void 0;
  return direct ?? LEGACY_STRATEGY_IDS[raw];
}
var STRATEGY_GROUPS = ["structure", "behavior", "assurance", "attribute"];
var STRATEGY_GROUP_META = {
  structure: { label: "\u7ED3\u6784\u4E0E\u8BBE\u8BA1", question: "\u9759\u6001\u5F62\u72B6\uFF1A\u89C4\u5219\u653E\u5BF9\u5C42\u4E86\u5417\u3001\u804C\u8D23\u5F52\u5BF9\u4EBA\u4E86\u5417\u3001\u540C\u4E00\u6982\u5FF5\u6709\u6CA1\u6709\u591A\u4EFD\u5B9E\u73B0\u3001\u6709\u6CA1\u6709\u6CA1\u4EBA\u7528\u7684\u4E1C\u897F" },
  behavior: { label: "\u884C\u4E3A\u4E0E\u5951\u7EA6", question: "\u771F\u8DD1\u8D77\u6765\uFF1A\u884C\u4E3A\u4E0E\u58F0\u79F0\u4E00\u81F4\u5417\u3001\u6CE8\u518C\u4E0E\u91CA\u653E\u6210\u5BF9\u5417\u3001\u5BF9\u5916\u627F\u8BFA\u4E0E\u6D88\u8D39\u8005\u5BF9\u4E0D\u5BF9\u5F97\u4E0A" },
  assurance: { label: "\u4FDD\u969C\u80FD\u529B", question: "\u51FA\u4E8B\u4E4B\u524D\u80FD\u4E0D\u80FD\u53D1\u73B0\uFF08\u6D4B\u8BD5\u9762\uFF09\uFF0C\u51FA\u4E8B\u4E4B\u540E\u80FD\u4E0D\u80FD\u67E5\uFF08\u65E5\u5FD7\u4E0E\u6392\u67E5\u94FE\u8DEF\uFF09" },
  attribute: { label: "\u975E\u529F\u80FD\u5C5E\u6027", question: "\u4EE3\u4EF7\u4E0E\u98CE\u9669\uFF1A\u6027\u80FD\u635F\u8017\u3001\u5B89\u5168\uFF08\u79D8\u5BC6\u3001\u6CE8\u5165\u3001\u5371\u9669\u9ED8\u8BA4\u503C\uFF09" }
};
var STRATEGY_META = {
  architecture: {
    group: "structure",
    label: "\u67B6\u6784\uFF1A\u5206\u5C42\u4E0E\u4F9D\u8D56",
    whenToUse: '\u60F3\u786E\u8BA4"\u89C4\u5219\u6709\u6CA1\u6709\u653E\u5BF9\u5C42\u3001\u4F9D\u8D56\u65B9\u5411\u5BF9\u4E0D\u5BF9\u3001\u7ED3\u6784\u662F\u4E0D\u662F\u6309\u804C\u8D23\u5207\u5F00\u7684"\u65F6\uFF08\u540C\u4E00\u89C4\u5219\u4E24\u5904\u5B9E\u73B0\u662F `duplication` \u7684\u6D3B\uFF0C\u8FD9\u91CC\u53EA\u770B\u5B83\u653E\u9519\u5C42\u6CA1\u6709\uFF09\u3002'
  },
  pattern: {
    group: "structure",
    label: "\u8BBE\u8BA1\u6A21\u5F0F\uFF1A\u804C\u8D23\u4E0E\u534F\u4F5C",
    whenToUse: "\u6000\u7591\u804C\u8D23\u653E\u9519\u4E86\u5730\u65B9\u3001\u534F\u4F5C\u5F62\u72B6\u4E0D\u5BF9\uFF08\u6563\u843D\u7684\u6761\u4EF6\u5206\u6D3E\u3001\u4E00\u4E2A\u6982\u5FF5\u51E0\u4E2A\u6240\u6709\u8005\u3001\u62BD\u8C61\u7F3A\u5931\u6216\u8FC7\u5EA6\uFF09\u65F6\u3002"
  },
  duplication: {
    group: "structure",
    label: "\u91CD\u590D\u4EE3\u7801\uFF08\u542B\u5DF2\u5206\u53C9\uFF09",
    whenToUse: "\u6000\u7591\u540C\u4E00\u6982\u5FF5\u6709\u591A\u4EFD\u5B9E\u73B0\u3001\u6216\u4E24\u4EFD\u770B\u8D77\u6765\u4E00\u6837\u7684\u4E1C\u897F\u53EF\u80FD\u5DF2\u7ECF\u5206\u53C9\u65F6\u3002"
  },
  "test-gap": {
    group: "assurance",
    label: "\u6D4B\u8BD5\u7F3A\u53E3",
    whenToUse: '\u8981\u786E\u8BA4"\u54EA\u6761\u771F\u5B9E\u8DEF\u5F84\u6CA1\u6709\u6D4B\u8BD5\u3001\u54EA\u4E9B\u6D4B\u8BD5\u5176\u5B9E\u4EC0\u4E48\u90FD\u6CA1\u65AD\u8A00"\u65F6\u3002'
  },
  behavior: {
    group: "behavior",
    label: "\u884C\u4E3A\u4E00\u81F4\u6027\uFF08\u771F\u8DD1\u590D\u73B0\uFF09",
    whenToUse: "\u6000\u7591\u67D0\u6761\u8DEF\u5F84\u7684\u884C\u4E3A\u4E0E\u5B83\u58F0\u79F0\u7684\u4E0D\u4E00\u81F4\u3001\u6216\u8FB9\u754C/\u9519\u8BEF\u8DEF\u5F84\u6709\u95EE\u9898\u65F6\u3002"
  },
  logging: {
    group: "assurance",
    label: "\u53EF\u8FD0\u7EF4\u6027\uFF1A\u65E5\u5FD7\u4E0E\u6392\u67E5\u94FE\u8DEF",
    whenToUse: '\u8981\u786E\u8BA4"\u51FA\u4E86\u4E8B\u80FD\u4E0D\u80FD\u9760\u65E5\u5FD7\u628A\u95EE\u9898\u9489\u4F4F"\u65F6\uFF1A\u5173\u952E\u8282\u70B9\u6709\u6CA1\u6709\u7559\u75D5\u3001\u9519\u8BEF\u8DEF\u5F84\u662F\u4E0D\u662F\u9759\u9ED8\u3002'
  },
  performance: {
    group: "attribute",
    label: "\u6027\u80FD\uFF1A\u70ED\u70B9\u4E0E\u6700\u4F73\u5B9E\u8DF5",
    whenToUse: '\u8981\u786E\u8BA4"\u6027\u80FD\u662F\u5426\u5408\u7406\u3001\u6709\u6CA1\u6709\u635F\u8017\u70B9\u3001\u5199\u6CD5\u662F\u4E0D\u662F\u5F53\u524D\u7684\u6700\u4F73\u5B9E\u8DF5"\u65F6\u3002'
  },
  lifecycle: {
    group: "behavior",
    label: "\u751F\u547D\u5468\u671F\uFF1A\u5E38\u9A7B\u53E5\u67C4\u4E0E\u5378\u8F7D",
    whenToUse: '\u8981\u786E\u8BA4"\u63D2\u4EF6/\u6A21\u5757\u5378\u8F7D\u4E4B\u540E\u5BBF\u4E3B\u8FD8\u80FD\u4E0D\u80FD\u5E72\u51C0\u9000\u51FA"\u65F6\uFF1A\u5E38\u9A7B\u5B9A\u65F6\u5668\u3001\u957F\u8FDE\u63A5\u3001\u76D1\u542C\u5668\u6709\u6CA1\u6709\u91CA\u653E\uFF0C\u6CE8\u518C\u6709\u6CA1\u6709\u5BF9\u5E94\u7684 disposer\uFF0C\u8FDB\u7A0B\u4F1A\u4E0D\u4F1A\u88AB\u81EA\u5DF1\u7684\u53E5\u67C4\u540A\u4F4F\uFF08\u91CD\u8F7D/\u91CD\u542F\u540E\u7559\u4E0B\u50F5\u5C38\u5B9E\u4F8B\uFF09\u3002'
  },
  security: {
    group: "attribute",
    label: "\u5B89\u5168\uFF1A\u79D8\u5BC6\u3001\u6CE8\u5165\u4E0E\u5371\u9669\u9ED8\u8BA4\u503C",
    whenToUse: '\u8981\u786E\u8BA4"\u8FD9\u91CC\u4F1A\u4E0D\u4F1A\u88AB\u4EBA\u5229\u7528\u6216\u6CC4\u5BC6"\u65F6\uFF1A\u79D8\u5BC6\u6709\u6CA1\u6709\u79BB\u5F00\u5B83\u8BE5\u5728\u7684\u5730\u65B9\u3001\u547D\u4EE4\u4E0E\u8DEF\u5F84\u6709\u6CA1\u6709\u62FC\u63A5\u3001\u5371\u9669\u7684\u9ED8\u8BA4\u503C\uFF08\u76D1\u542C\u5730\u5740\u3001\u5173\u6821\u9A8C\u3001\u5BBD\u677E\u6743\u9650\uFF09\u4F1A\u4E0D\u4F1A\u88AB\u547D\u4E2D\u3002'
  },
  contract: {
    group: "behavior",
    label: "\u5BF9\u5916\u5951\u7EA6\u4E0E\u517C\u5BB9\u6027",
    whenToUse: '\u8981\u786E\u8BA4"\u5BF9\u5916\u627F\u8BFA\u53D8\u4E86\u6CA1\u6709\u3001\u4E0E\u6D88\u8D39\u8005\u5BF9\u4E0D\u5BF9\u5F97\u4E0A"\u65F6\uFF1A\u5305\u7684\u5BF9\u5916\u9762\u4E0E\u7248\u672C\u8303\u56F4\u3001\u5BFC\u51FA\u7B26\u53F7\u3001\u6D88\u606F\u4E0E\u5E8F\u5217\u5316\u683C\u5F0F\u3001\u5F03\u7528\u4E0E\u8FC1\u79FB\u3002\u5347\u7EA7\u524D\u540E\u3001\u591A\u5305\u4E4B\u95F4\u3001\u534F\u8BAE\u4E0E\u5B9E\u73B0\u4E4B\u95F4\u90FD\u7B97\u3002'
  },
  deletable: {
    group: "structure",
    label: "\u53EF\u5220\u51CF\uFF1A\u6B7B\u4EE3\u7801 / \u7A7A\u8F6C\u95ED\u73AF / \u8FC7\u5EA6\u62BD\u8C61",
    whenToUse: '\u8981\u786E\u8BA4"\u54EA\u4E9B\u4EE3\u7801\u6CA1\u6709\u4EFB\u4F55\u8FD0\u884C\u671F\u8DEF\u5F84\u7528\u5230\u5B83\u3001\u54EA\u4E9B\u62BD\u8C61\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005\u3001\u54EA\u91CC\u7559\u7740\u75D5\u8FF9"\u65F6\u3002'
  }
};
var STRATEGY_META_LIST = STRATEGY_IDS.map((id) => ({ id, ...STRATEGY_META[id] }));

// src/pro-tester/reporting/cluster.ts
function clusterFindings(run3) {
  const clusters = /* @__PURE__ */ new Map();
  for (const finding of run3.findings) {
    const key = (finding.where ?? finding.area ?? "\u672A\u5206\u7C7B").replace(/:\d+(?:-\d+)?$/, "");
    const cluster = clusters.get(key) ?? { key, findings: [], sources: [], strategies: [], severity: finding.severity, verified: 0, corroborated: false };
    cluster.findings.push(finding);
    if (!cluster.sources.includes(finding.source)) cluster.sources.push(finding.source);
    const direction = directionOf(run3, finding.source);
    if (!cluster.strategies.includes(direction)) cluster.strategies.push(direction);
    if (SEVERITIES.indexOf(finding.severity) < SEVERITIES.indexOf(cluster.severity)) cluster.severity = finding.severity;
    if (finding.evidenceLevel === "verified") cluster.verified += 1;
    clusters.set(key, cluster);
  }
  return [...clusters.values()].map((cluster) => ({ ...cluster, corroborated: cluster.sources.length > 1 })).sort((left, right) => {
    const severity = SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity);
    if (severity !== 0) return severity;
    const corroborated = Number(right.corroborated) - Number(left.corroborated);
    if (corroborated !== 0) return corroborated;
    return right.verified - left.verified;
  });
}
function strategySummary(run3) {
  const anyStrategy = run3.tasks.some((task) => task.strategy);
  const summaries = /* @__PURE__ */ new Map();
  const blank = (strategy, label, custom = false) => ({ strategy, label, custom, tasks: 0, findings: 0, verified: 0, blockers: 0, facts: 0, covered: false });
  if (anyStrategy) for (const id of STRATEGY_IDS) summaries.set(id, blank(id, STRATEGY_META[id].label));
  const entryFor = (key, label, custom) => {
    const existing = summaries.get(key) ?? blank(key, label, custom);
    summaries.set(key, existing);
    return existing;
  };
  for (const { task, attempts } of latestAttempts(run3)) {
    const key = strategyIdOf(task.strategy) ?? task.strategy ?? `task:${task.id}`;
    const label = task.strategy ? summaries.get(key)?.label ?? task.strategyLabel ?? task.strategy : directionOf(run3, task.id);
    const entry = entryFor(key, label, !task.strategy);
    entry.tasks += attempts;
    entry.covered = taskSucceeded(task) || isTaskActive(task);
    entry.facts = task.strategy ? run3.evidence.filter((item) => item.source === `facts:${key}`).length : 0;
  }
  for (const finding of run3.findings) {
    const task = run3.tasks.find((candidate) => candidate.id === finding.source);
    const key = task ? strategyIdOf(task.strategy) ?? task.strategy ?? `task:${task.id}` : "host";
    const entry = entryFor(key, directionOf(run3, finding.source), !task?.strategy);
    entry.findings += 1;
    if (finding.evidenceLevel === "verified") entry.verified += 1;
    if (finding.severity === "blocker") entry.blockers += 1;
  }
  const order = new Map(STRATEGY_IDS.map((id, index) => [id, index]));
  return [...summaries.values()].sort((left, right) => {
    if (left.covered !== right.covered) return Number(right.covered) - Number(left.covered);
    const byFindings = right.findings - left.findings;
    if (byFindings !== 0) return byFindings;
    return (order.get(left.strategy) ?? 99) - (order.get(right.strategy) ?? 99);
  });
}
function groupCoverage(run3) {
  const summaries = strategySummary(run3);
  const byId = new Map(summaries.map((item) => [item.strategy, item]));
  return STRATEGY_GROUPS.map((group) => {
    const ids = STRATEGY_IDS.filter((id) => STRATEGY_META[id].group === group);
    const covered = ids.filter((id) => byId.get(id)?.covered).length;
    const ran = summaries.some((item) => !item.custom);
    return {
      group,
      label: STRATEGY_GROUP_META[group].label,
      question: STRATEGY_GROUP_META[group].question,
      total: ran ? ids.length : 0,
      covered: ran ? covered : 0,
      empty: ran && covered === 0
    };
  }).filter((item) => item.total > 0);
}

// src/pro-tester/domain/temp-files.ts
var TEMP_DIR = ".pro-tester";
function describeCleanup(report) {
  const parts = [];
  if (report.removed.length) parts.push(`\u6E05\u6389 ${report.removed.length} \u4E2A\u4E2D\u95F4\u6587\u4EF6\uFF08${formatBytes(report.bytes)}\uFF09`);
  if (report.removedSessions.length) parts.push(`\u6E05\u6389 ${report.removedSessions.length} \u4E2A\u63A2\u9488\u4F1A\u8BDD\u8BB0\u5F55`);
  if (report.errors.length) parts.push(`${report.errors.length} \u4E2A\u6CA1\u5220\u6389\uFF08${report.errors[0]?.reason ?? ""}\uFF09`);
  if (report.skipped.length) parts.push(`\u8DF3\u8FC7\uFF1A${report.skipped.join("\uFF1B")}`);
  return parts.length ? parts.join("\uFF1B") : "\u6CA1\u6709\u9700\u8981\u6E05\u7406\u7684\u4E2D\u95F4\u6587\u4EF6";
}
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function isAbbreviatedCommand(command) {
  if (!command) return false;
  return command.includes("\u2026") || // 省略号（报告里那批的主力）
  command.includes("...") || // 三个点
  /<[A-Za-z@][\w./@-]*>/.test(command) || // <dsh-plugin-pro-tester> 这类占位符
  /[\u4e00-\u9fa5]\s+[\w.-]+\//.test(command) || // 中文转述夹在路径里（`bash .pro-tester 的 xxx/search.sh`）
  /\$\{?REPO\}?|\$\{?REPO_ROOT\}?/.test(command);
}
var ABBREVIATED_COMMAND_NOTE = "\u547D\u4EE4\u88AB\u7F29\u5199\u8FC7\uFF08\u7701\u7565\u53F7 / \u5360\u4F4D\u7B26\uFF09\uFF1A\u7167\u7740\u8DD1\u4E0D\u8D77\u6765\u2014\u2014\u91CD\u8DD1\u4E00\u6B21\u3001\u628A\u5B8C\u6574\u547D\u4EE4\u9010\u5B57\u4EA4\u56DE\u6765";

// src/pro-tester/reporting/blocks.ts
function redactedEvidence(item) {
  return { ...item, command: redactSecrets2(item.command), output: redactSecrets2(item.output), cwd: item.cwd ? redactSecrets2(item.cwd) : item.cwd };
}
function evidenceBlock(evidence) {
  const lines2 = [];
  for (const raw of evidence) {
    const item = redactedEvidence(raw);
    lines2.push(`**\`${item.command || "(\u6CA1\u6709\u547D\u4EE4)"}\`**${item.exitCode === void 0 ? "" : ` \u2192 exit ${item.exitCode}`}${item.cwd ? `\uFF08\u5728 \`${item.cwd}\`\uFF09` : ""}`);
    if (isAbbreviatedCommand(item.command)) lines2.push(`> \u26A0\uFE0F ${ABBREVIATED_COMMAND_NOTE}`);
    lines2.push(fence(item.output || "(\u65E0\u8F93\u51FA)", "text"));
    if (item.truncated) lines2.push("> \u8F93\u51FA\u88AB\u622A\u65AD\u8FC7\uFF1A\u5B8C\u6574\u8F93\u51FA\u8BF7\u91CD\u8DD1\u4E0A\u9762\u7684\u547D\u4EE4\u3002");
  }
  return lines2;
}
function findingBlock(finding, evidence, index) {
  const lines2 = [];
  const where = finding.where ? ` \xB7 \`${finding.where}\`` : "";
  lines2.push(`### ${index}. [${severityLabel(finding.severity)}] ${finding.title}`);
  lines2.push(`*\u7C7B\u522B*\uFF1A${kindLabel(finding.kind)} \xB7 *\u533A\u57DF*\uFF1A${finding.area}${where} \xB7 *\u8BC1\u636E*\uFF1A${evidenceLevelLabel(finding.evidenceLevel)}`);
  if (finding.repro.length) {
    lines2.push("", "**\u590D\u73B0**\uFF1A");
    finding.repro.forEach((step, order) => lines2.push(`${order + 1}. ${step}`));
  }
  if (finding.expected) lines2.push("", `**\u671F\u671B**\uFF1A${finding.expected}`);
  if (finding.observed) lines2.push("", `**\u5B9E\u9645**\uFF1A${finding.observed}`);
  lines2.push("", `**\u6839\u56E0**\uFF1A${finding.cause}`);
  if (finding.fix) lines2.push("", `**\u6539\u6CD5**\uFF1A${finding.fix}`);
  if (finding.test) lines2.push("", `**\u80FD\u6293\u4F4F\u5B83\u7684\u6D4B\u8BD5**\uFF1A${finding.test}`);
  const item = finding.case;
  if (item && isRunnable(item)) {
    const last = item.run;
    const where2 = item.target ? ` \xB7 \`${item.target}\`` : "";
    const command = item.command ? ` \xB7 \`${item.command}\`` : "";
    const outcome = caseOutcomeOf(last);
    const ran = outcome ? ` \xB7 \u6700\u8FD1\u4E00\u6B21\uFF1A${caseOutcomeLabel(outcome)}${outcome === "caught" || outcome === "passed" ? `\uFF08exit ${last?.exitCode}\uFF09` : ""} \u2014\u2014 ${caseOutcomeNote(outcome)}` : " \xB7 \u5C1A\u672A\u8DD1\u8FC7";
    lines2.push("", `**\u7528\u4F8B\uFF08\u53EF\u6267\u884C\uFF09**${where2}${command}${ran}\uFF1A`);
    lines2.push(fence(item.code, "ts"));
  } else {
    lines2.push("", "**\u7528\u4F8B**\uFF1A\u8FD9\u6761\u6CA1\u6709\u53EF\u6267\u884C\u7528\u4F8B\uFF08\u53EA\u6709\u4E00\u53E5\u8BDD\uFF09\u2014\u2014\u80FD\u5199\u6210\u7528\u4F8B\u7684\u8BF7\u8865\u4E0A\uFF0C\u8DD1\u4E0D\u51FA\u6765\u7684\u7ED3\u8BBA\u53EF\u4FE1\u5EA6\u4E0D\u4E00\u6837\u3002");
  }
  const own = evidence.filter((item2) => finding.evidenceIds.includes(item2.id));
  if (own.length) {
    lines2.push("", "<details><summary>\u8BC1\u636E\uFF08\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF09</summary>", "");
    lines2.push(...evidenceBlock(own));
    lines2.push("", "</details>");
  }
  return lines2;
}

// src/pro-tester/reporting/markdown.ts
var CN_NUM = ["\u96F6", "\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u4E03", "\u516B", "\u4E5D", "\u5341"];
var sectionNo = (index) => CN_NUM[index] ?? String(index);
function renderReport(run3, options = {}) {
  const cards = scorecard(run3);
  const generatedAt = options.generatedAt ?? run3.reportWrittenAt ?? Date.now();
  const lines2 = [];
  lines2.push(`# \u6D4B\u8BD5\u62A5\u544A\uFF1A${run3.title}`);
  lines2.push("");
  lines2.push(`- \u751F\u6210\u65F6\u95F4\uFF1A${new Date(generatedAt).toISOString()}`);
  lines2.push(`- \u8303\u56F4\uFF1A${describeScope(run3.scope)}`);
  if (run3.scope.claim) lines2.push(`- \u8981\u9A8C\u8BC1\u7684\u58F0\u79F0\uFF1A${run3.scope.claim}`);
  lines2.push(`- ${tallyLine(taskTally(run3.tasks))}\uFF0C\u7D2F\u8BA1\u6267\u884C ${run3.tasks.reduce((sum, task) => sum + task.commandsRun, 0)} \u6761\u547D\u4EE4`);
  const summaries = strategySummary(run3);
  const strategyEntries = summaries.filter((item) => !item.custom);
  const uncovered = strategyEntries.filter((item) => !item.covered);
  if (strategyEntries.length) {
    const covered = strategyEntries.filter((item) => item.covered);
    lines2.push(
      `- \u5206\u6790\u65B9\u5411\uFF1A${covered.map((item) => `${item.label}\uFF08${item.tasks} \u63A2\u9488 / ${item.facts} \u6761\u4E8B\u5B9E / ${item.findings} \u6761\u53D1\u73B0\uFF09`).join("\uFF1B") || "\uFF08\u65E0\uFF09"}${uncovered.length ? `\uFF1B**\u672A\u6267\u884C\uFF1A${uncovered.map((item) => item.label).join("\u3001")}**` : ""}`
    );
  }
  lines2.push(`- \u53D1\u73B0\uFF1A${cards.total} \u6761\uFF08**\u5DF2\u9A8C\u8BC1 ${cards.verified}** / \u4EC5\u9759\u6001 ${cards.static}\uFF09\uFF0C\u5176\u4E2D\u963B\u585E ${cards.blockers} \u6761`);
  const cases = caseStats(run3.findings);
  if (cards.total) {
    const extra = [
      cases.caught ? `\u6293\u4F4F\u73B0\u8C61 ${cases.caught}` : "",
      cases.passing ? `\u901A\u8FC7 ${cases.passing}` : "",
      cases.timeout ? `\u8D85\u65F6 ${cases.timeout}` : "",
      cases.notRun ? `\u6CA1\u8DD1\u8D77\u6765 ${cases.notRun}` : ""
    ].filter(Boolean);
    lines2.push(
      // 一句话说全：有几条发现了、其中几条带可执行用例、跑过几条（判词分档）、还剩几条只有一句话。
      `- \u7528\u4F8B\u8986\u76D6\uFF1A${cards.total} \u6761\u53D1\u73B0\u91CC **${cases.runnable} \u6761\u5E26\u53EF\u6267\u884C\u7528\u4F8B**${extra.length ? `\uFF1B\u8DD1\u8FC7 ${cases.ran} \u6761\uFF08${extra.join(" / ")}\uFF09` : "\uFF1B\u4E00\u6761\u90FD\u8FD8\u6CA1\u8DD1\u8FC7"}${cases.missing ? `\uFF1B**${cases.missing} \u6761\u53EA\u6709\u4E00\u53E5\u8BDD\uFF08\u65E0\u7528\u4F8B\uFF09**` : ""}`
    );
  }
  if (run3.findings.length) {
    const stats = checklistStats(run3);
    lines2.push(
      `- \u5F85\u68C0\u67E5\u9879\uFF1A${stats.total} \u6761\uFF08\u5F85\u68C0\u67E5 ${stats.open} / \u5DF2\u4FEE\u590D ${stats.fixed} / \u4ECD\u672A\u4FEE\u590D ${stats.unfixed} / \u8BF4\u4E0D\u6E05 ${stats.unclear}${stats.obsolete ? ` / \u573A\u666F\u5DF2\u53D8 ${stats.obsolete}` : ""}${stats.checking ? ` / **\u6838\u9A8C\u4E2D ${stats.checking}**` : ""}${stats.dismissed ? ` / \u5DF2\u79FB\u9664 ${stats.dismissed}` : ""}\uFF09`
    );
  }
  const first = run3.events[0]?.at ?? run3.createdAt;
  const last = run3.events.at(-1)?.at ?? run3.updatedAt;
  lines2.push(`- \u8017\u65F6\uFF1A${formatMs(last - first)}`);
  lines2.push("");
  if (cards.total === 0) {
    lines2.push("> \u8FD9\u6B21\u6D4B\u8BD5\u6CA1\u6709\u8BB0\u5F55\u4EFB\u4F55\u53D1\u73B0\u3002\u8981\u4E48\u8FD9\u5757\u786E\u5B9E\u662F\u5E72\u51C0\u7684\uFF0C\u8981\u4E48\u4FA6\u5BDF\u8303\u56F4\u6CA1\u8986\u76D6\u5230\u771F\u5B9E\u8DEF\u5F84\u2014\u2014**\u62A5\u544A\u4E3A\u7A7A\u65F6\u5148\u6000\u7591\u540E\u8005**\u3002");
    lines2.push("");
  }
  const reproducible = run3.findings.filter(isReproducible).sort(compareFindings);
  const staticOnes = run3.findings.filter((finding) => !isReproducible(finding)).sort(compareFindings);
  lines2.push(`## \u4E00\u3001\u53EF\u590D\u73B0\u7684\u95EE\u9898\uFF08${reproducible.length} \u6761\uFF09`);
  lines2.push("");
  if (!reproducible.length) lines2.push("\uFF08\u6CA1\u6709\u4E00\u6761\u65E2\u6709\u590D\u73B0\u6B65\u9AA4\u3001\u53C8\u6709\u8DD1\u8FC7\u7684\u8BC1\u636E\u3002\u4E0B\u9762\u90A3\u4E00\u533A\u91CC\u7684\u6000\u7591\u9700\u8981\u5148\u9A8C\u8BC1\u3002\uFF09");
  reproducible.forEach((finding, index) => {
    lines2.push(...findingBlock(finding, run3.evidence, index + 1));
    lines2.push("");
  });
  lines2.push(`## \u4E8C\u3001\u672A\u9A8C\u8BC1\u7684\u6000\u7591\uFF08${staticOnes.length} \u6761\uFF09`);
  lines2.push("");
  lines2.push("\u8FD9\u4E9B\u6CA1\u6709\u53EF\u590D\u73B0\u7684\u8BC1\u636E\uFF08\u591A\u4E3A\u81EA\u5DF1\u8BFB\u4EE3\u7801\u5F97\u51FA\u7684\u6000\u7591\uFF09\u3002**\u5B83\u4EEC\u4E0D\u662F bug \u5217\u8868**\uFF1A\u62FF\u53BB\u6539\u4E4B\u524D\uFF0C\u5148\u6309\u7B2C\u4E00\u6761\u91CC\u7684\u65B9\u5F0F\u628A\u5B83\u53D8\u6210\u4E00\u6761\u80FD\u590D\u73B0\u7684\u8BC1\u636E\u3002");
  lines2.push("");
  staticOnes.forEach((finding, index) => {
    lines2.push(...findingBlock(finding, run3.evidence, index + 1));
    lines2.push("");
  });
  const clusters = clusterFindings(run3);
  let sectionIndex = 3;
  if (strategyEntries.length) {
    lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u65B9\u5411\u8986\u76D6\u4E0E\u6C47\u603B`);
    lines2.push("");
    lines2.push("| \u65B9\u5411 | \u72B6\u6001 | \u63A2\u9488 | \u4E8B\u5B9E | \u53D1\u73B0 | \u5DF2\u9A8C\u8BC1 | \u963B\u585E |");
    lines2.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const item of strategyEntries) {
      lines2.push(`| ${item.label} | ${item.covered ? "\u5DF2\u5B8C\u6210" : "**\u672A\u6267\u884C**"} | ${item.tasks} | ${item.facts} | ${item.findings} | ${item.verified} | ${item.blockers} |`);
    }
    lines2.push("");
    const groups = groupCoverage(run3).filter((item) => item.total > 0);
    if (groups.length) {
      lines2.push(`\u8986\u76D6\u6309\u7EC4\u770B\uFF1A${groups.map((item) => `${item.label} ${item.covered}/${item.total}${item.empty ? "\uFF08**\u8FD9\u4E00\u7C7B\u6CA1\u4EBA\u770B**\uFF09" : ""}`).join(" \xB7 ")}`);
      lines2.push("");
    }
    if (uncovered.length) {
      lines2.push(`> \u672A\u6267\u884C\u7684\u65B9\u5411\uFF08${uncovered.map((item) => item.label).join("\u3001")}\uFF09\u4E0D\u5728\u672C\u6B21\u7ED3\u8BBA\u91CC\u2014\u2014\u8981\u8986\u76D6\u5B83\u4EEC\u5C31\u518D\u6D3E\u4E00\u6B21\u3002`);
      lines2.push("");
    }
  }
  if (clusters.length) {
    lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u4E3B\u6B21\u95EE\u9898\uFF08\u8DE8\u65B9\u5411\uFF09`);
    lines2.push("");
    lines2.push("\u540C\u4E00\u5904\u88AB\u591A\u4E2A\u6765\u6E90/\u65B9\u5411\u540C\u65F6\u70B9\u5230\u7684\u6392\u5728\u524D\u9762\u2014\u2014\u90A3\u662F\u540C\u4E00\u4E2A\u6839\u56E0\u7684\u4E0D\u540C\u4FA7\u9762\u3002");
    lines2.push("");
    lines2.push("| # | \u4F4D\u7F6E | \u6700\u9AD8\u4E25\u91CD\u5EA6 | \u6D89\u53CA\u65B9\u5411 | \u5370\u8BC1 | \u5DF2\u9A8C\u8BC1 | \u4EE3\u8868\u53D1\u73B0 |");
    lines2.push("| --- | --- | --- | --- | --- | --- | --- |");
    clusters.slice(0, 12).forEach((cluster, index) => {
      const lead = [...cluster.findings].sort(compareFindings)[0];
      lines2.push(`| ${index + 1} | \`${cluster.key}\` | ${severityLabel(cluster.severity)} | ${cluster.strategies.join("\u3001")} | ${cluster.sources.length} | ${cluster.verified} | ${lead.title.replace(/\|/g, "\\|").slice(0, 70)} |`);
    });
    lines2.push("");
  }
  if (run3.findings.length) {
    const checks = checklistOf(run3);
    const stats = checklistStats(run3);
    lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u5F85\u68C0\u67E5\u9879\uFF08${checks.length} \u6761\uFF09`);
    lines2.push("");
    lines2.push(
      `> \u590D\u6838\u72B6\u6001\uFF1A\u5F85\u68C0\u67E5 ${stats.open} \xB7 \u5DF2\u4FEE\u590D ${stats.fixed} \xB7 \u4ECD\u672A\u4FEE\u590D ${stats.unfixed} \xB7 \u8BF4\u4E0D\u6E05 ${stats.unclear}${stats.obsolete ? ` \xB7 \u573A\u666F\u5DF2\u53D8 ${stats.obsolete}` : ""}${stats.dismissed ? `\uFF1B\u53E6\u6709 ${stats.dismissed} \u6761\u88AB\u624B\u52A8\u79FB\u9664\u6E05\u5355\uFF08\u62A5\u544A\u4E0E\u8BC1\u636E\u4E0D\u53D7\u5F71\u54CD\uFF09` : ""}\u3002\u590D\u6838\u53EA\u56DE\u7B54"\u8FD9\u6761\u8FD8\u5728\u4E0D\u5728"\uFF0C\u4E0D\u4EA7\u751F\u65B0\u95EE\u9898\u3002`
    );
    lines2.push("");
    for (const item of checks) {
      const finding = item.finding;
      const box = item.status === "fixed" ? "[x]" : item.status === "obsolete" ? "[-]" : "[ ]";
      const where = finding.where ? ` \xB7 \`${finding.where}\`` : "";
      const note = item.result?.note ? ` \u2014\u2014 ${item.result.note}` : "";
      lines2.push(`- ${box} [${severityLabel(finding.severity)}] ${finding.title}${where} \xB7 ${checkStatusLabel(item.status)}${note}`);
    }
    if (!checks.length) lines2.push("\uFF08\u6E05\u5355\u4E3A\u7A7A\uFF1A\u6240\u6709\u6761\u76EE\u90FD\u88AB\u624B\u52A8\u79FB\u9664\u4E86\u3002\uFF09");
    lines2.push("");
  }
  lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u6D4B\u8BD5\u65B9\u6848`);
  lines2.push("");
  lines2.push("\u4ECE\u8FD9\u6B21\u53D1\u73B0\u63A8\u51FA\u6765\u7684\u4E00\u4EFD**\u53EF\u6267\u884C\u7684\u6D4B\u8BD5\u65B9\u6848**\uFF1A\u6BCF\u6761\u662F\u4E00\u6BB5\u80FD\u5199\u8FDB\u4ED3\u5E93\u3001\u80FD\u5B9E\u9645\u6267\u884C\u7684\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801\u3002");
  lines2.push("");
  lines2.push('> \u9010\u6761\u53D1\u73B0\u7684\u53EF\u6267\u884C\u7528\u4F8B\u5728\u4E0A\u9762\u7684"\u7528\u4F8B\uFF08\u53EF\u6267\u884C\uFF09"\u91CC\uFF08\u9762\u677F\u300C\u53D1\u73B0\u300D\u9875\u7B7E\u4E0A\u6BCF\u6761\u80FD\u76F4\u63A5\u300C\u8DD1\u7528\u4F8B\u300D\uFF0C\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\uFF09\u3002\u8FD9\u4E00\u533A\u662F\u8FD9\u6279\u53D1\u73B0\u63A8\u51FA\u6765\u7684\u6574\u4F53\u65B9\u6848\uFF1B\u9762\u677F\u7684\u300C\u65B9\u6848\u300D\u9875\u7B7E**\u6682\u65F6\u6536\u8D77**\uFF08\u53EA\u7559 TODO \u5360\u4F4D\uFF09\uFF0C\u65B9\u6848\u6570\u636E\u4E0E\u5DE5\u5177\u90FD\u8FD8\u5728\u3002');
  lines2.push("");
  const planStats_ = planStats(run3);
  if (planStats_.unit + planStats_.e2e) lines2.push(`> \u53EF\u8FD0\u884C ${planStats_.runnable}/${planStats_.unit + planStats_.e2e}\uFF08\u5E26\u53EF\u6267\u884C\u4EE3\u7801\u7684\u6761\u6570\uFF09\u3002`);
  lines2.push("");
  for (const [label, items] of [["\u5355\u5143\u6D4B\u8BD5", run3.plan.unit], ["\u7AEF\u5230\u7AEF", run3.plan.e2e]]) {
    lines2.push(`### ${label}\uFF08${items.length} \u6761\uFF09`);
    lines2.push("");
    if (!items.length) {
      lines2.push("\uFF08\u8FD8\u6CA1\u8BB0\u5F55\u3002\u7528 `tester_plan` \u8865\uFF1A\u6BCF\u6761\u5FC5\u987B\u5E26**\u53EF\u6267\u884C\u7684\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801**\uFF0C\u4E0D\u662F\u63CF\u8FF0\u3002\uFF09");
      lines2.push("");
      continue;
    }
    items.forEach((item, index) => {
      const where = item.target ? ` \xB7 \`${item.target}\`` : "";
      lines2.push(`${index + 1}. **${item.title}**${where}`);
      if (item.code.trim()) lines2.push("", fence(item.code, "ts"));
      else lines2.push("", "> \u8FD8\u53EA\u662F\u63CF\u8FF0\uFF08\u6CA1\u6709\u53EF\u6267\u884C\u4EE3\u7801\uFF09\uFF1A\u8DD1\u4E0D\u4E86\uFF0C\u4E5F\u5C31\u6CA1\u6CD5\u9A8C\u6536\u3002");
      lines2.push("");
    });
  }
  lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u8FC7\u7A0B`);
  lines2.push("");
  lines2.push("| \u65F6\u95F4 | \u9636\u6BB5 | \u53D1\u751F\u4E86\u4EC0\u4E48 |");
  lines2.push("| --- | --- | --- |");
  for (const event of run3.events.slice(-40)) {
    lines2.push(`| ${new Date(event.at).toISOString().slice(11, 19)} | ${event.phase} | ${event.message.replace(/\|/g, "\\|")} |`);
  }
  lines2.push("");
  if (run3.tasks.length) {
    lines2.push("### \u63A2\u9488");
    lines2.push("");
    lines2.push("| \u4EFB\u52A1 | \u8303\u56F4 | \u72B6\u6001 | \u547D\u4EE4 | \u53D1\u73B0 | \u6458\u8981 |");
    lines2.push("| --- | --- | --- | --- | --- | --- |");
    const seen = /* @__PURE__ */ new Map();
    for (const task of run3.tasks) {
      const key = task.strategy ?? task.id;
      const times = (seen.get(key) ?? 0) + 1;
      seen.set(key, times);
      lines2.push(`| ${task.label}${times > 1 ? `\uFF08\u7B2C ${times} \u6B21\uFF09` : ""} | ${task.area} | ${task.state}${task.error ? `\uFF08${task.error.replace(/\|/g, "\\|").slice(0, 80)}\uFF09` : ""} | ${task.commandsRun} | ${task.findingIds.length} | ${(task.summary ?? "").replace(/\|/g, "\\|").slice(0, 80)} |`);
    }
    lines2.push("");
  }
  lines2.push(`## ${sectionNo(sectionIndex++)}\u3001\u8BC1\u636E\u9644\u5F55\uFF08${run3.evidence.length} \u6761\uFF09`);
  lines2.push("");
  run3.evidence.forEach((raw, index) => {
    const item = redactedEvidence(raw);
    lines2.push(`**${index + 1}.** \`${item.command || "(\u6CA1\u6709\u547D\u4EE4)"}\`${item.exitCode === void 0 ? "" : ` \u2192 exit ${item.exitCode}`}${item.cwd ? `\uFF08\u5728 \`${item.cwd}\`\uFF09` : ""} \xB7 \u6765\u6E90 ${item.source} \xB7 ${new Date(item.at).toISOString()}`);
    lines2.push(fence(item.output || "(\u65E0\u8F93\u51FA)", "text"));
  });
  if (!run3.evidence.length) lines2.push("\uFF08\u6CA1\u6709\u5F52\u6863\u4EFB\u4F55\u8BC1\u636E\u3002\uFF09");
  return lines2.join("\n");
}

// src/pro-tester/reporting/receipt.ts
function formatReportReceipt(run3, file) {
  const cards = scorecard(run3);
  const cases = caseStats(run3.findings);
  const checks = checklistStats(run3);
  const plans = planStats(run3);
  const reproducible = run3.findings.filter(isReproducible).sort(compareFindings).length;
  const suspects = run3.findings.length - reproducible;
  const lines2 = [];
  if (!cards.total) {
    lines2.push("**\u8FD9\u4EFD\u62A5\u544A\u91CC\u4E00\u6761\u53D1\u73B0\u90FD\u6CA1\u6709**\uFF1A\u8981\u4E48\u8FD9\u5757\u786E\u5B9E\u5E72\u51C0\uFF0C\u8981\u4E48\u4FA6\u5BDF\u8303\u56F4\u6CA1\u8986\u76D6\u5230\u771F\u5B9E\u8DEF\u5F84\u2014\u2014\u5148\u6000\u7591\u540E\u8005\u3002");
  } else {
    lines2.push(`\u62A5\u544A\u5199\u5B8C\u4E86\uFF1A**${cards.total} \u6761\u53D1\u73B0**\uFF08\u5DF2\u9A8C\u8BC1 ${cards.verified} / \u4EC5\u9759\u6001 ${cards.static}\uFF0C\u963B\u585E ${cards.blockers}\uFF09\u3002`);
  }
  lines2.push("", `- \u843D\u5728\uFF1A\`${file.path}\`\uFF08${formatBytes(file.bytes)}${file.replaced ? "\uFF0C\u8986\u76D6\u4E86\u4E0A\u4E00\u7248" : ""}${file.unchanged ? "\uFF0C\u4E0E\u76D8\u4E0A\u90A3\u4EFD\u4E00\u5B57\u4E0D\u5DEE\u3001\u6CA1\u6709\u91CD\u5199" : ""}\uFF09`);
  lines2.push(`- \u62AC\u5934\uFF1A\u8303\u56F4=${describeScope(run3.scope)}${run3.scope.claim ? `\uFF1B\u8981\u9A8C\u8BC1\u7684\u58F0\u79F0=${run3.scope.claim}` : ""}`);
  lines2.push(`- \u4E00\u3001\u53EF\u590D\u73B0\u7684\u95EE\u9898\uFF1A${reproducible} \u6761\uFF1B\u4E8C\u3001\u672A\u9A8C\u8BC1\u7684\u6000\u7591\uFF1A${suspects} \u6761`);
  const clusters = clusterFindings(run3).slice(0, 5);
  if (clusters.length) {
    lines2.push(`- \u4E3B\u6B21\uFF08\u8DE8\u65B9\u5411\uFF0C\u540C\u4E00\u5904\u88AB\u591A\u4E2A\u6765\u6E90\u70B9\u5230\u7684\u5728\u524D\uFF09\uFF1A${clusters.map((cluster) => `\`${cluster.key}\`\xD7${cluster.findings.length}`).join(" \xB7 ")}`);
  }
  lines2.push(`- \u7528\u4F8B\uFF1A${cases.runnable} \u6761\u5E26\u53EF\u6267\u884C\u7528\u4F8B\uFF0C\u8DD1\u8FC7 ${cases.ran} \u6761\uFF08\u6293\u4F4F\u73B0\u8C61 ${cases.caught} / \u901A\u8FC7 ${cases.passing} / \u8D85\u65F6 ${cases.timeout} / \u6CA1\u8DD1\u8D77\u6765 ${cases.notRun}\uFF09${cases.missing ? `\uFF1B**${cases.missing} \u6761\u53EA\u6709\u4E00\u53E5\u8BDD**` : ""}`);
  lines2.push(`- \u5F85\u68C0\u67E5\u9879\uFF1A${checks.total} \u6761\uFF08\u5F85\u68C0\u67E5 ${checks.open} / \u5DF2\u4FEE\u590D ${checks.fixed} / \u4ECD\u672A\u4FEE\u590D ${checks.unfixed} / \u8BF4\u4E0D\u6E05 ${checks.unclear}${checks.obsolete ? ` / \u573A\u666F\u5DF2\u53D8 ${checks.obsolete}` : ""}\uFF09`);
  lines2.push(`- \u6D4B\u8BD5\u65B9\u6848\uFF1A\u5355\u6D4B ${plans.unit} \u6761 + \u7AEF\u5230\u7AEF ${plans.e2e} \u6761\uFF0C\u5176\u4E2D ${plans.runnable} \u6761\u5E26\u53EF\u6267\u884C\u4EE3\u7801`);
  const uncovered = strategySummary(run3).filter((item) => !item.custom && !item.covered);
  if (uncovered.length) {
    lines2.push("", `> \u672A\u6267\u884C\u7684\u65B9\u5411\uFF08${uncovered.map((item) => item.label).join("\u3001")}\uFF09\u4E0D\u5728\u672C\u6B21\u7ED3\u8BBA\u91CC\u2014\u2014\u8981\u8986\u76D6\u5B83\u4EEC\u5C31\u518D\u6D3E\u4E00\u6B21\uFF0C\u7136\u540E\u91CD\u65B0\u51FA\u62A5\u544A\u3002`);
  }
  lines2.push(
    "",
    "**\u63A5\u4E0B\u6765\u600E\u4E48\u7528\u8FD9\u4EFD\u62A5\u544A**\uFF1A",
    "- \u8981\u7EC6\u8282\uFF08\u67D0\u6761\u53D1\u73B0\u7684\u590D\u73B0\u6B65\u9AA4\u3001\u6839\u56E0\u3001\u7ED3\u8BBA\u3001\u8BC1\u636E\u539F\u6587\uFF09\u5C31**\u8BFB\u90A3\u4E2A\u6587\u4EF6**\uFF0C\u522B\u8BA9\u5BBF\u4E3B\u628A\u6574\u4EFD\u62A5\u544A\u8D34\u56DE\u5BF9\u8BDD\uFF1B",
    "- \u4EA4\u56DE\u7ED9\u7528\u6237\u7684\u7ED3\u8BBA\u91CC**\u5F15\u7528\u8DEF\u5F84**\uFF08\u7528\u6237\u70B9\u5F97\u5F00\uFF09\uFF0C\u4E0D\u8981\u628A\u62A5\u544A\u6B63\u6587\u6284\u8FDB\u6700\u540E\u4E00\u8F6E\u56DE\u590D\uFF1B",
    "- \u7528\u6237\u8981\u52A8\u624B\u4FEE\u65F6\uFF0C\u9762\u677F\u4E0A\u7684\u300C\u5F00\u59CB\u4FEE\u590D\u300D\u4F1A\u628A\u6309\u4E3B\u6B21\u6392\u597D\u7684\u6761\u76EE\u6E05\u5355\u8FDE\u540C\u8FD9\u4E2A\u8DEF\u5F84\u6295\u8FDB\u5BF9\u8BDD\u3002"
  );
  return lines2.join("\n");
}
async function saveReport(deps, run3, markdown, cwd) {
  if (!markdown) return { path: "", bytes: 0, replaced: false, unchanged: true };
  const previous = await deps.reportFile.read({ run: run3, cwd });
  try {
    const written = await deps.reportFile.write({ run: run3, markdown, cwd, ...previous === void 0 ? {} : { previous } });
    await deps.remember?.(written.path);
    return { path: written.display, bytes: written.bytes, replaced: written.replaced, unchanged: written.unchanged };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.logWarn?.("\u9762\u677F\u300C\u590D\u5236\u62A5\u544A\u300D\uFF1A\u62A5\u544A\u6CA1\u80FD\u843D\u76D8\uFF08\u590D\u5236\u7167\u65E7\u53EF\u7528\uFF09", { error: reason });
    return { path: "", bytes: 0, replaced: false, unchanged: false, error: reason };
  }
}

// src/pro-tester/reporting/status.ts
function renderStatus(run3) {
  if (!run3) return JSON.stringify({ run: null, note: "\u8FD8\u6CA1\u6709 run\u3002\u7528 tester_run \u5F00\u4E00\u4E2A\uFF08\u9762\u677F\u4E0A\u4E5F\u80FD\u65B0\u5EFA\uFF09\u3002" }, null, 2);
  const cards = scorecard(run3);
  const attempts = latestAttempts(run3);
  return JSON.stringify(
    {
      run: {
        id: run3.id,
        title: run3.title,
        phase: run3.phase,
        scope: run3.scope,
        // 报告落在哪：模型要么引用它、要么去读它——**都不该把报告正文贴回对话**（一份三万多个 token）。
        ...run3.reportAt ? { reportAt: run3.reportAt } : {},
        ...run3.reportPath ? { reportPath: run3.reportPath } : {}
      },
      scorecard: cards,
      tasks: attempts.map(({ task, attempts: times }) => ({
        id: task.id,
        label: task.label,
        area: task.area,
        state: task.state,
        commandsRun: task.commandsRun,
        findings: task.findingIds.length,
        ...times > 1 ? { attempts: times } : {},
        ...task.error ? { error: task.error } : {}
      })),
      findings: run3.findings.map((finding) => ({
        id: finding.id,
        title: finding.title,
        kind: finding.kind,
        severity: finding.severity,
        area: finding.area,
        ...finding.where ? { where: finding.where } : {},
        evidenceLevel: finding.evidenceLevel,
        evidence: finding.evidenceIds.length,
        // 用例：能不能跑、跑出来是什么——模型据此决定"补用例 / 去跑一次"，而不是凭印象。
        // 判词取 `caseOutcomeOf`（超时与"没跑起来"在这里就是两个不同的值：它们都不是"抓住了"）。
        hasCase: isRunnable(finding.case),
        ...finding.case?.run ? { caseRun: { outcome: caseOutcomeOf(finding.case.run), exitCode: finding.case.run.exitCode, at: finding.case.run.at } } : {}
      })),
      cases: caseStats(run3.findings),
      plan: planStats(run3),
      // 待检查清单：模型看状态时就该知道"还有几条没修、几条没复核"。
      checklist: checklistStats(run3),
      // 跨方向汇总：模型看状态时就该知道"哪一处被多个方向同时点到"。
      strategies: strategySummary(run3),
      clusters: clusterFindings(run3).slice(0, 8).map((cluster) => ({
        where: cluster.key,
        severity: cluster.severity,
        strategies: cluster.strategies,
        sources: cluster.sources.length,
        findings: cluster.findings.length,
        verified: cluster.verified
      })),
      lastEvents: run3.events.slice(-8).map((event) => `${event.phase}: ${event.message}`),
      next: nextActions(run3)
    },
    null,
    2
  );
}
function nextActions(run3) {
  const cards = scorecard(run3);
  const actions = [];
  if (!run3.tasks.length) actions.push("\u8FD8\u6CA1\u6709\u6D3E\u8FC7\u63A2\u9488\uFF1A\u76F4\u63A5 tester_dispatch\uFF08\u9ED8\u8BA4\u628A\u5168\u90E8\u65B9\u5411\u5E76\u884C\u653E\u51FA\u53BB\uFF09\uFF1B\u53EA\u6709\u660E\u786E\u53EA\u60F3\u770B\u67D0\u51E0\u5757\u65F6\u624D\u7528 strategies \u6536\u7A84\u3002");
  if (hasActiveTasks(run3)) actions.push("\u6709\u63A2\u9488\u6B63\u5728\u6267\u884C\uFF1A\u7528 tester_status \u6216\u53F3\u4FA7\u9762\u677F\u770B\u8FDB\u5EA6\uFF0C\u7B49\u5B83\u4EEC\u56DE\u6536\u3002");
  const uncovered = strategySummary(run3).filter((item) => !item.custom && !item.covered);
  if (uncovered.length) actions.push(`\u8FD8\u6CA1\u6267\u884C\u7684\u65B9\u5411\uFF1A${uncovered.map((item) => item.label).join("\u3001")}\u2014\u2014\u8865\u6D3E\u4E00\u6B21 tester_dispatch \u5C31\u80FD\u8986\u76D6\uFF1B\u62A5\u544A\u91CC\u4F1A\u628A\u5B83\u4EEC\u6807\u6210"\u672A\u6267\u884C"\u3002`);
  if (cards.static > 0 && cards.verified === 0) actions.push(`\u76EE\u524D ${cards.static} \u6761\u5168\u662F"\u4EC5\u9759\u6001"\uFF1A\u6311\u6700\u6709\u4EF7\u503C\u7684\u4E00\u6761\uFF0C\u6784\u9020\u8F93\u5165\u5B9E\u9645\u6267\u884C\u4E00\u904D\uFF0C\u628A\u5B83\u53D8\u6210\u53EF\u590D\u73B0\u7684\u3002`);
  if (cards.static > cards.verified) actions.push('"\u4EC5\u9759\u6001"\u6BD4"\u5DF2\u9A8C\u8BC1"\u591A\uFF1A\u7EE7\u7EED\u9A8C\u8BC1\uFF0C\u522B\u6025\u7740\u5199\u62A5\u544A\u3002');
  if (run3.findings.some((finding) => !finding.test && !isRunnable(finding.case))) actions.push('\u6709\u53D1\u73B0\u65E2\u6CA1\u6709\u7528\u4F8B\u3001\u4E5F\u6CA1\u5199"\u80FD\u6293\u4F4F\u5B83\u7684\u6D4B\u8BD5"\uFF1A\u7F3A\u4E86\u8FD9\u4E00\u6761\uFF0C\u6539\u5B8C\u8FD8\u4F1A\u56DE\u6765\u3002');
  const cases = caseStats(run3.findings);
  if (cases.missing > 0) actions.push(`\u6709 ${cases.missing} \u6761\u53D1\u73B0\u6CA1\u6709\u53EF\u6267\u884C\u7528\u4F8B\uFF08\u53EA\u6709\u4E00\u53E5\u8BDD\uFF09\uFF1A\u80FD\u5199\u6210\u7528\u4F8B\u7684\u7528 tester_finding \u7684 case \u8865\u4E0A\uFF08\u4EE3\u7801 + \u843D\u70B9 + \u547D\u4EE4\uFF09\u3002`);
  else if (cases.runnable > cases.ran) actions.push(`\u6709 ${cases.runnable - cases.ran} \u6761\u53D1\u73B0\u7684\u7528\u4F8B\u8FD8\u6CA1\u8DD1\u8FC7\uFF1A\u5728\u9762\u677F\u300C\u53D1\u73B0\u300D\u9875\u7B7E\u4E0A\u70B9\u300C\u8DD1\u7528\u4F8B\u300D\uFF0C\u8F93\u51FA\u4F1A\u5F52\u6863\u6210\u8BC1\u636E\u3002`);
  const inconclusive = cases.timeout + cases.notRun;
  if (inconclusive > 0) actions.push(`\u6709 ${inconclusive} \u6761\u7528\u4F8B\u6CA1\u7ED9\u51FA\u7ED3\u8BBA\uFF08\u8D85\u65F6 ${cases.timeout} / \u6CA1\u8DD1\u8D77\u6765 ${cases.notRun}\uFF09\uFF1A\u8FD9\u4E24\u7C7B\u90FD\u4E0D\u662F"\u73B0\u8C61\u88AB\u6293\u4F4F"\uFF0C\u5148\u628A\u8DD1\u6CD5\u4FEE\u5BF9\u518D\u7B97\u7ED3\u8BBA\u3002`);
  const checks = checklistStats(run3);
  if (checks.unfixed > 0) actions.push(`\u6709 ${checks.unfixed} \u6761\u590D\u6838\u4E3A"\u4ECD\u672A\u4FEE\u590D"\uFF1A\u7EE7\u7EED\u4FEE\uFF0C\u4FEE\u5B8C\u518D\u590D\u6838\u3002`);
  if (checks.open > 0) actions.push(`\u8FD8\u6709 ${checks.open} \u6761\u5F85\u68C0\u67E5\u9879\u6CA1\u590D\u6838\uFF1A\u7528 tester_dispatch({checks:[\u2026]}) \u590D\u6838\uFF08\u53EA\u56DE\u7B54\u6BCF\u6761\u8FD8\u5728\u4E0D\u5728\uFF0C\u4E0D\u4EA7\u751F\u65B0\u53D1\u73B0\uFF09\uFF0C\u9762\u677F\u4E0A\u4E5F\u6709\u300C\u6821\u9A8C\u5B8C\u6210\u60C5\u51B5\u300D\u3002`);
  if (checks.unclear > 0) actions.push(`\u6709 ${checks.unclear} \u6761\u590D\u6838\u4E3A"\u8BF4\u4E0D\u6E05"\uFF1A\u590D\u6838\u8005\u62FF\u4E0D\u51C6\u2014\u2014\u8981\u4E48\u8865\u4E00\u4E2A\u53EF\u6267\u884C\u7684\u68C0\u67E5\uFF0C\u8981\u4E48\u4EBA\u5DE5\u770B\u4E00\u773C\u3002`);
  if (checks.obsolete > 0) actions.push(`\u6709 ${checks.obsolete} \u6761\u590D\u6838\u4E3A"\u573A\u666F\u5DF2\u53D8"\uFF1A\u4FEE\u590D/\u91CD\u6784\u540E\u539F\u5224\u636E\u5DF2\u7ECF\u4E0D\u5B58\u5728\uFF0C\u6E05\u5355\u4E0D\u518D\u8FFD\u5B83\u4EEC\uFF08\u6BCF\u6761\u7684\u539F\u56E0\u5199\u5728\u590D\u6838\u8BF4\u660E\u91CC\uFF09\u3002`);
  const plans = planStats(run3);
  if (run3.findings.length && (!plans.unit || !plans.e2e)) actions.push("\u6574\u4F53\u6D4B\u8BD5\u65B9\u6848\u8FD8\u6CA1\u8BB0\u5168\uFF1A\u7528 tester_plan \u8865\u5355\u6D4B\u4E0E\u7AEF\u5230\u7AEF\u5404\u82E5\u5E72\u6761\uFF08\u6BCF\u6761\u90FD\u8981\u5E26**\u53EF\u6267\u884C\u7684\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801**\uFF0C\u4E0D\u662F\u63CF\u8FF0\uFF09\u3002");
  else if (plans.unit + plans.e2e > plans.runnable) actions.push(`\u65B9\u6848\u91CC\u6709 ${plans.unit + plans.e2e - plans.runnable} \u6761\u8FD8\u53EA\u662F\u63CF\u8FF0\uFF08\u6CA1\u6709\u4EE3\u7801\uFF09\uFF1A\u8865\u4E0A\u7528\u4F8B\u4EE3\u7801\u2014\u2014\u90A3\u4E00\u6BB5\u4EE3\u7801\u672C\u8EAB\u5C31\u662F\u8981\u4EA4\u4ED8\u7684\u4E1C\u897F\u3002`);
  if (run3.reportPath) actions.push(`\u62A5\u544A\u5DF2\u7ECF\u843D\u5728 ${run3.reportPath}\uFF1A\u8981\u7EC6\u8282\u8BFB\u5B83\uFF0C\u4EA4\u56DE\u7528\u6237\u7684\u7ED3\u8BBA\u91CC\u5F15\u7528\u8FD9\u4E2A\u8DEF\u5F84\uFF0C\u522B\u628A\u62A5\u544A\u6B63\u6587\u8D34\u8FDB\u5BF9\u8BDD\u3002`);
  else if (cards.verified > 0 && run3.plan.unit.length && run3.plan.e2e.length) actions.push("\u6750\u6599\u9F50\u4E86\uFF1A\u7528 tester_report \u51FA\u62A5\u544A\uFF08\u6574\u4EFD\u62A5\u544A\u5199\u8FDB\u6587\u4EF6\uFF0C\u56DE\u6267\u91CC\u53EA\u7ED9\u8DEF\u5F84\u2014\u2014\u9762\u677F\u300C\u590D\u5236\u62A5\u544A\u300D\u62FF\u5230\u7684\u662F\u540C\u4E00\u4EFD\uFF09\u3002");
  return actions;
}

// src/pro-tester/reporting/detail.ts
function detailOf(run3, id) {
  if (!id) return null;
  const finding = run3.findings.find((candidate) => candidate.id === id);
  if (finding) {
    const evidence = run3.evidence.filter((item) => finding.evidenceIds.includes(item.id));
    return {
      finding,
      evidence,
      // "支撑证据"= 有命令且有输出的那几条。判据与 `evidenceLevelOf` 是同一个（`isDecisive`）。
      supporting: evidence.filter(isDecisive),
      task: run3.tasks.find((task2) => task2.id === finding.source) ?? null
    };
  }
  const task = run3.tasks.find((candidate) => candidate.id === id);
  if (task) {
    return {
      task,
      findings: run3.findings.filter((candidate) => candidate.source === task.id),
      evidence: run3.evidence.filter((item) => item.source === task.id)
    };
  }
  return null;
}

// src/pro-tester/dispatch/provider.ts
var MAX_CONCURRENCY = 8;
var DEFAULT_CONCURRENCY = 4;
function pickProvider(seam, requested) {
  const names = seam.list();
  if (requested) {
    return names.includes(requested) ? { provider: requested } : { unavailable: `\u8FD9\u53F0\u5BBF\u4E3B\u4E0A\u6CA1\u6709\u540D\u4E3A \`${requested}\` \u7684\u5B50\u4EE3\u7406\u63D0\u4F9B\u65B9\uFF08\u6709\uFF1A${names.join(", ") || "\u65E0"}\uFF09\u3002` };
  }
  for (const candidate of ["spawn", "fork"]) if (names.includes(candidate)) return { provider: candidate };
  return { unavailable: `\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u6709\u6CE8\u518C\u4EFB\u4F55\u5B50\u4EE3\u7406\u63D0\u4F9B\u65B9\uFF08\u6709\uFF1A${names.join(", ") || "\u65E0"}\uFF09\uFF0C\u65E0\u6CD5\u5E76\u884C\u5206\u6D3E\u3002` };
}
function parallelism(subagents) {
  if (!subagents) return { available: false, providers: [], reason: "\u5BBF\u4E3B\u6CA1\u6709 subagents \u670D\u52A1" };
  const providers = subagents.list();
  const picked = pickProvider(subagents);
  return picked.provider ? { available: true, providers } : { available: false, providers, reason: picked.unavailable ?? "\u6CA1\u6709\u53EF\u7528\u7684\u5B50\u4EE3\u7406\u63D0\u4F9B\u65B9" };
}

// src/pro-tester/analysis/case-overlaps.ts
import { readFileSync } from "node:fs";
import { join as join3 } from "node:path";
var normalize = (text2) => text2.replace(/[\s，。、：；！？"'`（）()【】\[\]—…·,.:;!?-]/g, "").toLowerCase();
function profileCase(caseItem, repo) {
  const text2 = (() => {
    if (caseItem.code?.trim()) return caseItem.code;
    try {
      return readFileSync(join3(repo, caseItem.target ?? ""), "utf8");
    } catch {
      return "";
    }
  })();
  const modules = [...new Set([...text2.matchAll(/from\s+'([^']*\/src\/[^']+)'/g)].map((m) => m[1].replace(/^.*?(?=src\/)/, "")))].sort();
  const titles = [...text2.matchAll(/^test\(\s*'([^']+)'/gm)].map((m) => normalize(m[1]));
  return { id: caseItem.id, target: caseItem.target ?? "", modules, titles };
}
function overlapGroups(profiles) {
  const groups = [];
  const byTarget = /* @__PURE__ */ new Map();
  for (const profile of profiles) byTarget.set(profile.target, [...byTarget.get(profile.target) ?? [], profile.id]);
  for (const [target, ids] of byTarget) {
    if (ids.length < 2) continue;
    groups.push({
      why: "\u540C\u4E00\u4EFD\u6D4B\u8BD5\u6587\u4EF6\u5728\u6E05\u5355\u91CC\u767B\u8BB0\u4E86\u4E24\u6B21",
      anchor: target,
      caseIds: ids,
      suggestion: "\u5408\u5E76\u6210\u4E00\u6761\uFF08\u7559 id \u66F4\u8D34\u5207\u7684\u90A3\u4E2A\uFF09\uFF0C\u53E6\u4E00\u6761\u6DD8\u6C70\u2014\u2014\u6E05\u5355\u81EA\u5DF1\u91CD\u590D\uFF0C\u540E\u9762\u7684\u5224\u65AD\u90FD\u4F1A\u8DDF\u7740\u91CD\u3002"
    });
  }
  const byModule = /* @__PURE__ */ new Map();
  const byTitle = /* @__PURE__ */ new Map();
  for (const profile of profiles) {
    for (const module of profile.modules) byModule.set(module, [...byModule.get(module) ?? [], profile.id]);
    for (const title of profile.titles) byTitle.set(title, [...byTitle.get(title) ?? [], profile.id]);
  }
  for (const [title, ids] of byTitle) {
    if (ids.length < 2) continue;
    groups.push({
      why: "\u6807\u9898\u5B8C\u5168\u649E\u8F66\uFF08\u89C4\u8303\u5316\u4E4B\u540E\u9010\u5B57\u76F8\u540C\uFF09",
      anchor: title,
      caseIds: ids,
      suggestion: "\u4E24\u4EFD\u51E0\u4E4E\u80AF\u5B9A\u5728\u8BF4\u540C\u4E00\u4EF6\u4E8B\uFF1A\u7559\u8986\u76D6\u9762\u66F4\u5E7F\u7684\u90A3\u4E00\u4EFD\uFF08\u6216\u628A\u72EC\u6709\u7684\u65AD\u8A00\u5E76\u8FC7\u53BB\uFF09\uFF0C\u53E6\u4E00\u4EFD\u6DD8\u6C70\uFF1B**\u5408\u5B8C\u5FC5\u987B\u590D\u8DD1**\uFF0C\u8986\u76D6\u4E0D\u8BB8\u6389\u3002"
    });
  }
  const infra = new Set([...byModule].filter(([, ids]) => ids.length / Math.max(1, profiles.length) > 0.25).map(([module]) => module));
  const focused = profiles.map((profile) => ({ id: profile.id, modules: new Set(profile.modules.filter((module) => !infra.has(module))) }));
  for (let i = 0; i < focused.length; i += 1) {
    for (let j = i + 1; j < focused.length; j += 1) {
      const left = focused[i];
      const right = focused[j];
      if (!left.modules.size || !right.modules.size) continue;
      const shared = [...left.modules].filter((module) => right.modules.has(module));
      const union = (/* @__PURE__ */ new Set([...left.modules, ...right.modules])).size;
      const similarity = shared.length / union;
      if (similarity < 0.7 || shared.length < 2 || union > 6) continue;
      groups.push({
        why: `\u76EF\u7684\u662F\u540C\u4E00\u6279\u6A21\u5757\uFF08\u76F8\u4F3C\u5EA6 ${Math.round(similarity * 100)}%\uFF0C\u5171\u6709 ${shared.slice(0, 3).join("\u3001")}\uFF09`,
        anchor: shared.slice(0, 3).join("\u3001"),
        caseIds: [left.id, right.id],
        suggestion: '\u5148\u770B\u5B83\u4EEC\u6D4B\u7684\u662F\u4E0D\u662F\u540C\u4E00\u6279\u5206\u652F\uFF1A\u91CD\u590D\u7684\u5E76\u6210\u4E00\u4EFD\uFF1B\u786E\u5B9E\u4E00\u4EFD\u8D70\u4E3B\u8DEF\u5F84\u3001\u4E00\u4EFD\u8865\u5206\u652F\u7684\uFF0C\u628A"\u4E3A\u4EC0\u4E48\u4E24\u4EFD\u90FD\u8981"\u5199\u8FDB note \u4FDD\u7559\u3002'
      });
    }
  }
  return groups;
}
function scanCaseOverlaps(repo, cases) {
  return overlapGroups(cases.map((item) => profileCase(item, repo)));
}

// src/pro-tester/persistence/governance-store.ts
import { existsSync as existsSync2, mkdirSync, readdirSync as readdirSync3, readFileSync as readFileSync2, rmSync, writeFileSync } from "node:fs";
import { dirname as dirname2, join as join4 } from "node:path";

// src/pro-tester/domain/governance-cases.ts
var GOVERNANCE_DIR = ".pro-tester";
var GOVERNANCE_FILE = `${GOVERNANCE_DIR}/governance.json`;
var CASES_DIR = `${GOVERNANCE_DIR}/cases`;
function caseTargetOf(item) {
  return `${CASES_DIR}/${item.kind}-${item.id}.test.mjs`;
}
function caseCommandOf(item) {
  return `node --test ${item.target ?? caseTargetOf(item)}`;
}
function normalizeCaseItem(raw, fallbackId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const item = raw;
  const purpose = typeof item.purpose === "string" ? item.purpose.trim() : "";
  const code = typeof item.code === "string" ? item.code : "";
  const existing = typeof item.target === "string" && item.target.trim() !== "";
  if (!purpose || !code.trim() && !existing) return void 0;
  const kind = item.kind === "e2e" ? "e2e" : "unit";
  const owned = Boolean(code.trim());
  const status = item.status === "kept" || item.status === "dropped" ? item.status : "new";
  const id = typeof item.id === "string" && item.id ? item.id : fallbackId;
  const target = typeof item.target === "string" && item.target.trim() ? item.target.trim() : caseTargetOf({ kind, id });
  return {
    id,
    kind,
    purpose,
    code,
    target,
    status,
    ...owned ? {} : { note: [item.note?.trim(), "\u4ED3\u5E93\u91CC\u65E2\u6709"].filter(Boolean).join("\uFF1B") },
    at: typeof item.at === "number" ? item.at : 0,
    ...typeof item.scenarioId === "string" && item.scenarioId ? { scenarioId: item.scenarioId } : {},
    ...typeof item.command === "string" && item.command.trim() ? { command: item.command.trim() } : {},
    ...typeof item.note === "string" && item.note.trim() ? { note: item.note.trim() } : {}
  };
}
function managedCases(state) {
  return (state.cases ?? []).filter((item) => item.status !== "dropped");
}
function caseStats2(state) {
  const all = state.cases ?? [];
  const managed = managedCases(state);
  return {
    total: all.length,
    e2e: managed.filter((item) => item.kind === "e2e").length,
    unit: managed.filter((item) => item.kind === "unit").length,
    fresh: managed.filter((item) => item.status === "new").length,
    dropped: all.filter((item) => item.status === "dropped").length,
    managed
  };
}

// src/pro-tester/domain/governance-verdicts.ts
function governanceVerdicts(state) {
  const stats = scenarioStats(state);
  const measured = normalizeMeasurement(state.coverage);
  const scenarioOk = stats.confirmed > 0 && stats.gaps.length === 0 && stats.pending.length === 0;
  const scenarioText = stats.total === 0 ? "\u8FD8\u6CA1\u6709\u573A\u666F\uFF1A\u5148\u8BBE\u8BA1\u4E1A\u52A1\u94FE\u8DEF\uFF0C\u518D\u4E0E\u7528\u6237\u786E\u8BA4" : scenarioOk ? `\u5DF2\u786E\u8BA4 ${stats.confirmed} \u4E2A\u573A\u666F\u5168\u90E8\u6709\u8986\u76D6` : [stats.gaps.length ? `\u8FD8\u6709 ${stats.gaps.length} \u4E2A\u5DF2\u786E\u8BA4\u573A\u666F\u6CA1\u6709\u8986\u76D6` : "", stats.pending.length ? `${stats.pending.length} \u4E2A\u5019\u9009\u8FD8\u6CA1\u4E0E\u7528\u6237\u786E\u8BA4` : ""].filter(Boolean).join("\uFF1B") || '\u8FD8\u6CA1\u6709\u786E\u8BA4\u8981\u505A\u7684\u573A\u666F\uFF08\u5019\u9009\u90FD\u6CA1\u5B9A\uFF0C\u6216\u8005\u90FD\u88AB\u6807\u6210"\u4E0D\u9700\u8981"\uFF09';
  const rate = (target, actual, what) => {
    if (actual === void 0) return { label: what, target, ok: false, text: `\u8FD8\u6CA1\u6D4B\uFF1A\u8DD1\u4E00\u6B21\u8986\u76D6\u7387\uFF0C\u628A\u547D\u4EE4\u4E0E\u8F93\u51FA\u4E00\u8D77\u4EA4\u56DE\u6765\uFF08\u76EE\u6807 ${percent(target)}\uFF09` };
    const ok = actual >= target;
    return { label: what, target, actual, ok, text: ok ? `${percent(actual)} \u2265 ${percent(target)}` : `${percent(actual)} < ${percent(target)}\uFF08\u8FD8\u5DEE ${percent(target - actual)}\uFF09` };
  };
  return {
    scenario: { label: "\u573A\u666F\u5168\u8986\u76D6", ok: scenarioOk, text: scenarioText },
    e2e: rate(COVERAGE_TARGETS.e2e, measured?.e2e, "\u7AEF\u5230\u7AEF\u8986\u76D6\u7387"),
    total: rate(COVERAGE_TARGETS.total, measured?.total, "\u603B\u8986\u76D6\u7387")
  };
}

// src/pro-tester/domain/governance.ts
var COVERAGE_TARGETS = { e2e: 0.7, total: 0.85 };
var EMPTY_GOVERNANCE = (repo) => ({ repo, scenarios: [], cases: [], updatedAt: 0 });
var SCENARIO_STATUSES = ["proposed", "confirmed", "rejected"];
function percent(value) {
  if (value === void 0 || value === null || Number.isNaN(value)) return "\u672A\u6D4B";
  return `${Math.round(value * 100)}%`;
}
function scenarioRateLabel(stats) {
  return stats.rate === void 0 ? "\u672A\u5F00\u59CB" : percent(stats.rate);
}
function normalizeRate(raw) {
  const value = typeof raw === "string" ? Number(raw.replace(/%$/, "")) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return void 0;
  const rate = value > 1 ? value / 100 : value;
  return rate > 1 ? 1 : rate;
}
function normalizeScenario(raw, fallbackId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const item = raw;
  const name2 = typeof item.name === "string" ? item.name.trim() : "";
  if (!name2) return void 0;
  const steps = Array.isArray(item.steps) ? item.steps.filter((step) => typeof step === "string" && step.trim() !== "") : [];
  const status = SCENARIO_STATUSES.includes(item.status) ? item.status : "proposed";
  const coveredBy = Array.isArray(item.coveredBy) ? item.coveredBy.filter((entry) => typeof entry === "string" && entry.trim() !== "") : [];
  return {
    id: typeof item.id === "string" && item.id ? item.id : fallbackId,
    name: name2,
    steps,
    status,
    at: typeof item.at === "number" ? item.at : 0,
    ...typeof item.expected === "string" && item.expected ? { expected: item.expected } : {},
    ...coveredBy.length ? { coveredBy } : {},
    ...typeof item.note === "string" && item.note ? { note: item.note } : {}
  };
}
function normalizeGovernance(raw, repo) {
  const item = raw ?? {};
  const scenarios = (Array.isArray(item.scenarios) ? item.scenarios : []).map((entry, index) => normalizeScenario(entry, `sc_${index}`)).filter((entry) => Boolean(entry));
  const coverage = normalizeMeasurement(item.coverage);
  const cases = (Array.isArray(item.cases) ? item.cases : []).map((entry, index) => normalizeCaseItem(entry, `case_${index}`)).filter((entry) => Boolean(entry));
  return {
    repo,
    scenarios,
    cases,
    ...coverage ? { coverage } : {},
    updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0
  };
}
function normalizeMeasurement(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const item = raw;
  const e2e = normalizeRate(item.e2e);
  const total = normalizeRate(item.total);
  if (e2e === void 0 || total === void 0) return void 0;
  return {
    e2e,
    total,
    command: typeof item.command === "string" ? item.command : "",
    output: typeof item.output === "string" ? item.output : "",
    at: typeof item.at === "number" ? item.at : 0
  };
}
function scenarioStats(state) {
  const scenarios = state.scenarios;
  const confirmed = scenarios.filter((item) => item.status === "confirmed");
  const coveredIds = new Set(managedCases(state).filter((item) => item.scenarioId).map((item) => item.scenarioId));
  const isCovered = (item) => coveredIds.has(item.id) || (item.coveredBy?.length ?? 0) > 0;
  const covered = confirmed.filter(isCovered);
  return {
    total: scenarios.length,
    proposed: scenarios.filter((item) => item.status === "proposed").length,
    confirmed: confirmed.length,
    rejected: scenarios.filter((item) => item.status === "rejected").length,
    covered: covered.length,
    ...confirmed.length ? { rate: covered.length / confirmed.length } : {},
    gaps: confirmed.filter((item) => !isCovered(item)),
    pending: scenarios.filter((item) => item.status === "proposed")
  };
}
function governanceSummary(state) {
  const stats = scenarioStats(state);
  const measured = normalizeMeasurement(state.coverage);
  const cases = managedCases(state);
  return {
    scenarioCount: stats.total,
    confirmed: stats.confirmed,
    ...stats.rate === void 0 ? {} : { scenarioRate: stats.rate },
    cases: cases.length,
    runnableCases: cases.filter((item) => (item.target ?? item.code ?? "").trim().length > 0 && (isRunnable(item) || Boolean(item.target))).length,
    ...measured ? { e2e: measured.e2e, total: measured.total } : {}
  };
}

// src/pro-tester/persistence/governance-store.ts
function governanceDir(repo) {
  return join4(repo, GOVERNANCE_DIR);
}
function governancePath(repo) {
  return join4(governanceDir(repo), "governance.json");
}
function casePathOf(repo, item) {
  return join4(repo, item.target ?? caseTargetOf(item));
}
async function loadGovernance(repo) {
  const file = governancePath(repo);
  if (!existsSync2(file)) return { state: EMPTY_GOVERNANCE(repo), bad: false };
  try {
    return { state: normalizeGovernance(JSON.parse(readFileSync2(file, "utf8")), repo), bad: false };
  } catch {
    return { state: EMPTY_GOVERNANCE(repo), bad: true };
  }
}
function pruneCases(repo, state) {
  const report = { removed: [], errors: [] };
  const keep = new Set(managedCases(state).filter((item) => (item.code ?? "").trim()).map((item) => casePathOf(repo, item)));
  const dirs = /* @__PURE__ */ new Set([join4(repo, CASES_DIR)]);
  for (const dir of dirs) {
    if (!existsSync2(dir)) continue;
    for (const entry of readdirSync3(dir)) {
      if (!entry.endsWith(".test.mjs")) continue;
      const full = join4(dir, entry);
      if (keep.has(full)) continue;
      try {
        rmSync(full, { force: true });
        report.removed.push(full.slice(repo.length + 1));
      } catch (error) {
        report.errors.push({ path: full, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return report;
}
async function saveGovernance(state) {
  const repo = state.repo;
  mkdirSync(join4(governanceDir(repo), "cases"), { recursive: true, mode: 448 });
  for (const item of managedCases(state)) {
    if (!(item.code ?? "").trim()) continue;
    const file = casePathOf(repo, item);
    mkdirSync(dirname2(file), { recursive: true, mode: 448 });
    const header = `// \u7531 dsh-plugin-pro-tester \u6CBB\u7406\uFF1A${item.purpose}
// \u8DD1\u6CD5\uFF1A${item.command ?? caseCommandOf(item)}

`;
    writeFileSync(file, `${header}${item.code.trimEnd()}
`, "utf8");
  }
  writeFileSync(governancePath(repo), `${JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2)}
`, { mode: 384 });
  return pruneCases(repo, state);
}

// src/pro-tester/panel-rpc/read-handlers.ts
var readHandlers = {
  "pro-tester/state": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load(Boolean(body.reload));
    const run3 = store.current();
    const light = {
      rev: panelRevision(run3, store.revision),
      parallelism: parallelism(deps.subagents),
      host: deps.hostBuild?.() ?? null,
      main: mainStatus(deps, body)
    };
    if (run3 && textOf(body, "rev") === light.rev) return { ...light, unchanged: true };
    return { ...light, run: panelRun(run3) };
  },
  "pro-tester/detail": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    if (!run3) return null;
    return detailOf(run3, typeof body.id === "string" ? body.id : "");
  },
  /**
   * 「复制报告」：把 Markdown 交给面板去复制，**同时把它落成文件**（交付物要能持久化）。
   *
   * 为什么面板这条路也要落：《报告》与工具那条路是同一份（`renderReport`）——工具出过报告、用户在面板上
   * 点「复制报告」，两边看到的必须是同一份内容、同一个落点。落盘失败**不改写报告本身**（复制照旧能成），
   * 只把原因如实带回去（`saved.error`）——面板会显示"没落盘"，而不是让人以为文件在那儿。
   */
  "pro-tester/report": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    const markdown = run3 ? renderReport(run3) : "";
    const saved = run3 && markdown && deps.reportFile ? await saveReport(
      {
        reportFile: deps.reportFile,
        // 落点记回 run（"报告落在哪"只有一个答案）：面板点过之后，「开始修复」的工单里也就有路径了。
        remember: async (path) => {
          await store.mutate((current) => markReported(current, path, false));
        },
        ...deps.logWarn ? { logWarn: deps.logWarn } : {}
      },
      run3,
      markdown,
      // 落点跟着**范围根**走（`reportDirOf` 的判据），工作区只作兜底：与工具那条路同一份规则。
      cwdForPanel(deps, body).cwd
    ) : void 0;
    return { report: markdown, status: run3 ? renderStatus(run3) : renderStatus(null), ...saved ? { saved } : {} };
  },
  /**
   * 「测试方案治理」的读侧：**按仓库**取场景 + 覆盖率（治理治的是这份仓库的测试资产，不是某一次 run）。
   *
   * 仓库从 `cwdForPanel` 来（与探测那一侧同一条判据：body.cwd → 会话工作区 → 进程目录），
   * 面板把用的是哪个来源一并显示（`cwdSource`），免得"看错仓库"长得像"这里没治理过"。
   */
  "pro-tester/governance": async (body, deps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const { state, bad } = await loadGovernance(cwd);
    if (bad) deps.logWarn?.("\u6CBB\u7406\u72B6\u6001\u8BFB\u4E0D\u51FA\u6765\uFF0C\u6309\u7A7A\u767D\u8FD4\u56DE", { cwd });
    const overlaps = scanCaseOverlaps(cwd, state.cases);
    return { ...state, overlaps, cwdSource: source, ...bad ? { note: "\u6CBB\u7406\u72B6\u6001\u6587\u4EF6\u8BFB\u4E0D\u51FA\u6765\uFF08\u5DF2\u6309\u7A7A\u767D\u5904\u7406\uFF0C\u4E0B\u6B21\u8BB0\u5F55\u4F1A\u8986\u76D6\u5B83\uFF09\u3002" } : {} };
  },
  "pro-tester/repos": async (body, deps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const scan = await scanRepos({ cwd });
    return { ...scan, cwdSource: source };
  }
};

// src/pro-tester/method/strategies.ts
var STRATEGY_SKILLS = {
  architecture: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**\u7ED3\u6784\u4E0E\u4F9D\u8D56**\u7684\u95EE\u9898\uFF0C\u4E0D\u662F"\u4EE3\u7801\u597D\u4E0D\u597D\u770B"\uFF1A',
      "- \u4E8B\u5B9E\u91CC\u7684\u884C\u6570\u4E0E\u9876\u5C42\u58F0\u660E\u6570\u53EA\u8BF4\u660E**\u89C4\u6A21**\u2014\u2014\u89C4\u6A21\u5927\u4E0D\u7B49\u4E8E\u67B6\u6784\u9519\u3002\u8981\u6307\u51FA**\u54EA\u51E0\u79CD\u804C\u8D23\u88AB\u585E\u5728\u4E86\u4E00\u8D77**\u3001\u5B83\u4EEC\u672C\u5E94\u5206\u5C5E\u54EA\u4E00\u5C42\u3002",
      '- \u4F9D\u8D56\u8FB9\u8981\u770B**\u65B9\u5411**\uFF1A\u4E0B\u5C42\u662F\u5426 import \u4E86\u4E0A\u5C42\u3001\u754C\u9762\u662F\u5426\u76F4\u63A5\u6301\u6709\u9886\u57DF\u89C4\u5219\u3001\u6709\u6CA1\u6709\u73AF\u3001\u6709\u6CA1\u6709"\u540C\u4E00\u6761\u89C4\u5219\u5728\u4E24\u5C42\u5404\u5199\u4E00\u904D"\u3002',
      '- \u9759\u6001\u4F9D\u8D56\u5206\u6790\u53EA\u662F\u53C2\u8003\u4FE1\u606F\u4E4B\u4E00\uFF1A\u5B83\u7167\u4E0D\u51FA"\u4E1A\u52A1\u89E6\u53D1\u88AB\u585E\u8FDB\u5E95\u5C42"\u8FD9\u7C7B\u9519\u8BEF\uFF0C\u90A3\u8981\u8BFB\u5165\u53E3\u4E0E\u8C03\u7528\u70B9\u3002',
      "- \u6BCF\u6761\u53D1\u73B0\u8BF4\u6E05\uFF1A\u6539\u54EA\u4E00\u5904\u3001\u51ED\u4EC0\u4E48\uFF08\u6587\u4EF6:\u884C\uFF09\u3001\u4E0D\u4FEE\u7684\u4EE3\u4EF7\u3002",
      '\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u8FD9\u4E2A\u6846\u67B6/\u8BED\u8A00\u7684\u5B98\u65B9\u5206\u5C42\u4E0E\u4F9D\u8D56\u7EA6\u5B9A**\u2014\u2014\u5B98\u65B9\u63A8\u8350\u7684\u9879\u76EE\u7ED3\u6784\u3001\u5B98\u65B9\u7684\u67B6\u6784\u7EA6\u675F\u89C4\u5219\uFF08\u8FB9\u754C\u7C7B lint \u63D2\u4EF6\uFF09\u3001"\u8FD9\u4E00\u7248\u5B98\u65B9\u63A8\u8350\u600E\u4E48\u505A"\u6709\u6CA1\u6709\u53D8\u3002\u6838\u4E0D\u5230\u5C31\u6309\u5185\u805A/\u8026\u5408\u7684\u7B2C\u4E00\u6027\u539F\u7406\u8BBA\u8BC1\uFF0C\u5E76\u6807\u660E\u8FD9\u662F\u672C\u673A\u5224\u65AD\u800C\u4E0D\u662F\u5B98\u65B9\u7ED3\u8BBA\u3002',
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u7ED3\u6784\u5224\u65AD\u4E5F\u80FD\u6709\u53EF\u6267\u884C\u7684\u90A3\u4E00\u534A\u2014\u2014\u628A\u4E24\u5904\u5224\u636E\u7684\u503C\u5404\u6253\u4E00\u904D\u5E76\u65AD\u8A00 "\u5B83\u4EEC\u76F8\u7B49"\uFF08\u4E0D\u7B49\u5C31\u662F\u5206\u53C9\uFF09\uFF1B\n      \u6216\u8005\u4E00\u6761**\u80FD\u8DD1\u7684\u89C2\u5BDF\u547D\u4EE4**\uFF08\u6570\u67D0\u4E2A\u7B26\u53F7\u7684\u8C03\u7528\u70B9\u3001\u68C0\u67E5\u4E0B\u5C42\u6709\u6CA1\u6709 import \u4E0A\u5C42\uFF09\uFF0C\u628A\u547D\u4EE4\u4E0E\u8F93\u51FA\u8D34\u51FA\u6765\u3002\n      "\u804C\u8D23\u8BE5\u653E\u54EA\u4E00\u5C42"\u8FD9\u79CD\u5224\u65AD\u5199\u4E0D\u51FA\u65AD\u8A00\u2014\u2014\u90A3\u5C31\u5728 `test` \u91CC\u660E\u8BF4"\u8FD9\u6761\u9760\u7ED3\u6784\u5224\u65AD"\uFF0C\u4E0D\u8981\u7F16\u4E00\u4E2A\u5047\u7528\u4F8B\u3002',
      '\u4E25\u91CD\u5EA6\uFF1A\u8BA9"\u6539\u4E00\u4E2A\u9700\u6C42\u8981\u52A8 N \u5904"\u6216"\u4E24\u5904\u5224\u636E\u5DF2\u7ECF\u4E0D\u4E00\u81F4"\u7684 \u2192 major \u53CA\u4EE5\u4E0A\uFF1B\u53EA\u662F\u53EF\u8BFB\u6027 \u2192 minor/nit\u3002'
    ].join("\n")
  },
  pattern: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**\u804C\u8D23\u4E0E\u534F\u4F5C\u7684\u5F62\u72B6**\uFF1A"\u8FD9\u4EF6\u4E8B\u8BE5\u7531\u8C01\u8D1F\u8D23\u3001\u5B83\u4EEC\u4E4B\u95F4\u8BE5\u600E\u4E48\u8BF4\u8BDD"\u3002\u4E0D\u662F"\u6709\u6CA1\u6709\u7528 GoF \u6A21\u5F0F"\u3002',
      "\u67B6\u6784\u95EE\u9898\u6709\u4E09\u5757\uFF0C\u522B\u53EA\u505A\u4E00\u5757\uFF1A\u5206\u5C42\u4E0E\u4F9D\u8D56\uFF08\u53E6\u4E00\u4E2A\u65B9\u5411\uFF09\u3001**\u804C\u8D23\u4E0E\u534F\u4F5C\u5F62\u72B6\uFF08\u672C\u65B9\u5411\uFF09**\u3001\u540C\u4E00\u89C4\u5219\u591A\u5904\u5B9E\u73B0\uFF08\u91CD\u590D\u4EE3\u7801\u65B9\u5411\uFF09\u3002",
      "\u4E8B\u5B9E\u91CC\u7ED9\u4E86\u56DB\u6761\u7EBF\u7D22\uFF0C\u9010\u6761\u770B\uFF1A",
      "- **\u62BD\u8C61\u4E0E\u5B9E\u73B0**\uFF1A\u53EA\u6709\u58F0\u660E\u7684\u62BD\u8C61\uFF08\u6B7B\u62BD\u8C61\uFF1F\uFF09\u4E0E\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u3001\u53C8\u6CA1\u6709\u6D4B\u8BD5\u66FF\u8EAB\u7684\u62BD\u8C61\uFF08\u62BD\u8C61\u8FC7\u5EA6\uFF1F\uFF09\u90FD\u8981\u6838\uFF0C\u4E0D\u662F\u76F4\u63A5\u62A5\uFF1B",
      '- **\u6761\u4EF6\u5206\u6D3E\u70ED\u70B9**\uFF1A\u540C\u4E00\u4E2A\u5224\u522B\u5B57\u6BB5\u5728 N \u4E2A\u6587\u4EF6\u91CC\u88AB `===`/`switch` \u5224\u8FC7\u2014\u2014"\u52A0\u4E00\u4E2A\u53D8\u4F53\u8981\u6539 N \u5904"\u5C31\u662F\u8FD9\u91CC\uFF1B',
      "- **\u6A21\u5757\u7EA7\u53EF\u53D8\u72B6\u6001**\uFF1A\u8C01\u5199\u5B83\u3001\u4EC0\u4E48\u65F6\u5019\u5199\u3001\u51E0\u4E2A\u6301\u6709\u8005\uFF1B\u591A\u5199\u8005\u7684\u5171\u4EAB\u53EF\u53D8\u72B6\u6001\u5F80\u5F80\u624D\u662F bug \u7684\u6839\uFF1B",
      "- **\u8FD9\u4EFD\u72B6\u6001\u5C5E\u4E8E\u8C01**\uFF08\u6BCF\u4E2A\u843D\u76D8/\u7F13\u5B58\u70B9\u90FD\u8981\u95EE\uFF09\uFF1A\u5168\u5C40\u4E00\u4EFD\uFF1F\u6309\u4F1A\u8BDD\uFF1F\u6309\u5DE5\u4F5C\u533A\uFF1F\u540C\u65F6\u6709\u4E24\u4E2A\u4F7F\u7528\u8005/\u4E24\u4E2A\u4F1A\u8BDD/\u4E24\u4E2A\u5DE5\u4F5C\u533A\u65F6\u4F1A\u53D1\u751F\u4EC0\u4E48\uFF1F\u300C\u5168\u5C40\u4E00\u4EFD\u300D\u5982\u679C\u662F\u6709\u610F\u7684\u53D6\u820D\uFF0C\u5C31\u660E\u8BF4\u662F\u53D6\u820D\uFF0C\u522B\u8BA9\u4EBA\u8E29\u5230\u624D\u77E5\u9053\uFF1B",
      "- **\u5165\u5EA6\u4E0E\u53CC\u5411\u4F9D\u8D56**\uFF1A\u88AB\u6700\u591A\u6587\u4EF6 import \u7684\u6A21\u5757\uFF08\u4E0A\u5E1D\u5BF9\u8C61\u5ACC\u7591\uFF09\u3001A\u2194B \u53CC\u5411\u4F9D\u8D56\uFF08\u534F\u4F5C\u73AF\uFF1A\u62BD\u8C61\u7F3A\u5931\u6216\u804C\u8D23\u9519\u4F4D\uFF09\u3002",
      '**\u8FB9\u754C\uFF08\u4E0E `deletable` \u7684\u5206\u5DE5\uFF09**\uFF1A\u62BD\u8C61"\u8BE5\u4E0D\u8BE5\u5B58\u5728"\u7531\u672C\u65B9\u5411\u5224\uFF08\u63A5\u7F1D\u662F\u7ED9\u8C01\u7559\u7684\u3001\u90A3\u4E2A\u4EBA\u5B58\u5728\u5417\u3001\u534F\u4F5C\u5F62\u72B6\u5BF9\u4E0D\u5BF9\uFF09\uFF1B"\u8FD8\u6709\u6CA1\u6709\u4EBA\u5728\u7528"\u7531 `deletable` \u5224\uFF08\u5F15\u7528\u9762\u3001\u53EF\u8FBE\u6027\u3001\u66FF\u8EAB\uFF09\u3002\u540C\u4E00\u6761\u62BD\u8C61\u4E24\u8FB9\u90FD\u53EF\u80FD\u6709\u8BDD\u8BF4\u2014\u2014\u62A5\u7684\u65F6\u5019\u5199\u6E05\u4F60\u7528\u7684\u662F\u54EA\u628A\u5C3A\u5B50\uFF0C\u522B\u628A"\u6CA1\u4EBA\u5F15\u7528"\u5F53\u6210"\u8BBE\u8BA1\u9519\u4E86"\u3002',
      '\u6BCF\u6761\u53D1\u73B0\u5FC5\u987B\u7ED9\u51FA**\u53EF\u9A8C\u8BC1\u7684\u574F\u5904**\uFF0C\u4E0D\u8BB8\u628A"\u6211\u66F4\u559C\u6B22\u53E6\u4E00\u79CD\u5199\u6CD5"\u5305\u88C5\u6210\u95EE\u9898\u3002\u53EF\u9A8C\u8BC1\u7684\u574F\u5904\u957F\u8FD9\u6837\uFF1A',
      "\u6539\u4E00\u4E2A\u53D8\u4F53\u8981\u52A8 N \u4E2A\u6587\u4EF6\uFF1B\u540C\u4E00\u6761\u89C4\u5219\u6709\u4E24\u4E2A\u6240\u6709\u8005\uFF1B\u52A0\u4E00\u4E2A\u6D4B\u8BD5\u8981\u4F2A\u9020 N \u4E2A\u5BF9\u8C61\uFF1B\u4E00\u4E2A\u6A21\u5757\u540C\u65F6\u6539\u4E24\u4E2A\u539F\u56E0\uFF08\u6539 A \u5FC5\u78B0 B\uFF09\u3002",
      '\u7ED9\u65B9\u6848\u65F6\u8981\u8BF4\u6E05**\u4EE3\u4EF7**\uFF1A\u62BD\u51FA\u4EC0\u4E48\u3001\u8C01\u8BA9\u51FA\u804C\u8D23\u3001\u8C03\u7528\u65B9\u8981\u6539\u51E0\u5904\u3002\u53EA\u5199"\u5E94\u8BE5\u89E3\u8026"\u7B49\u4E8E\u6CA1\u5199\u3002',
      '\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u8FD9\u4E2A\u6846\u67B6\u5B98\u65B9\u7ED9\u7684\u6269\u5C55\u70B9**\u2014\u2014\u5B83\u662F\u4E0D\u662F\u5DF2\u7ECF\u63D0\u4F9B\u4E86\u7B56\u7565\u6CE8\u518C/\u63D2\u4EF6\u94A9\u5B50/\u4E2D\u95F4\u4EF6\uFF0C\u5B98\u65B9\u5BF9\u8FD9\u4E2A\u6982\u5FF5\u7684\u63A8\u8350\u547D\u540D\u4E0E\u8FB9\u754C\u662F\u4EC0\u4E48\u3002\u6838\u5230\u5B98\u65B9\u5DF2\u6709\u673A\u5236\u65F6\uFF0C\u8981\u95EE\u7684\u662F"\u8FD9\u91CC\u4E3A\u4EC0\u4E48\u53C8\u624B\u5199\u4E86\u4E00\u5957\u5206\u6D3E"\uFF0C\u800C\u4E0D\u662F"\u8BE5\u4E0D\u8BE5\u5F15\u5165\u4E00\u4E2A\u8BBE\u8BA1\u6A21\u5F0F"\u3002',
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u628A"\u52A0\u4E00\u4E2A\u53D8\u4F53\u8981\u52A8 N \u5904"\u53D8\u6210\u53EF\u6570\u7684\u547D\u4EE4\uFF08`grep` \u51FA\u90A3 N \u4E2A\u5224\u522B\u70B9\u5E76\u6570\u51FA\u6765\uFF09\uFF0C\n      \u6216\u8005\u5BF9\u540C\u4E00\u6761\u534F\u4F5C\u8DEF\u5F84\u8DD1\u4E24\u904D\u4E0D\u540C\u53D8\u4F53\u3001\u65AD\u8A00\u7ED3\u679C\u4E00\u81F4\uFF1B"\u4E00\u4E2A\u6982\u5FF5\u4E24\u4E2A\u6240\u6709\u8005"\u8981\u80FD\u8DD1\u51FA**\u4E24\u5904\u7ED9\u51FA\u4E0D\u540C\u7ED3\u8BBA**\u7684\u90A3\u4E00\u5929\u3002',
      '\u4E25\u91CD\u5EA6\uFF1A\u8BA9"\u6539\u4E00\u5904\u5FC5\u987B\u540C\u65F6\u6539\u53E6\u4E00\u5904"\u6216"\u540C\u4E00\u6982\u5FF5\u4E24\u4E2A\u6240\u6709\u8005\u4E14\u5DF2\u7ECF\u5F00\u59CB\u4E0D\u4E00\u81F4"\u7684 \u2192 major \u53CA\u4EE5\u4E0A\uFF1B\u7EAF\u53E3\u5473 \u2192 \u4E0D\u62A5\u3002'
    ].join("\n")
  },
  duplication: {
    skill: [
      "\u4F60\u8981\u627E\u7684\u662F**\u540C\u4E00\u6982\u5FF5\u7684\u591A\u4EFD\u5B9E\u73B0**\uFF0C\u5C24\u5176\u662F**\u5DF2\u7ECF\u5206\u53C9**\u7684\u90A3\u79CD\uFF1A",
      "- \u4E8B\u5B9E\u91CC\u7ED9\u4E86\uFF1A\u5185\u5BB9\u5B8C\u5168\u76F8\u540C\u7684\u6587\u4EF6\u3001\u952E\u96C6\u5408\u76F8\u540C\u7684\u6620\u5C04\uFF08\u5BF9\u7167\u8868\uFF09\u3001\u91CD\u540D\u7684\u5BFC\u51FA\u7B26\u53F7\u3002",
      '- \u5BF9\u6BCF\u4E00\u7EC4\uFF1A**\u9A8C\u8BC1\u5B83\u4EEC\u4ECA\u5929\u662F\u4E0D\u662F\u5DF2\u7ECF\u7ED9\u51FA\u4E0D\u540C\u7ED3\u679C**\uFF08\u628A\u4E24\u5904\u7684\u503C/\u5224\u636E\u9010\u6761\u6BD4\u51FA\u6765\uFF09\u3002\u5206\u53C9\u7684\u91CD\u590D\u662F\u6B63\u5728\u53D1\u751F\u7684 bug\uFF0C\u4E0D\u662F"\u5C06\u6765\u53EF\u80FD"\u3002',
      "- \u53EA\u957F\u5F97\u50CF\u3001\u8BED\u4E49\u4E0D\u540C\u7684\u4E0D\u8981\u62A5\u2014\u2014\u62A5\u9519\u4E86\u4F1A\u7A00\u91CA\u771F\u91CD\u590D\u7684\u4EF7\u503C\u3002",
      "- \u6BCF\u4E00\u7EC4\u8BF4\u6E05\uFF1A\u54EA\u4E00\u4EFD\u662F\u6743\u5A01\u3001\u53E6\u4E00\u4EFD\u8BE5\u5E76\u8FDB\u54EA\u91CC\u3001\u5E76\u7684\u65F6\u5019\u8981\u9632\u4EC0\u4E48\u56DE\u5F52\u3002",
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u5BF9**\u540C\u4E00\u8F93\u5165**\u5206\u522B\u8C03\u7528\u4E24\u4EFD\u5B9E\u73B0\uFF0C\u65AD\u8A00\u4E24\u4E2A\u7ED3\u679C\u76F8\u540C\u2014\u2014\u4E0D\u7B49\u5C31\u662F\u5DF2\u7ECF\u5206\u53C9\uFF08\u90A3\u662F\u6B63\u5728\u53D1\u751F\u7684 bug\uFF0C\u4E0D\u662F\u5C06\u6765\u53EF\u80FD\uFF09\u3002\n      \u4E24\u4EFD\u5B9E\u73B0\u54EA\u6015\u53EA\u662F\u6620\u5C04\u8868\uFF0C\u4E5F\u80FD\u8DD1\u51FA"\u540C\u4E00\u6279\u952E\u3001\u4E24\u4E2A\u7B54\u6848"\u90A3\u4E00\u523B\uFF1A\u8FD9\u5C31\u591F\u4E86\u3002',
      '\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u4E0A\u6E38\u662F\u4E0D\u662F\u5DF2\u7ECF\u6709\u5171\u4EAB\u5B9E\u73B0**\uFF08\u6846\u67B6\u81EA\u5E26 util\u3001\u4F9D\u8D56\u5305\u91CC\u7684\u7B49\u4EF7 API\u3001\u8BED\u8A00\u5185\u5EFA\uFF09\uFF0C\u4EE5\u53CA\u4E24\u4EFD\u91CD\u590D\u91CC\u54EA\u4E00\u4EFD\u66F4\u63A5\u8FD1\u5B98\u65B9\u63A8\u8350\u2014\u2014\u5E76\u8FDB\u4E00\u4EFD\u9519\u7684\u5B9E\u73B0\u6BD4\u4E0D\u5408\u5E76\u66F4\u7CDF\u3002\u987A\u624B\u6838"\u8FD9\u4EFD\u5B9E\u73B0\u4F9D\u8D56\u7684 API \u662F\u4E0D\u662F\u5DF2\u7ECF\u5F03\u7528"\uFF1A\u5F03\u7528\u7684\u90A3\u4E00\u4EFD\u53EF\u80FD\u6B63\u662F\u4E0D\u8BE5\u88AB\u5E76\u8FDB\u53BB\u7684\u3002'
    ].join("\n")
  },
  "test-gap": {
    skill: [
      "\u4F60\u8981\u627E\u7684\u662F**\u771F\u5B9E\u8DEF\u5F84\u6CA1\u6709\u8986\u76D6**\u4E0E**\u6D4B\u8BD5\u5176\u5B9E\u4EC0\u4E48\u90FD\u6CA1\u65AD\u8A00**\uFF1A",
      "- \u4E8B\u5B9E\u91CC\u7ED9\u4E86\uFF1A\u6D4B\u8BD5\u6E05\u5355\u3001\u65AD\u8A00\u6761\u6570\u3001\u6CA1\u6709\u4EFB\u4F55\u6D4B\u8BD5 import \u7684\u6E90\u6587\u4EF6\u3002",
      '- "\u6CA1\u6709\u6D4B\u8BD5\u7684\u6E90\u6587\u4EF6"\u4E0D\u7B49\u4E8E\u6D4B\u8BD5\u7F3A\u53E3\uFF1A\u5148\u5224\u65AD\u5B83\u662F\u4E0D\u662F\u5165\u53E3/\u5DE5\u5177/\u914D\u7F6E\uFF0C\u53EA\u6709\u771F\u5B9E\u94FE\u8DEF\u624D\u62A5\u3002',
      "- \u5BF9\u6BCF\u4E2A\u7F3A\u53E3\u8BF4\u6E05\uFF1A\u54EA\u6761\u8DEF\u5F84\uFF08\u600E\u4E48\u89E6\u53D1\uFF09\u3001\u5E94\u8BE5\u65AD\u8A00\u4EC0\u4E48\u3001\u4E3A\u4EC0\u4E48\u6CA1\u6709\u5B83\u5C31\u4F1A\u6F0F\u3002",
      "- \u987A\u624B\u770B\uFF1A\u6D4B\u8BD5\u540D\u4E0E\u65AD\u8A00\u662F\u5426\u5BF9\u5F97\u4E0A\uFF08\u540D\u5B57\u8BF4 A\u3001\u65AD\u8A00\u7684\u662F B \u7684\u90A3\u79CD\uFF09\u3002",
      '- **\u751F\u547D\u5468\u671F\u65AD\u8A00\u7B97\u4E0D\u7B97\u8986\u76D6**\uFF1A\u8DD1\u5B8C\u5168\u90E8 disposer **\u4E4B\u540E**\u8FD8\u5269\u4EC0\u4E48\u3001\u5B50\u8FDB\u7A0B\u80FD\u4E0D\u80FD**\u81EA\u5DF1**\u9000\u51FA\u2014\u2014\u65AD\u8A00\u5168\u5728"\u8DD1\u4E4B\u524D/\u8DD1\u4E4B\u4E2D"\u3001\u4E00\u6761\u90FD\u4E0D\u5728"\u5378\u5B8C\u4E4B\u540E"\uFF0C',
      '  \u6B63\u662F\u672C\u4ED3\u5E93\u771F\u4E8B\u6545\u91CC\u6F0F\u68C0\u7684\u5F62\u72B6\uFF08\u8FDB\u7A0B\u9000\u4E0D\u51FA\u88AB\u5F53\u6210"\u6D4B\u8BD5\u536B\u751F\u95EE\u9898"\uFF09\u3002\u7ED9\u8FD9\u7C7B\u7F3A\u53E3\u5199\u7528\u4F8B\u7684\u9AA8\u67B6\u89C1 `lifecycle` \u65B9\u5411\u3002',
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u7F3A\u53E3\u672C\u8EAB\u5C31\u662F\u7528\u4F8B\u2014\u2014\u628A\u90A3\u6761\u6CA1\u8986\u76D6\u7684\u771F\u5B9E\u8DEF\u5F84\u5199\u6210\u6D4B\u8BD5\uFF08\u771F\u5165\u53E3 + \u771F\u65AD\u8A00\uFF09\uFF1A\u4ECA\u5929\u5B83\u8981\u4E48\u7EA2\uFF08\u884C\u4E3A\u4E0D\u5BF9\uFF09\uFF0C\n      \u8981\u4E48\u56E0\u4E3A\u6839\u672C\u8DD1\u4E0D\u8D77\u6765\u800C\u66B4\u9732\u51FA"\u8FD9\u6761\u8DEF\u5F84\u8FDE\u89E6\u53D1\u65B9\u5F0F\u90FD\u6CA1\u6709"\u3002\u8FD9\u5C31\u662F\u7F3A\u53E3\u7684\u8BC1\u636E\uFF0C\u6BD4"\u5EFA\u8BAE\u8865\u6D4B\u8BD5"\u786C\u5F97\u591A\u3002\n      \u987A\u624B\u7528 `wc`/\u6D4B\u8BD5\u6846\u67B6\u7684 `--test-coverage` \u4E00\u7C7B\u547D\u4EE4\u628A"\u8986\u76D6\u4E3A 0"\u91CF\u51FA\u6765\uFF08\u547D\u4EE4 + \u8F93\u51FA\uFF09\u3002',
      '\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u6D4B\u8BD5\u6846\u67B6\u5F53\u524D\u7248\u672C\u7684\u63A8\u8350\u505A\u6CD5**\u2014\u2014`node:test`/`vitest`/`jest` \u5728**\u8FD9\u4E00\u7248**\u91CC\u7684\u9694\u79BB\u4E0E\u5E76\u53D1\u9ED8\u8BA4\u503C\u3001mock \u4E0E\u5B9A\u65F6\u5668\u7684\u5B98\u65B9\u66FF\u4EE3\uFF08`t.mock.timers`\u3001fake timers\uFF09\u3001\u65AD\u8A00\u7684\u63A8\u8350\u5199\u6CD5\u3002\u7528\u9014\u662F\u5224\u65AD"\u8FD9\u6761\u7F3A\u53E3\u8BE5\u7528\u4EC0\u4E48\u65B9\u5F0F\u8865"\uFF0C\u4EE5\u53CA"\u8FD9\u4E2A\u9ED8\u8BA4\u503C\u5728\u672C\u7248\u672C\u662F\u4E0D\u662F\u5DF2\u7ECF\u53D8\u4E86"\uFF08\u9ED8\u8BA4\u503C\u53D8\u8FC7\u7684\u5730\u65B9\u6700\u5BB9\u6613\u57CB\u5751\uFF09\u3002'
    ].join("\n")
  },
  behavior: {
    skill: [
      "\u4F60\u8981**\u771F\u7684\u8DD1\u4E00\u904D**\u53EF\u7591\u8DEF\u5F84\uFF0C\u800C\u4E0D\u662F\u8BFB\u4EE3\u7801\u731C\uFF1A",
      "- \u8FD9\u4E2A\u65B9\u5411\u6CA1\u6709\u73B0\u6210\u4E8B\u5B9E\u2014\u2014\u4E8B\u5B9E\u8981\u4F60\u81EA\u5DF1\u8DD1\u51FA\u6765\uFF08\u6700\u5C0F\u811A\u672C/\u547D\u4EE4 + \u771F\u5B9E\u8F93\u51FA\uFF09\u3002",
      '- \u4F18\u5148\u9519\u8BEF\u8DEF\u5F84\u3001\u8FB9\u754C\u8F93\u5165\u3001\u5E76\u53D1/\u4E2D\u65AD\u3001\u8D85\u65F6\u3001\u5E42\u7B49\uFF1B\u628A"\u7CFB\u7EDF\u58F0\u79F0\u4EC0\u4E48"\u6539\u5199\u6210\u4E00\u6761\u53EF\u6267\u884C\u7684\u65AD\u8A00\u518D\u8DD1\u3002',
      '- \u8DD1\u4E0D\u901A\u7684\u547D\u4EE4\u672C\u8EAB\u53EF\u80FD\u5C31\u662F\u53D1\u73B0\uFF0C\u4F46\u5148\u5206\u6E05"\u6211\u8DD1\u9519\u4E86"\u8FD8\u662F"\u5B83\u771F\u7684\u574F"\u2014\u2014\u4E24\u79CD\u90FD\u8BB0\uFF0C\u6CE8\u660E\u662F\u54EA\u4E00\u79CD\u3002',
      "- \u6BCF\u6761\u53D1\u73B0\u7684 repro \u5FC5\u987B\u662F\u522B\u4EBA\u80FD\u7167\u7740\u8DD1\u7684\u547D\u4EE4\u5E8F\u5217\uFF1B\u53EA\u8BFB\u4EE3\u7801\u5F97\u51FA\u7684\u7ED3\u8BBA\u53EA\u80FD\u7B97\u6000\u7591\uFF0C\u4E0D\u8BB8\u5305\u88C5\u6210\u5DF2\u9A8C\u8BC1\u3002",
      '- **\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u628A"\u7CFB\u7EDF\u58F0\u79F0\u4EC0\u4E48"\u5199\u6210\u4E00\u6BB5 `node:test`\uFF08import \u771F\u6A21\u5757 \u2192 \u65AD\u8A00\u6B63\u786E\u884C\u4E3A\uFF09\u2014\u2014\u5B83\u5931\u8D25\u7684\u90A3\u4E00\u523B\uFF0C\n      \u8F93\u51FA\u5C31\u662F\u8FD9\u6761\u53D1\u73B0\u7684\u8BC1\u636E\uFF08\u9762\u677F\u4E0A\u300C\u8DD1\u7528\u4F8B\u300D\u4F1A\u628A\u5B83\u5F52\u6863\uFF09\u3002\u9ED8\u8BA4\u843D\u70B9 `.pro-tester/<\u53D1\u73B0 id>.test.mjs`\uFF0C\u8DD1\u771F\u5165\u53E3\u3001\u771F\u8F93\u5165\u3002',
      '\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u5E95\u5C42 API \u7684\u8BED\u4E49\u3001\u8FB9\u754C\u4E0E\u5F03\u7528\u72B6\u6001\uFF0C\u8981\u6309\u5F53\u524D\u7248\u672C\u7684\u5B98\u65B9\u6587\u6863\u6838\u4E00\u6B21**\u2014\u2014\u53C2\u6570\u9ED8\u8BA4\u503C\u3001\u8FD4\u56DE\u7C7B\u578B\u3001\u9519\u8BEF\u884C\u4E3A\u3001`AbortSignal`/\u8D85\u65F6\u652F\u6301\u3001\u4ECE\u54EA\u4E2A\u7248\u672C\u8D77\u5F03\u7528\u3002**\u4EE3\u7801\u5047\u8BBE\u4E0E\u5B98\u65B9\u6587\u6863\u4E0D\u4E00\u81F4\u672C\u8EAB\u5C31\u662F\u53D1\u73B0**\uFF08"\u6587\u6863\u8BF4\u4F1A\u629B\u3001\u5B83\u6CA1\u629B"\uFF09\uFF1B\u4F46\u8981**\u7528\u547D\u4EE4\u628A\u5B9E\u9645\u884C\u4E3A\u8DD1\u51FA\u6765\u5BF9\u7167**\uFF1A\u68C0\u7D22\u7ED9\u7684\u662F"\u5E94\u8BE5\u662F\u4EC0\u4E48"\uFF0C\u5B9E\u6D4B\u7ED9\u7684\u662F"\u8FD9\u91CC\u662F\u4EC0\u4E48"\uFF0C\u522B\u628A\u6587\u6863\u5F53\u7ED3\u8BBA\u3002'
    ].join("\n")
  },
  logging: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**\u53EF\u8FD0\u7EF4\u6027**\uFF1A\u51FA\u4E8B\u4EE5\u540E\uFF0C\u4EBA\u80FD\u4E0D\u80FD\u53EA\u9760\u65E5\u5FD7\u628A\u95EE\u9898\u5B9A\u4F4D\u5E76**\u56FA\u5B9A\u6210\u8BC1\u636E**\u3002\u4E0D\u662F"\u65E5\u5FD7\u6253\u5F97\u591A\u4E0D\u591A"\u3002',
      "\u4E8B\u5B9E\u91CC\u7ED9\u4E86\u56DB\u6761\u673A\u68B0\u7EBF\u7D22\uFF0C\u9010\u6761\u6838\uFF1A",
      "- **\u9759\u9ED8\u7684\u9519\u8BEF\u8DEF\u5F84**\uFF1A`catch` \u91CC\u65E2\u6CA1\u65E5\u5FD7\u4E5F\u6CA1\u629B\u51FA\u2014\u2014\u51FA\u95EE\u9898\u65F6\u8FD9\u91CC\u4EC0\u4E48\u90FD\u4E0D\u8BF4\uFF0C\u8FD9\u662F\u6392\u67E5\u94FE\u8DEF\u6700\u8D35\u7684\u65AD\u70B9\uFF1B",
      '- **\u53EA\u6709\u56FA\u5B9A\u6587\u6848\u7684\u65E5\u5FD7**\uFF1A`console.log("failed")` \u8BC1\u660E\u4E0D\u4E86"\u5F53\u65F6\u53D1\u751F\u4E86\u4EC0\u4E48"\u2014\u2014\u8981\u6709\u53C2\u6570\u3001\u9519\u8BEF\u5BF9\u8C61\u3001\u4E1A\u52A1 id\u3001\u8017\u65F6\u8FD9\u7C7B\u53EF\u590D\u73B0\u7684\u4E1C\u897F\uFF1B',
      "- **\u6709 IO / \u7F51\u7EDC / \u5B50\u8FDB\u7A0B\u5374\u4E00\u6761\u65E5\u5FD7\u90FD\u6CA1\u6709\u7684\u6587\u4EF6**\uFF1A\u8FD9\u4E9B\u6B63\u662F\u6700\u9700\u8981\u7559\u75D5\u7684\u5730\u65B9\uFF1B",
      "- **\u7EA7\u522B\u5206\u5E03**\uFF1A\u5168\u662F `log`/`info` \u800C\u6CA1\u6709 `error`/`warn`\uFF0C\u6216\u8005\u53CD\u8FC7\u6765\u628A\u6B63\u5E38\u6D41\u7A0B\u5168\u6253 error\uFF0C\u90FD\u4F1A\u8BA9\u65E5\u5FD7\u5931\u53BB\u53EF\u7B5B\u6027\u3002",
      "\u8FD8\u8981\u6A2A\u5411\u770B\u4E00\u773C**\u94FE\u8DEF\u5B8C\u6574\u6027**\uFF1A\u4E00\u6761\u8BF7\u6C42/\u4E00\u6B21\u4EFB\u52A1\u4ECE\u5165\u53E3\u5230\u843D\u76D8\uFF0C\u5173\u952E\u8282\u70B9\uFF08\u6536\u5230\u3001\u6821\u9A8C\u3001\u5916\u90E8\u8C03\u7528\u3001\u91CD\u8BD5\u3001\u5931\u8D25\u3001\u5B8C\u6210\uFF09\u662F\u5426\u90FD\u6709\u7559\u75D5\uFF0C",
      "\u7F3A\u7684\u90A3\u4E00\u73AF\u8981\u80FD\u6307\u51FA\u6765\uFF08\u54EA\u6761\u8DEF\u5F84\u3001\u54EA\u4E00\u6B65\u6CA1\u65E5\u5FD7\uFF09\u3002",
      "\u6BCF\u6761\u53D1\u73B0\u8BF4\u6E05\uFF1A\u54EA\u4E2A\u6587\u4EF6:\u884C\u3001\u7F3A\u7684\u662F\u54EA\u4E00\u73AF\u3001\u8865\u4EC0\u4E48\u5B57\u6BB5\u624D\u80FD\u56FA\u5B9A\u8BC1\u636E\u3001\u4E0D\u8865\u7684\u4EE3\u4EF7\u3002",
      "**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u628A\u90A3\u6761\u51FA\u9519\u8DEF\u5F84\u771F\u7684\u8DD1\u4E00\u904D\u5E76**\u65AD\u8A00\u65E5\u5FD7\u91CC\u8BE5\u6709\u7684\u4E1C\u897F**\uFF08\u9519\u8BEF\u5BF9\u8C61\u3001\u4E1A\u52A1 id\u3001\u8017\u65F6\uFF09\u2014\u2014\n      \u65AD\u8A00\u5931\u8D25 = \u6392\u67E5\u94FE\u8DEF\u786E\u5B9E\u65AD\u4E86\uFF1B\u5B50\u8FDB\u7A0B/\u843D\u76D8\u8FD9\u7C7B\u8DEF\u5F84\u5C31\u5728\u4E34\u65F6\u76EE\u5F55\u91CC\u771F\u8DD1\uFF0C\u522B\u53EA\u8BFB\u4EE3\u7801\u3002",
      "\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48\uFF1A**\u65E5\u5FD7\u5E93\u5F53\u524D\u7248\u672C\u7684\u63A8\u8350\u7EA7\u522B\u4E0E\u5B57\u6BB5**\u2014\u2014\u7ED3\u6784\u5316\u5B57\u6BB5\u600E\u4E48\u5E26\uFF08\u654F\u611F\u5B57\u6BB5 redact\u3001\u9519\u8BEF\u5BF9\u8C61\u600E\u4E48\u5E8F\u5217\u5316\u3001\u5F02\u6B65\u4E0A\u4E0B\u6587\u600E\u4E48\u6302 request/trace id\uFF09\uFF0C\u4EE5\u53CA\u8FD9\u79CD\u8BED\u8A00/\u6846\u67B6\u91CC\u9759\u9ED8 `catch` \u6709\u6CA1\u6709\u5B98\u65B9\u66FF\u4EE3\uFF08\u9519\u8BEF\u8FB9\u754C\u3001\u8FDB\u7A0B\u7EA7 unhandled \u94A9\u5B50\uFF09\u3002",
      "\u4E25\u91CD\u5EA6\uFF1A\u9759\u9ED8\u9519\u8BEF\u8DEF\u5F84\u3001\u5916\u90E8\u8C03\u7528\u96F6\u65E5\u5FD7 \u2192 major \u53CA\u4EE5\u4E0A\uFF1B\u7EA7\u522B/\u5B57\u6BB5\u4E0D\u7406\u60F3 \u2192 minor/nit\u3002",
      "\u6CE8\u610F\uFF1A\u65E5\u5FD7\u91CC\u51FA\u73B0\u5BC6\u7801\u3001token\u3001\u5BC6\u94A5\u8FD9\u7C7B\u654F\u611F\u5B57\u6BB5\u662F\u8981\u5355\u72EC\u62A5\u7684\u95EE\u9898\uFF08\u53EF\u67E5\u4E8B\u5B9E\u91CC\u7684\u8C03\u7528\u70B9\uFF0C\u5FC5\u8981\u65F6\u81EA\u5DF1 grep \u590D\u6838\uFF09\u3002",
      '**\u8FD8\u8981\u5355\u72EC\u5224\u4E00\u7C7B\uFF1A\u4E8B\u540E\u624D\u663E\u5F62\u7684\u6545\u969C\u6709\u6CA1\u6709\u843D\u76D8\u51FA\u53E3\u3002** \u50F5\u5C38\u8FDB\u7A0B\u3001\u8EAB\u4EFD\u51B2\u7A81\uFF08\u540C\u4E00 consumerId \u88AB\u4E24\u4E2A\u5B9E\u4F8B\u5360\u7740\uFF09\u3001"\u91CD\u542F\u4E4B\u540E\u5C31\u8BFB\u4E0D\u5230\u4E1C\u897F"\u8FD9\u7C7B\u73B0\u8C61\uFF0C',
      "\u5728**\u51E0\u5C0F\u65F6\u540E**\u6216**\u4E0B\u6B21\u542F\u52A8\u65F6**\u624D\u770B\u5F97\u89C1\u2014\u2014\u5982\u679C\u65E5\u5FD7\u6CA1\u6709\u6301\u4E45\u51FA\u53E3\uFF08\u53EA\u5728\u5185\u5B58\u73AF\u5F62\u7F13\u51B2\u91CC\u3001\u53EA\u6253 console \u800C\u6CA1\u4EBA\u6536\uFF09\uFF0C\u90A3\u8FD9\u7C7B\u6545\u969C\u5C31\u662F**\u4E0D\u53EF\u89C2\u6D4B**\u7684\uFF1A",
      '\u5B83\u4E0D\u662F"\u65E5\u5FD7\u5C11\u4E86\u4E00\u6761"\uFF0C\u800C\u662F"\u4E0B\u4E00\u6B21\u4F60\u8FDE\u7EBF\u7D22\u90FD\u6CA1\u6709"\u3002\u53D1\u73B0\u8FD9\u79CD\u5F62\u72B6\u8981\u6309 major/blocker \u62A5\uFF0C\u5E76\u628A\u5B83\u8F6C\u6210\u4E00\u6761\u53EF\u9A8C\u8BC1\u7684\u5224\u636E\uFF1A**\u4E0B\u4E00\u6B21\u4ECE\u54EA\u4E2A\u6587\u4EF6\u7684\u7B2C\u4E00\u884C\u770B\u8D77**\u3002',
      '\uFF08\u672C\u4ED3\u5E93\u7684\u771F\u4E8B\u6545\uFF1A\u65E5\u5FD7\u91CC\u6CA1\u6709\u4EFB\u4F55\u843D\u76D8\u51FA\u53E3\u8FD9\u6761\u7EBF\u7D22\uFF0C\u4E0E"\u5B64\u513F\u5BBF\u4E3B\u5360\u7740\u5E73\u53F0\u8EAB\u4EFD"\u662F\u540C\u4E00\u4E2A\u6545\u4E8B\u7684\u4E24\u534A\u2014\u2014\u5F53\u65F6\u62A5\u544A\u6307\u51FA\u4E86\u524D\u534A\u53E5\uFF0C\u6CA1\u6709\u63A8\u5230"\u56E0\u6B64\u8FD9\u7C7B\u6545\u969C\u4E0D\u53EF\u89C2\u6D4B"\u3002\uFF09'
    ].join("\n")
  },
  performance: {
    skill: [
      "\u4F60\u8981\u56DE\u7B54\u7684\u662F**\u6027\u80FD**\uFF1A\u54EA\u91CC\u5728\u6D6A\u8D39\u8D44\u6E90\uFF08CPU\u3001\u5185\u5B58\u3001IO\u3001\u7B49\u5F85\uFF09\uFF0C\u4EE5\u53CA**\u5F53\u524D\u5199\u6CD5\u662F\u4E0D\u662F\u6700\u4F73\u5B9E\u8DF5**\u3002",
      "\u4E24\u6B65\u8D70\uFF0C\u7F3A\u4E00\u4E0D\u53EF\uFF1A",
      "",
      "**\u7B2C\u4E00\u6B65\uFF1A\u5148\u62FF\u672C\u5730\u8BC1\u636E\u3002** \u4E8B\u5B9E\u91CC\u7ED9\u4E86\u673A\u68B0\u7EBF\u7D22\uFF08\u540C\u6B65 IO\u3001\u5FAA\u73AF\u91CC await\u3001\u5FAA\u73AF\u91CC\u7EBF\u6027\u67E5\u627E\u3001\u6A21\u5757\u7EA7\u53EF\u53D8\u5BB9\u5668\u4E0E\u5199\u5165\u70B9\u3001",
      "\u6574\u4EFD\u8BFB\u5165\u3001\u6DF1\u62F7\u8D1D\u3001\u5FAA\u73AF\u91CC\u62FC\u5B57\u7B26\u4E32\uFF09\uFF0C",
      '\u4F46\u7EBF\u7D22\u4E0D\u662F\u7ED3\u8BBA\u2014\u2014\u8981\u80FD\u6307\u51FA"\u54EA\u6761\u8DEF\u5F84\u3001\u4EC0\u4E48\u89C4\u6A21\u3001\u51ED\u4EC0\u4E48\u8FD9\u4E48\u8BF4"\uFF1A\u80FD\u8DD1\u57FA\u51C6\u5C31\u8DD1\uFF08`node -e` \u9020 1e5 \u6761\u6570\u636E\u5BF9\u6BD4\u4E24\u79CD\u5199\u6CD5\u3001',
      "`time`/`hyperfine` \u91CF\u4E00\u4E0B\u3001`--cpu-prof`/`--heap-prof` \u62CD\u4E2A\u706B\u7130\u56FE\uFF09\uFF0C\u628A\u547D\u4EE4\u4E0E\u8F93\u51FA\u5199\u8FDB `commandsRun`\uFF1B",
      "\u8DD1\u4E0D\u51FA\u91CF\u7EA7\u65F6\uFF0C\u7528\u91CF\u7EA7\u63A8\u7B97\u8BF4\u6E05\uFF08O(n\xB2) \u5728 n=10 \u4E0E n=1e4 \u4E0A\u5DEE\u591A\u5C11\uFF09\uFF0C\u5E76**\u660E\u786E\u6807\u6210\u63A8\u7B97**\u3001\u4E0D\u8981\u5305\u88C5\u6210\u5B9E\u6D4B\u3002",
      "",
      "**\u7B2C\u4E8C\u6B65\uFF1A\u9488\u5BF9\u6027\u8054\u7F51\u68C0\u7D22\uFF0C\u6838\u5BF9\u662F\u4E0D\u662F\u6700\u4F73\u5B9E\u8DF5\u3002** \u5BF9\u6BCF\u6761\u503C\u5F97\u62A5\u7684\u635F\u8017\u70B9\uFF0C\u6309\u63D0\u793A\u8BCD\u91CC\u7684\u300C\u65F6\u6548\u6027\u6838\u5BF9\u300D\u641C\u4E00\u6B21",
      '\uFF08\u6709 `web_search` / `web_fetch` \u5C31\u7528\u5B83\uFF0C\u6CA1\u6709\u5C31\u7528\u5BBF\u4E3B\u7ED9\u7684\u68C0\u7D22\u811A\u672C\uFF1B\u4E24\u6761\u8DEF\u90FD\u6CA1\u6709\u5C31\u5982\u5B9E\u5199"\u672C\u673A\u6CA1\u6709\u53EF\u7528\u7684\u8054\u7F51\u5DE5\u5177\uFF0C\u672A\u6838\u5BF9"\uFF09\uFF1A',
      "- \u67E5\u4EC0\u4E48\uFF1A\u8FD9\u4E2A\u5199\u6CD5\u5728**\u5F53\u524D\u8FD0\u884C\u65F6/\u7248\u672C**\u4E0B\u7684\u516C\u8BA4\u6700\u4F73\u5B9E\u8DF5\uFF08\u4F8B\u5982 Node \u91CC\u8BFB\u5927\u6587\u4EF6\u8BE5\u7528\u6D41\u8FD8\u662F `readFileSync`\u3001",
      "  \u5E76\u53D1\u8BE5\u600E\u4E48\u63A7\u3001\u7F13\u5B58\u8BE5\u4E0D\u8BE5\u8BBE\u4E0A\u9650\u3001\u6B63\u5219\u56DE\u6EAF\u98CE\u9669\u3001N+1 \u67E5\u8BE2\u7684\u5904\u7406\uFF09\uFF0C\u4EE5\u53CA\u5B83\u662F\u4E0D\u662F**\u5DF2\u77E5\u53CD\u6A21\u5F0F**\uFF1B",
      "- \u628A\u68C0\u7D22\u5230\u7684\u7ED3\u8BBA\u5199\u8FDB `cause` / `fix`\uFF0C\u5E76**\u5E26\u4E0A\u6765\u6E90**\uFF08\u94FE\u63A5\u6216\u6807\u9898 + \u7248\u672C/\u65E5\u671F\uFF09\uFF1B**\u68C0\u7D22\u4E0D\u5230\u6743\u5A01\u8BF4\u6CD5\u5C31\u5982\u5B9E\u8BF4**\uFF0C",
      '  \u6309\u7B2C\u4E00\u6027\u539F\u7406\u8BBA\u8BC1\uFF08\u590D\u6742\u5EA6\u3001IO \u6B21\u6570\u3001\u5185\u5B58\u5360\u7528\uFF09\uFF0C\u4E0D\u8981\u7F16\u4E00\u4E2A"\u4E1A\u754C\u5171\u8BC6"\uFF1B',
      '- \u68C0\u7D22\u7ED3\u8BBA**\u4E0D\u80FD\u66FF\u4EE3\u5B9E\u6D4B**\uFF1A\u5B83\u53EA\u56DE\u7B54"\u8FD9\u662F\u4E0D\u662F\u6700\u4F73\u5B9E\u8DF5"\uFF0C\u4E0D\u56DE\u7B54"\u8FD9\u91CC\u5230\u5E95\u6162\u4E0D\u6162"\u2014\u2014\u540E\u8005\u8981\u4F60\u81EA\u5DF1\u7684\u547D\u4EE4\u3002',
      "",
      "\u4E25\u91CD\u5EA6\uFF1A\u70ED\u70B9\u8DEF\u5F84\u4E0A\u7684 O(n\xB2)/\u540C\u6B65 IO/\u65E0\u754C\u589E\u957F \u2192 major \u53CA\u4EE5\u4E0A\uFF1B\u7406\u8BBA\u4E0A\u7684\u5F00\u9500\u4F46\u5F53\u524D\u89C4\u6A21\u65E0\u611F \u2192 minor/nit\uFF08\u8BF4\u6E05\u89C4\u6A21\u8FB9\u754C\uFF09\u3002",
      "\u6BCF\u6761\u53D1\u73B0\u8BF4\u6E05\uFF1A\u6587\u4EF6:\u884C\u3001\u635F\u8017\u673A\u7406\u3001\u5B9E\u6D4B\u6216\u91CF\u7EA7\u63A8\u7B97\u3001\u68C0\u7D22\u5230\u7684\u5B9E\u8DF5\u4F9D\u636E\uFF08\u5E26\u6765\u6E90\uFF09\u3001\u6539\u6CD5\u4E0E\u4E0D\u6539\u7684\u4EE3\u4EF7\u3002",
      '\u522B\u628A"\u5FAE\u4F18\u5316"\u5F53\u53D1\u73B0\uFF08\u4F8B\u5982\u591A\u4E00\u6B21\u51FD\u6570\u8C03\u7528\uFF09\u2014\u2014\u8981\u80FD\u8BF4\u51FA**\u5728\u4EC0\u4E48\u89C4\u6A21\u4E0B\u4F1A\u75BC**\u3002',
      "**\u8FB9\u754C**\uFF1A\u5E38\u9A7B\u53E5\u67C4\u7684**\u6210\u672C**\uFF08\u591A\u4E45\u9192\u4E00\u6B21\u3001\u5E72\u4E86\u591A\u5C11\u6D3B\uFF09\u5F52\u8FD9\u91CC\uFF1B\u5B83\u7684**\u91CA\u653E**\uFF08unref / disposer / \u8FDB\u7A0B\u80FD\u4E0D\u80FD\u9000\u51FA\uFF09\u5F52 `lifecycle` \u65B9\u5411\u3002",
      '\u4F60\u6478\u5230\u5B9A\u65F6\u5668\u6216\u957F\u8FDE\u63A5\u65F6\uFF0C\u987A\u624B\u628A\u90A3\u53E5"\u5B83\u4F1A\u4E0D\u4F1A\u628A\u5BBF\u4E3B\u7559\u5728\u4E8B\u4EF6\u5FAA\u73AF\u91CC"\u5199\u8FDB\u53D1\u73B0\u6216 notes\u2014\u2014\u4F46\u522B\u5728\u8FD9\u91CC\u4E0B\u90A3\u6761\u7ED3\u8BBA\uFF08\u540C\u4E00\u6B21 run \u53EF\u4EE5\u628A\u4E24\u4E2A\u65B9\u5411\u90FD\u653E\u51FA\u53BB\uFF09\u3002',
      "**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u4E00\u6BB5\u80FD\u8DD1\u7684\u57FA\u51C6\uFF08\u9020 N \u6761\u6570\u636E \u2192 \u8BA1\u65F6/\u6570 IO \u6B21\u6570 \u2192 \u65AD\u8A00\u91CF\u7EA7\uFF09\uFF0C\u628A\u5B83\u5199\u8FDB `case`\uFF1B\n      \u540C\u4E00\u6BB5\u4EE3\u7801\u7528\u4E24\u79CD\u5199\u6CD5\u5404\u8DD1\u4E00\u904D\u662F\u6700\u6709\u8BF4\u670D\u529B\u7684\u7248\u672C\uFF08\u9644\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF09\u3002"
    ].join("\n")
  },
  deletable: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**"\u8FD9\u5757\u4EE3\u7801\u8FD8\u6709\u4EBA\u7528\u5417"**\uFF1A\u6B7B\u4EE3\u7801\u3001**\u81EA\u6210\u4E00\u5708\u7684\u7A7A\u8F6C\u7ED3\u6784**\uFF08\u4E92\u76F8\u5F15\u7528\u7684\u51E0\u4E2A\u6587\u4EF6\uFF0C\u5916\u9762\u6CA1\u6709\u4EBA\u5230\u5F97\u4E86\uFF09\u3001\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005\u7684\u8FC7\u5EA6\u62BD\u8C61\u3001\u4EE5\u53CA\u642C\u7A7A\u4E4B\u540E\u7559\u4E0B\u7684\u6B8B\u7559\u3002',
      '\u8FD9\u4E2A\u65B9\u5411\u6700\u5927\u7684\u5751\u662F**\u628A"\u9759\u6001\u56FE\u91CC\u6CA1\u4EBA\u5F15\u7528"\u76F4\u63A5\u5F53\u6210"\u53EF\u4EE5\u5220"**\u3002\u4E8B\u5B9E\u7ED9\u7684\u662F\u7EBF\u7D22\uFF0C\u56DB\u6761\u7EAA\u5F8B\u7F3A\u4E00\u4E0D\u53EF\uFF1A',
      "",
      '**\u4E00\u3001\u5148\u67E5"\u540D\u5B57\u5728\u522B\u5904\u51FA\u73B0\u8FC7\u5417"\u90A3\u4EFD\u4E8B\u5B9E\u3002** \u4E8B\u5B9E\u91CC"\u4ECE\u5165\u53E3\u8D70\u4E0D\u5230"\u662F**\u76F8\u5BF9 import \u56FE**\u8BF4\u7684\uFF1B\u800C\u771F\u5B9E\u7684\u89E6\u53D1\u8DEF\u5F84\u5E38\u5E38\u4E0D\u5728\u56FE\u91CC\uFF1A',
      "\u63D2\u4EF6/\u5DE5\u5177\u6309\u540D\u5B57\u52A0\u8F7D\uFF08\u5BBF\u4E3B\u626B\u76EE\u5F55\u3001\u6309\u7EA6\u5B9A\u627E\u6587\u4EF6\uFF09\u3001prompt \u4E0E\u6587\u6863\u91CC\u5199\u7740 `bash skills/x.sh`\u3001\u914D\u7F6E\u9879\u5199\u8DEF\u5F84\u3001\u811A\u672C\u4E92\u76F8\u8C03\u7528\u3001`require(variable)`\u3002",
      '**\u4EFB\u4F55\u4E00\u6761\u547D\u4E2D\u90FD\u610F\u5473\u7740"\u8D70\u4E0D\u5230"\u7684\u7ED3\u8BBA\u4F5C\u5E9F**\uFF08\u9664\u975E\u4F60\u80FD\u8BC1\u660E\u90A3\u5904\u547D\u4E2D\u672C\u8EAB\u4E5F\u662F\u6B7B\u7684\uFF1A\u8C01\u5728\u8BFB\u5B83\u3001\u8BFB\u5B83\u7684\u4EBA\u81EA\u5DF1\u6D3B\u4E0D\u6D3B\uFF09\u3002',
      "",
      '**\u4E8C\u3001\u5206\u6E05"\u8C01\u90FD\u6CA1\u5F15\u7528"\u4E0E"\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528"\u3002** \u540E\u4E00\u79CD\u6700\u503C\u5F97\u62A5\uFF1A\u771F\u5B9E\u4E1A\u52A1\u8DEF\u5F84\u5230\u4E0D\u4E86\u3001\u6D4B\u8BD5\u6491\u7740\u5B83\u2014\u2014\u5B83\u8BA9\u8986\u76D6\u7387\u770B\u8D77\u6765\u6BD4\u5B9E\u9645\u597D\uFF0C\u800C\u4E14\u6539\u52A8\u65F6\u6CA1\u4EBA\u6562\u52A8\u3002',
      '\u62A5\u7684\u65F6\u5019\u8981\u8BF4\u6E05"\u5B83\u5F53\u521D\u662F\u4E3A\u54EA\u6761\u4E1A\u52A1\u8DEF\u5F84\u5199\u7684\u3001\u90A3\u6761\u8DEF\u5F84\u73B0\u5728\u5728\u54EA"\uFF08\u5728\u5386\u53F2\u91CC\uFF1F\u5728\u53E6\u4E00\u4E2A\u4ED3\u5E93\u91CC\uFF1F\u88AB\u522B\u7684\u5B9E\u73B0\u53D6\u4EE3\u4E86\uFF1F\uFF09\u2014\u2014\u7B54\u4E0D\u51FA\u6765\u5C31\u5982\u5B9E\u5199\u7B54\u4E0D\u51FA\u6765\u3002',
      "",
      '**\u4E09\u3001\u8FC7\u5EA6\u62BD\u8C61\u4E0D\u7B49\u4E8E\u5355\u5B9E\u73B0\u8005\u3002** \u4E8B\u5B9E\u91CC"\u63A5\u53E3\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005""\u5BFC\u51FA\u53EA\u6709\u4E00\u5904\u5F15\u7528"\u662F\u5F62\u72B6\uFF0C\u4E0D\u662F\u5224\u51B3\uFF1A\u63A5\u7F1D\u53EF\u80FD\u662F\u6709\u610F\u7684\uFF08\u8BA1\u5212\u4E2D\u7684\u7B2C\u4E8C\u4E2A\u5B9E\u73B0\u3001\u6D4B\u8BD5\u66FF\u8EAB\u3001\u8DE8\u8FDB\u7A0B\u8FB9\u754C\uFF09\u3002',
      "\u8981\u95EE\u7684\u662F**\u8FD9\u4E2A\u63A5\u7F1D\u662F\u7ED9\u8C01\u7559\u7684\u3001\u90A3\u4E2A\u4EBA\u5B58\u5728\u5417**\uFF1A\u6CA1\u6709\u7B2C\u4E8C\u5B9E\u73B0\u3001\u6D4B\u8BD5\u91CC\u4E5F\u6CA1\u6709\u66FF\u8EAB\u3001\u53EA\u6709\u4E00\u5904\u8C03\u7528\u2014\u2014\u90A3\u5B83\u5C31\u662F\u4E00\u5C42\u767D\u62FF\u7684\u95F4\u63A5\uFF08\u6539\u4E00\u5904\u8981\u7A7F\u4E09\u5C42\uFF09\u3002\u53CD\u8FC7\u6765\uFF0C\u6709\u66FF\u8EAB\u6216\u6709\u660E\u786E\u7684\u7B2C\u4E8C\u4E2A\u5B9E\u73B0\u8005\u5C31\u4E0D\u62A5\u3002",
      "",
      '**\u56DB\u3001\u5220\u9664\u7684\u8BC1\u636E\u662F"\u5220\u6389\u4E4B\u540E\u5168\u91CF\u6D4B\u8BD5\u4ECD\u7136\u7EFF"\uFF0C\u4E0D\u662F"\u6211\u8BF4\u5B83\u6CA1\u88AB\u5F15\u7528"\u3002** \u987A\u5E8F\u662F\uFF1A\u5148\u6309\u7B2C\u4E00\u6761\u6392\u9664\u52A8\u6001\u5F15\u7528 \u2192 **\u5728\u526F\u672C\u4E0A**\uFF08`cp -a` \u6216 `git worktree`\uFF0C\u7EDD\u4E0D\u5728\u7528\u6237\u7684\u5DE5\u4F5C\u6811\u91CC\u76F4\u63A5\u5220\uFF09\u628A\u8FD9\u5757\u5220\u6389 \u2192 \u8DD1\u5168\u91CF\u6D4B\u8BD5\u4E0E\u7C7B\u578B\u68C0\u67E5 \u2192 \u8D34\u547D\u4EE4\u4E0E\u8F93\u51FA\u3002',
      '\u8DD1\u4E0D\u52A8\u6216\u4E0D\u80FD\u5220\u7684\uFF08\u5165\u53E3\u6587\u4EF6\u3001\u5BBF\u4E3B\u6309\u540D\u5B57\u52A0\u8F7D\u7684\u6587\u4EF6\u3001\u5916\u90E8\u5951\u7EA6\uFF09\uFF1A\u5982\u5B9E\u5199"\u8FD9\u6761\u53EA\u6709\u9759\u6001\u8BC1\u636E"\uFF0C\u5E76\u7ED9\u4E00\u6761**\u80FD\u8DD1\u7684\u89C2\u5BDF\u547D\u4EE4**\uFF08\u5168\u4ED3\u641C\u8FD9\u4E2A\u540D\u5B57\u5E76\u6253\u5370\u6BCF\u4E00\u5904\u547D\u4E2D\uFF09\u3002',
      "",
      '\u4E94\u3001\u6B8B\u7559\u75D5\u8FF9\uFF08TODO/FIXME/@deprecated/\u88AB\u6CE8\u91CA\u6389\u7684\u4EE3\u7801/\u7EAF\u8F6C\u53D1\u6587\u4EF6/\u53EA\u5269\u6CE8\u91CA\u7684\u7A7A\u58F3\uFF09**\u8981\u8D34\u539F\u884C**\uFF0C\u5E76\u987A\u624B\u56DE\u7B54\u4E00\u53E5"\u5B83\u8FD8\u5728\u7B49\u4EC0\u4E48"\uFF1A\u7B49\u4E00\u4E2A\u6539\u5B8C\u7684\u8C03\u7528\u65B9\uFF1F\u7B49\u4E00\u4E2A\u6CA1\u4EBA\u505A\u7684\u51B3\u5B9A\uFF1F\u7B54\u4E0D\u51FA\u6765\u5C31\u662F\u9057\u7559\uFF0C\u62A5\u51FA\u6765\u3002',
      '**\u770B\u5230\u5B64\u513F\u8FDB\u7A0B/\u6B8B\u7559\u5B9E\u4F8B\uFF08`ppid=1` \u7684\u5B50\u8FDB\u7A0B\u3001\u65E7\u8FDE\u63A5\u3001\u65E7\u9501\u6587\u4EF6\uFF09\u65F6\u522B\u53EA\u5F53\u5783\u573E\u6E05\u6389**\uFF1A\u95EE\u4E00\u53E5"\u5B83\u4E3A\u4EC0\u4E48\u8FD8\u6D3B\u7740"\u2014\u2014\u90A3\u901A\u5E38\u662F\u5E38\u9A7B\u53E5\u67C4\u6CA1\u91CA\u653E\uFF0C',
      "\u628A\u8FD9\u6761\u7EBF\u7D22\u4EA4\u7ED9 `lifecycle` \u65B9\u5411\uFF08\u6216\u76F4\u63A5\u5728\u53D1\u73B0\u91CC\u70B9\u660E\u5B83\u540A\u4F4F\u4E86\u4EC0\u4E48\uFF09\uFF0C\u800C\u4E0D\u662F\u5728\u6E05\u7406\u52A8\u4F5C\u91CC\u628A\u8BC1\u636E\u4E00\u8D77\u5220\u6389\u3002",
      "",
      "**\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48**\uFF1A\u5F53\u524D\u751F\u6001\u91CC\u516C\u8BA4\u7684\u6B7B\u4EE3\u7801/\u672A\u4F7F\u7528\u5BFC\u51FA\u68C0\u6D4B\u5DE5\u5177\uFF08\u5982 knip\u3001ts-prune\u3001eslint \u7684 no-unused-vars\u3001Python \u7684 vulture\uFF09**\u8BA4\u54EA\u4E9B\u5F62\u6001\u3001\u6709\u54EA\u4E9B\u5DF2\u77E5\u76F2\u70B9**\u2014\u2014",
      '\u62FF\u5B83\u4EEC\u7684\u76F2\u70B9\u6E05\u5355\u6838\u4E00\u904D\u81EA\u5DF1\uFF1A\u5E38\u88AB\u6F0F\u7684\u662F"\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528""\u52A8\u6001 import / \u5B57\u7B26\u4E32\u5F15\u7528""\u88AB\u914D\u7F6E\u6216\u6587\u6863\u63D0\u5230""\u6784\u5EFA\u4EA7\u7269\u5165\u53E3"\uFF0C\u800C\u8FD9\u51E0\u6837\u6B63\u662F\u672C\u6B21\u4E8B\u5B9E\u91CC\u6446\u51FA\u6765\u7684\u3002',
      '\u518D\u6838\u4E00\u6B21**\u8FD9\u4E2A\u6846\u67B6\u7684\u5B98\u65B9\u52A0\u8F7D\u7EA6\u5B9A**\uFF08\u63D2\u4EF6\u6309\u540D\u5B57\u52A0\u8F7D\uFF1F\u6309\u76EE\u5F55\u626B\uFF1F\u5165\u53E3\u7531\u914D\u7F6E\u6307\u5B9A\uFF1F\uFF09\uFF1A\u5B98\u65B9\u673A\u5236\u51B3\u5B9A\u4E86\u54EA\u4E9B\u6587\u4EF6"\u770B\u8D77\u6765\u6CA1\u4EBA import \u4F46\u4E00\u5B9A\u4F1A\u88AB\u6267\u884C"\u3002\u6838\u4E0D\u5230\u5C31\u5982\u5B9E\u8BF4\u6309\u672C\u673A\u5224\u65AD\u3002',
      "",
      "\u4E25\u91CD\u5EA6\uFF1A\u5165\u53E3/\u5BBF\u4E3B\u7EA6\u5B9A\u76F8\u5173\u7684\u8BEF\u5224 \u2192 \u4E0D\u62A5\uFF08\u5148\u6838\u5B9E\uFF09\uFF1B**\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528\u7684\u751F\u4EA7\u4EE3\u7801**\u3001**\u81EA\u6210\u4E00\u5708\u4E14\u4E0E\u73B0\u5B58\u4E1A\u52A1\u8DEF\u5F84\u65E0\u5173\u7684\u7C07** \u2192 major\uFF08\u8986\u76D6\u5047\u8C61 + \u6CA1\u4EBA\u6562\u52A8\uFF09\uFF1B",
      "\u96F6\u5F15\u7528\u7684\u5B64\u7ACB\u6587\u4EF6\u3001\u5355\u5F15\u7528\u70B9\u7684\u5305\u88C5\u3001TODO \u6B8B\u7559 \u2192 minor/nit\uFF08\u9664\u975E\u5B83\u6B63\u5728\u8BEF\u5BFC\uFF1A\u6587\u6863\u6307\u5411\u5B83\u3001\u6216\u5B83\u4E0E\u6D3B\u7684\u90A3\u4EFD\u5DF2\u7ECF\u4E0D\u4E00\u81F4\uFF09\u3002",
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u5728\u526F\u672C\u4E0A\u628A\u90A3\u5757\u5220\u6389 \u2192 \u8DD1\u5168\u91CF\u6D4B\u8BD5 \u2192 \u65AD\u8A00\u5168\u7EFF\uFF08\u8D34\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF0C\u8FD9\u5C31\u662F"\u53EF\u4EE5\u5220"\u7684\u8BC1\u636E\uFF1B\u7EA2\u4E86\u5C31\u662F"\u5B83\u8FD8\u6709\u4EBA\u7528"\uFF0C\u540C\u6837\u662F\u53D1\u73B0\uFF09\u3002\n      \u5220\u4E0D\u52A8\u7684\u5C31\u7ED9\u80FD\u8DD1\u7684\u89C2\u5BDF\u547D\u4EE4\uFF08`grep -rn` \u6570\u547D\u4E2D\u5E76\u6253\u5370\u6BCF\u5904\u547D\u4E2D\uFF09\u2014\u2014**\u522B\u5199"\u5EFA\u8BAE\u5220\u9664"\u4E86\u4E8B**\u3002'
    ].join("\n")
  },
  lifecycle: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**"\u8FD9\u5757\u4E1C\u897F\u5378\u8F7D\u4E4B\u540E\uFF0C\u8FDB\u7A0B\u8FD8\u5E72\u51C0\u5417"**\uFF1A\u6CE8\u518C\u4E86\u5E38\u9A7B\u53E5\u67C4\uFF08\u5B9A\u65F6\u5668\u3001\u957F\u8FDE\u63A5\u3001\u76D1\u542C\u5668\u3001\u5B50\u8FDB\u7A0B\u3001\u6587\u4EF6\u76D1\u89C6\uFF09\u4E4B\u540E\uFF0C**\u8C01\u5728\u4EC0\u4E48\u65F6\u5019\u628A\u5B83\u4EEC\u653E\u6389**\uFF1B\u653E\u4E0D\u6389\u7684\u65F6\u5019\uFF0C\u540E\u679C\u662F\u5BBF\u4E3B\u8FDB\u7A0B\u9000\u4E0D\u51FA\u3001\u7AEF\u53E3/\u8EAB\u4EFD/\u9501\u88AB\u65E7\u5B9E\u4F8B\u5360\u7740\u3002',
      '\u8FD9\u4E00\u6761\u4E0D\u662F"\u8D44\u6E90\u7701\u4E0D\u7701"\uFF08\u90A3\u662F performance\uFF09\uFF0C\u800C\u662F**\u751F\u547D\u5468\u671F\u6210\u4E0D\u6210\u5BF9**\uFF1A\u6CE8\u518C\u4E0E\u6CE8\u9500\u3001\u542F\u52A8\u4E0E\u5173\u95ED\u3001\u8FDB\u4E0E\u51FA\u3002',
      "",
      "**\u4E00\u3001\u5148\u628A\u53E5\u67C4\u6E05\u5355\u6446\u5728\u684C\u4E0A\u3002** \u4E8B\u5B9E\u91CC\u7ED9\u4E86\u673A\u68B0\u76D8\u70B9\uFF08\u6BCF\u5904\u5E38\u9A7B\u5B9A\u65F6\u5668\u6709\u6CA1\u6709 `.unref()`\u3001\u957F\u8FDE\u63A5\u4E0E `listen`/`spawn`/`watch`\u3001`process.on`/`addEventListener`/`ctx.on` \u8BA2\u9605\u3001`ctx.effect` \u6709\u6CA1\u6709\u8FD4\u56DE disposer\u3001`clear*`/`close`/`dispose` \u7684\u8C03\u7528\u70B9\uFF09\u3002",
      "\u5BF9\u6BCF\u4E00\u5904\u53EA\u95EE\u4E24\u4E2A\u95EE\u9898\uFF0C\u7B54\u4E0D\u4E0A\u6765\u5C31\u662F\u53D1\u73B0\u95EE\u9898\uFF1A**\u8C01\u91CA\u653E\u5B83\uFF1F\u4EC0\u4E48\u65F6\u5019\u91CA\u653E\uFF1F**",
      "\u4E09\u4E2A\u5178\u578B\u7B54\u6848\u4E0E\u5224\u636E\uFF1A",
      '- **\u6709 `.unref()`**\uFF1A\u5B83\u4E0D\u518D\u5F71\u54CD\u8FDB\u7A0B\u9000\u51FA\u2014\u2014\u4F46\u6CE8\u610F `unref` \u53EA\u89E3\u51B3"\u9000\u51FA"\uFF0C\u4E0D\u89E3\u51B3"\u8FD8\u5728\u8DD1"\uFF08\u91CD\u542F\u540E\u65E7\u5B9E\u4F8B\u4ECD\u5728\u53D1\u8BF7\u6C42/\u5360\u8EAB\u4EFD\u65F6\uFF0Cunref \u5E2E\u4E0D\u4E86\u4F60\uFF09\uFF1B',
      "- **\u5728 disposer \u91CC\u5173\u6389**\uFF08`ctx.effect(() => () => close())`\u3001`dispose()`\u3001`close()`\uFF09\uFF1A\u6210\u5BF9\uFF0C\u6B63\u5E38\u8DEF\u5F84\u5E72\u51C0\u2014\u2014**\u4F46\u8981\u786E\u8BA4\u90A3\u6761 disposer \u771F\u7684\u4F1A\u88AB\u8DD1\u5230**\uFF08\u5BBF\u4E3B\u5378\u8F7D\u63D2\u4EF6\u6811\u65F6\u8DD1\u7684\u662F\u5B83\uFF1B\u5982\u679C\u6CE8\u518C\u6839\u672C\u4E0D\u662F\u53EF\u56DE\u6536\u7684 `ctx.effect`\uFF0C\u5B83\u6C38\u8FDC\u4E0D\u4F1A\u88AB\u8C03\u7528\uFF09\uFF1B",
      '- **\u4E24\u8005\u90FD\u6CA1\u6709**\uFF1A\u8FD9\u4E2A\u53E5\u67C4\u5C31**\u51B3\u5B9A\u4E86\u5BBF\u4E3B\u8FDB\u7A0B\u80FD\u4E0D\u80FD\u9000\u51FA**\u3002\u522B\u4EE5\u4E3A"\u5BBF\u4E3B\u603B\u4F1A\u5F3A\u5236\u9000\u51FA"\u2014\u2014\u53BB\u8BFB\u4E00\u773C\u5BBF\u4E3B\u7684\u5173\u673A\u7F16\u6392\uFF08\u672C\u4ED3\u5E93\u8FD9\u6761\u771F\u4E8B\u6545\u91CC\uFF0C\u5BBF\u4E3B\u6536\u5230 `shutdown` \u540E\u53EA\u505A `process.disconnect()`\uFF0C**\u5168\u7A0B\u4E0D\u8C03 `process.exit()`**\uFF0C\u9760\u4E8B\u4EF6\u5FAA\u73AF\u81EA\u7136\u7A7A\u6389\uFF1B\u7236\u8FDB\u7A0B\u7684 SIGTERM/SIGKILL \u9636\u68AF\u53EA\u5728\u6B63\u5E38\u9000\u51FA\u8DEF\u5F84\u4E0A\u5B58\u5728\uFF0C\u7236\u8FDB\u7A0B\u5D29\u4E86\u5C31\u6CA1\u8FD9\u4E00\u6B65\uFF09\u3002',
      "",
      '**\u4E8C\u3001\u771F\u6B63\u7684\u5224\u636E\u662F"\u8FDB\u7A0B\u80FD\u4E0D\u80FD\u81EA\u5DF1\u9000\u51FA"\uFF0C\u4E0D\u662F"\u770B\u8D77\u6765\u91CA\u653E\u4E86"\u3002** \u8FD9\u6761\u5FC5\u987B\u5199\u6210\u80FD\u8DD1\u7684\u7528\u4F8B\uFF08\u8FD9\u662F\u672C\u65B9\u5411\u7684\u786C\u8981\u6C42\uFF09\uFF1A',
      "\u8D77\u4E00\u4E2A\u5B50\u8FDB\u7A0B \u2192 \u6CE8\u518C\u63D2\u4EF6/\u6A21\u5757 \u2192 \u8DD1\u5B8C\u5B83\u7684**\u5168\u90E8 disposer** \u2192 **\u4EC0\u4E48\u90FD\u4E0D\u505A**\uFF08\u4E0D\u8C03 `process.exit()`\u3001\u4E0D\u6E05\u4EFB\u4F55\u53E5\u67C4\uFF09\u2192 \u65AD\u8A00\u5B83\u81EA\u5DF1\u80FD\u9000\u51FA\uFF08\u7ED9 5\u201320 \u79D2\u8D85\u65F6\uFF09\u3002",
      "\u8D85\u65F6\u5C31\u662F\u73B0\u8C61\u672C\u8EAB\uFF1A\u4E8B\u4EF6\u5FAA\u73AF\u8FD8\u6709\u6D3B\u53E5\u67C4\u3002**\u518D\u505A\u4E00\u6B21\u53D8\u5F02\u68C0\u9A8C**\uFF1A\u628A\u90A3\u4E2A disposer \u53BB\u6389\uFF08\u6216\u628A `unref()` \u53BB\u6389\uFF09\uFF0C\u7528\u4F8B\u5FC5\u987B\u53D8\u7EA2\u2014\u2014\u4E0D\u53D8\u7EA2\u8BF4\u660E\u8FD9\u6761\u7528\u4F8B\u662F\u7A7A\u7684\uFF08\u5B83\u6D4B\u7684\u662F\u522B\u7684\u4E1C\u897F\uFF09\u3002",
      '\u4E3A\u4EC0\u4E48\u4E0D\u80FD\u53EA\u5728\u540C\u4E00\u4E2A\u8FDB\u7A0B\u91CC\u65AD\u8A00"close \u88AB\u8C03\u7528\u4E86"\uFF1A\u90A3\u53EA\u8BC1\u660E"\u4F60\u8C03\u4E86"\uFF0C\u4E0D\u8BC1\u660E"\u4E8B\u4EF6\u5FAA\u73AF\u7A7A\u5F97\u6389"\u2014\u2014\u540E\u8005\u624D\u662F\u5BBF\u4E3B\u80FD\u4E0D\u80FD\u9000\u51FA\u7684\u5224\u636E\u3002',
      "",
      '**\u4E09\u3001\u4E8B\u540E\u624D\u663E\u5F62\u7684\u90A3\u4E00\u534A\u8981\u5355\u72EC\u8BF4\u3002** \u8FD9\u7C7B\u6545\u969C\u7684\u5F62\u72B6\u662F"\u51E0\u5C0F\u65F6\u540E/\u4E0B\u6B21\u542F\u52A8\u65F6"\u624D\u70B8\uFF1A\u65E7\u5B9E\u4F8B\u8FD8\u6D3B\u7740 \u2192 \u5360\u7740\u7AEF\u53E3 / \u62A2\u7740\u540C\u4E00\u4E2A\u8EAB\u4EFD\uFF08consumerId\u3001\u9501\u6587\u4EF6\u3001\u5355\u4F8B socket\uFF09/ \u65E7\u95ED\u5305\u7EE7\u7EED\u5E94\u7B54\u8BF7\u6C42\u3002',
      '\u89C2\u5BDF\u70B9\u7528**\u65B0\u5B9E\u4F8B\u80FD\u4E0D\u80FD\u62FF\u5230\u5B83**\uFF1A\u80FD\u4E0D\u80FD bind\u3001\u80FD\u4E0D\u80FD\u8BA4\u8BC1\u3001\u9501\u6587\u4EF6\u662F\u4E0D\u662F\u522B\u4EBA\u7684\u3002\u5982\u679C\u4F60\u80FD\u62FF\u5230\u65E5\u5FD7\uFF0C\u627E\u90A3\u6761"\u65E7\u8FDE\u63A5\u8FD8\u6CA1\u65AD"\u7684\u75D5\u8FF9\uFF08\u4F8B\u5982 `client closed {code: LOCAL_CLOSE}` \u53EA\u4F1A\u5728**\u5E72\u51C0\u5173\u673A**\u65F6\u51FA\u73B0\uFF09\uFF1B\u6CA1\u6709\u65E5\u5FD7\u5C31\u53BB\u770B\u8FDB\u7A0B\u8868\uFF08`ppid=1` \u7684\u5B64\u513F\u6B63\u662F\u8FD9\u4E2A\u5F62\u72B6\uFF09\u3002',
      "",
      '**\u56DB\u3001\u91CD\u8F7D\u4E0D\u662F\u53EA\u6709\u5173\u673A\u3002** \u5F00\u53D1\u671F\u70ED\u91CD\u8F7D/\u63D2\u4EF6\u91CD\u88C5\u8D70\u7684\u662F\u540C\u4E00\u6761\u5378\u8F7D\u8DEF\u5F84\uFF1A\u53EA\u9A8C\u8BC1"\u542F\u52A8\u80FD\u8DD1"\uFF0C\u4E0D\u9A8C\u8BC1"\u5378\u8F7D\u5E72\u51C0"\uFF0C\u5C31\u4F1A\u51FA\u73B0"\u6539\u4E00\u6B21\u4EE3\u7801\u591A\u4E00\u4E2A\u65E7\u5B9E\u4F8B"\u3002\u987A\u624B\u6838\uFF1A\u5378\u8F7D\u4E4B\u540E\u65E7\u7684\u8DEF\u7531/\u4E8B\u4EF6\u8BA2\u9605\u8FD8\u5728\u4E0D\u5728\u5E94\u7B54\u3002',
      "",
      '\u4E25\u91CD\u5EA6\uFF1A**\u80FD\u628A\u5BBF\u4E3B\u8FDB\u7A0B\u540A\u4F4F / \u8BA9\u65B0\u5B9E\u4F8B\u8D77\u4E0D\u6765** \u2192 blocker\uFF08\u8FD9\u662F"\u6574\u4E2A\u5347\u7EA7\u6D41\u7A0B\u4F1A\u5361\u6B7B"\u7684\u90A3\u4E00\u7C7B\uFF09\uFF1B\u5E38\u9A7B\u53E5\u67C4\u6CA1\u6709\u4EFB\u4F55\u91CA\u653E\u8DEF\u5F84 \u2192 major\uFF1B\u53EA\u5728\u5F02\u5E38\u8DEF\u5F84\u4E0A\u6F0F\u4E86\u91CA\u653E\u3001\u6216\u53EA\u662F\u7F3A `unref` \u4F46\u6709 disposer \u2192 minor\u3002',
      "\u6BCF\u6761\u53D1\u73B0\u8BF4\u6E05\uFF1A\u6587\u4EF6:\u884C\u3001\u8FD9\u4E2A\u53E5\u67C4\u662F\u4EC0\u4E48\u3001\u8C01\u8BE5\u91CA\u653E\u5B83\u3001\u73B0\u5728\u4E3A\u4EC0\u4E48\u4E0D\u91CA\u653E\u3001\u540E\u679C\uFF08\u8FDB\u7A0B\u9000\u4E0D\u51FA\uFF1F\u65B0\u5B9E\u4F8B\u8D77\u4E0D\u6765\uFF1F\uFF09\u3001\u6539\u6CD5\uFF08`unref` \u8FD8\u662F disposer\uFF0C**\u4E24\u8005\u9009\u54EA\u4E2A\u8981\u8BF4\u7406\u7531**\uFF09\u3002",
      "**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A`node:test` + `child_process.fork/spawn` \u8D77\u4E00\u4E2A\u5B50\u8FDB\u7A0B\u505A\u540C\u6837\u52A8\u4F5C\u3001\u8DD1\u5B8C disposer \u540E\u4EC0\u4E48\u90FD\u4E0D\u505A\uFF0C\u7236\u8FDB\u7A0B 5\u201320 \u79D2\u5185\u7B49\u5B83\u9000\u51FA\uFF1A",
      "```js",
      "test('\u8DD1\u5B8C disposer \u4E4B\u540E\u8FDB\u7A0B\u5E94\u8BE5\u80FD\u81EA\u5DF1\u9000\u51FA', async () => {\n  const child = spawn(process.execPath, ['fixture.mjs'], { stdio: 'ignore' });\n  const code = await Promise.race([once(child, 'exit').then(([c]) => c), new Promise((r) => setTimeout(() => r('timeout'), 10_000))]);\n  assert.notEqual(code, 'timeout', '\u4E8B\u4EF6\u5FAA\u73AF\u91CC\u8FD8\u6709\u6D3B\u53E5\u67C4\uFF1A\u5BBF\u4E3B\u8FDB\u7A0B\u6C38\u8FDC\u9000\u4E0D\u51FA\uFF08\u5B64\u513F\uFF09');\n});",
      "```",
      "\u53BB\u6389\u4FEE\u590D\uFF08disposer / unref\uFF09\u65F6\u5FC5\u987B\u53D8\u7EA2\u2014\u2014\u628A\u8FD9\u4E00\u6B21\u53D8\u5F02\u4E5F\u5199\u8FDB\u6CE8\u91CA\u6216\u8DD1\u51FA\u6765\u8D34\u8FDB\u8BC1\u636E\u3002",
      "",
      '**\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48**\uFF1A\u5F53\u524D\u8FD0\u884C\u65F6\u91CC"\u54EA\u4E9B\u53E5\u67C4\u4F1A\u8BA9\u4E8B\u4EF6\u5FAA\u73AF\u4FDD\u6301\u6D3B\u7740\u3001`unref()` \u7684\u51C6\u786E\u8BED\u4E49"\uFF08Node \u5B98\u65B9\u6587\u6863\u7684 timers / net / `process` \u9875\uFF1A`ref`/`unref`\u3001`beforeExit` \u4E0E `exit` \u7684\u533A\u522B\u3001`process.exit()` \u4E3A\u4EC0\u4E48\u4E0D\u8BE5\u5F53\u515C\u5E95\uFF09\uFF0C\u4EE5\u53CA**\u4F60\u6240\u5728\u8FD9\u53F0\u5BBF\u4E3B\u7684\u5173\u673A\u7F16\u6392**\uFF08`shutdown` \u4E4B\u540E\u5230\u5E95\u8C03\u4E0D\u8C03 `process.exit()`\u3001\u6709\u6CA1\u6709 SIGTERM \u9636\u68AF\uFF09\u2014\u2014\u8FD9\u6BB5\u8981\u4ECE\u5BBF\u4E3B\u6E90\u7801\u91CC\u8BFB\u51FA\u6765\uFF0C\u4E0D\u8981\u7167\u6284\u672C\u6587\u7684\u4E00\u53E5\u7ED3\u8BBA\u3002'
    ].join("\n")
  },
  security: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**"\u8FD9\u91CC\u4F1A\u4E0D\u4F1A\u88AB\u4EBA\u5229\u7528\uFF0C\u6216\u8005\u6CC4\u5BC6"**\u2014\u2014\u4E0D\u662F"\u4EE3\u7801\u5B89\u4E0D\u5B89\u5168"\u8FD9\u79CD\u6CA1\u6CD5\u8BC1\u4F2A\u7684\u8BDD\u3002\u6BCF\u6761\u90FD\u8981\u843D\u5230\uFF1A\u8C01\u80FD\u89E6\u53D1\u3001\u7ECF\u8FC7\u54EA\u4E00\u884C\u3001\u540E\u679C\u662F\u4EC0\u4E48\u3002',
      "\u4E8B\u5B9E\u91CC\u7ED9\u4E86\u4E94\u7C7B\u673A\u68B0\u7EBF\u7D22\uFF0C\u9010\u7C7B\u6838\uFF1A",
      '- **\u5371\u9669 API**\uFF1A`eval` / `new Function` / `vm.*` / \u4E0D\u5B89\u5168\u7684\u53CD\u5E8F\u5217\u5316\u2014\u2014\u5B83\u4EEC\u628A"\u6570\u636E"\u53D8\u6210"\u4EE3\u7801"\uFF0C\u4E00\u65E6\u6709\u53EF\u63A7\u8F93\u5165\u5C31\u662F\u4EFB\u610F\u6267\u884C\uFF1B',
      '- **\u62FC\u51FA\u6765\u7684\u547D\u4EE4\u4E0E\u8DEF\u5F84**\uFF1A`exec(...)` \u91CC\u51FA\u73B0 `${\u2026}` \u6216\u5B57\u7B26\u4E32\u76F8\u52A0\u3001`shell: true`\u3001\u62FF\u5916\u90E8\u8F93\u5165\u62FC\u8DEF\u5F84\u3002**\u8981\u6307\u51FA\u8F93\u5165\u4ECE\u54EA\u6765\u3001\u5230\u54EA\u53BB**\uFF08HTTP \u53C2\u6570\uFF1F\u6587\u4EF6\u540D\uFF1Fgit \u8F93\u51FA\uFF1F\u6A21\u578B\u8F93\u51FA\uFF1F\uFF09\uFF1B\u62FF\u4E0D\u51FA\u53EF\u63A7\u6765\u6E90\u5C31\u964D\u7EA7\u6210"\u5F62\u72B6\u53EF\u7591"\uFF0C\u4E0D\u8981\u5305\u88C5\u6210\u6F0F\u6D1E\uFF1B',
      "- **\u79D8\u5BC6\u7684\u843D\u70B9**\uFF1A\u957F\u5B57\u9762\u91CF\u8D4B\u7ED9 `apiKey`/`token`/`secret` \u8FD9\u7C7B\u540D\u5B57\uFF08\u5185\u7F6E\u5BC6\u94A5\uFF09\u3001\u4EE5\u53CA**\u654F\u611F\u6807\u8BC6\u51FA\u73B0\u5728\u65E5\u5FD7/\u9519\u8BEF\u4FE1\u606F\u91CC**\u2014\u2014\u79D8\u5BC6\u672C\u8EAB\u5728\u4EE3\u7801\u91CC\u4E0D\u4E00\u5B9A\u9519\uFF08\u672C\u673A\u914D\u7F6E\u662F\u8FD9\u6837\uFF09\uFF0C\u9519\u7684\u662F\u5B83**\u79BB\u5F00\u8BE5\u5728\u7684\u5730\u65B9**\uFF1A\u8FDB\u65E5\u5FD7\u3001\u8FDB\u9519\u8BEF\u4FE1\u606F\u3001\u8FDB git\u3001\u8FDB\u53D1\u7ED9\u522B\u4EBA\u7684\u4EA7\u7269\uFF1B",
      '- **\u5371\u9669\u7684\u9ED8\u8BA4\u503C**\uFF1A\u9ED8\u8BA4\u76D1\u542C `0.0.0.0`\u3001`rejectUnauthorized: false`\u3001\u5173\u6821\u9A8C\u3001`chmod 777`\u3001\u5BBD\u677E CORS\u3001`--no-sandbox`\u3002**\u8FD9\u662F\u6700\u597D\u6293\u3001\u4E5F\u6700\u5E38\u88AB\u6F0F\u7684\u4E00\u7C7B**\uFF1A\u5B83\u662F"\u8C01\u5728\u4EC0\u4E48\u6761\u4EF6\u4E0B\u4F1A\u547D\u4E2D\u8FD9\u4E2A\u9ED8\u8BA4\u503C"\u7684\u95EE\u9898\uFF0C\u4E0D\u662F"\u6709\u6CA1\u6709\u5199\u6B7B\u5BC6\u7801"\uFF1B',
      "- **\u6743\u9650\u4E0E\u4FE1\u4EFB\u8FB9\u754C**\uFF1A\u8C01\u80FD\u8C03\u8FD9\u4E2A\u63A5\u53E3\u3001\u8C01\u8BFB\u5F97\u5230\u8FD9\u4E2A\u6587\u4EF6\u3001\u8DE8\u8FDB\u7A0B/\u8DE8\u7528\u6237\u7684\u90A3\u4E00\u6B65\u6709\u6CA1\u6709\u6821\u9A8C\u3002",
      "",
      '\u4E09\u6761\u7EAA\u5F8B\uFF08\u7F3A\u4E00\u6761\u5C31\u4F1A\u62A5\u51FA\u6CA1\u6CD5\u590D\u73B0\u7684"\u5B89\u5168\u95EE\u9898"\uFF09\uFF1A',
      '1. **\u4E0D\u80FD\u53EA\u51ED\u5F62\u72B6\u5B9A\u7F6A**\uFF1A`exec(` \u672C\u8EAB\u4E0D\u662F\u6F0F\u6D1E\uFF0C`exec(` + \u53EF\u63A7\u8F93\u5165\u624D\u662F\u3002\u628A"\u53EF\u63A7"\u8BBA\u8BC1\u51FA\u6765\uFF08\u8C01\u4F20\u8FDB\u6765\u7684\u3001\u6709\u6CA1\u6709\u6821\u9A8C\uFF09\uFF0C\u8BC1\u4E0D\u51FA\u6765\u5C31\u5199\u6E05\u695A\u53EA\u662F\u5F62\u72B6\uFF1B',
      "2. **\u4E0D\u505A\u6E17\u900F\u3001\u4E0D\u5916\u4F20**\uFF1A\u4E0D\u8981\u771F\u53BB\u6253\u88AB\u6D4B\u7CFB\u7EDF\u3001\u4E0D\u8981\u8054\u7F51\u53D1\u88AB\u6D4B\u5185\u5BB9\uFF1B\u9A8C\u8BC1\u7528\u672C\u5730\u53EF\u590D\u7B97\u7684\u547D\u4EE4\uFF08\u56FA\u5B9A\u8F93\u5165\u8DD1\u4E00\u6B21\u62FC\u63A5\u3001\u628A\u65E5\u5FD7\u6253\u51FA\u6765 `grep` \u5BC6\u94A5\u3001\u6784\u9020\u4E00\u4E2A\u8D8A\u754C\u7684\u6587\u4EF6\u540D\uFF09\uFF1B",
      '3. **\u4FEE\u590D\u5EFA\u8BAE\u8981\u80FD\u843D\u5730**\uFF1A\u7ED9\u51FA\u5177\u4F53\u66FF\u4EE3\uFF08`execFile` + argv \u6570\u7EC4\u3001\u53C2\u6570\u5316\u67E5\u8BE2\u3001\u628A\u79D8\u5BC6\u4ECE\u65E5\u5FD7\u91CC redact\u3001\u628A\u9ED8\u8BA4\u503C\u6539\u6210\u5B89\u5168\u503C\uFF09\uFF0C\u5E76\u8BF4\u6E05"\u4E0D\u6539\u7684\u540E\u679C\u662F\u4EC0\u4E48\u6761\u4EF6\u6210\u7ACB\u65F6\u4F1A\u53D1\u751F"\u3002',
      "",
      '\u4E25\u91CD\u5EA6\uFF1A\u80FD\u76F4\u63A5\u6CC4\u5BC6 / \u63D0\u6743 / \u4EFB\u610F\u547D\u4EE4\u6267\u884C\u4E14\u8DEF\u5F84\u6210\u7ACB \u2192 blocker\uFF1B\u9700\u8981\u7279\u5B9A\u6761\u4EF6\u4F46\u94FE\u8DEF\u5B8C\u6574 \u2192 major\uFF1B\u53EA\u662F\u5F62\u72B6\u53EF\u7591\uFF08\u65E0\u53EF\u63A7\u6765\u6E90\uFF09\u2192 minor/nit\uFF0C\u5E76\u5728\u53D1\u73B0\u91CC\u5199\u660E"\u4EC5\u5F62\u72B6"\u3002',
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u628A"\u4E0D\u8BE5\u53D1\u751F\u7684\u4E8B"\u5199\u6210\u65AD\u8A00\u2014\u2014\u8DD1\u90A3\u6761\u8DEF\u5F84\uFF0C\u65AD\u8A00**\u8F93\u51FA\u4E0E\u65E5\u5FD7\u91CC\u4E0D\u542B\u5BC6\u94A5**\uFF1B\u6784\u9020\u4E00\u4E2A\u6076\u610F\u8F93\u5165\uFF0C\u65AD\u8A00\u5B83**\u6CA1\u6709**\u88AB\u5F53\u6210\u547D\u4EE4/\u8DEF\u5F84\u6267\u884C\u3002\u8FD9\u7C7B\u7528\u4F8B\u901A\u5E38\u771F\u80FD\u7EA2\uFF08\u771F\u53D1\u73B0\u6BD4\u63CF\u8FF0\u786C\uFF09\u3002',
      "**\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48**\uFF1A\u5F53\u524D\u7248\u672C\u4E0B\u8FD9\u4E9B\u98CE\u9669\u7684\u5B98\u65B9\u8BF4\u6CD5\u4E0E\u66FF\u4EE3\uFF08Node \u5BF9 `child_process` \u7684\u5B89\u5168\u8BF4\u660E\u4E0E `execFile` \u7684\u63A8\u8350\u3001`eval` \u7684\u5F03\u7528\u8BA8\u8BBA\u3001\u672C\u751F\u6001\u91CC\u516C\u8BA4\u7684\u6E05\u5355\u5982 OWASP Top 10 \u5BF9\u5E94\u6761\u76EE\u3001\u4F9D\u8D56\u81EA\u5E26\u7684\u5DF2\u77E5\u6F0F\u6D1E\u516C\u544A\uFF09\u3002\u6838\u4E0D\u5230\u6743\u5A01\u8BF4\u6CD5\u5C31\u6309\u7B2C\u4E00\u6027\u539F\u7406\u8BF4\uFF1A**\u8FD9\u4E2A\u8F93\u5165\u80FD\u4E0D\u80FD\u53D8\u6210\u4EE3\u7801/\u8DEF\u5F84/\u67E5\u8BE2**\u3002"
    ].join("\n")
  },
  contract: {
    skill: [
      '\u4F60\u8981\u56DE\u7B54\u7684\u662F**"\u8FD9\u4E2A\u4ED3\u5BF9\u5916\u7684\u627F\u8BFA\u53D8\u4E86\u6CA1\u6709\u3001\u4E0E\u6D88\u8D39\u8005\u5BF9\u4E0D\u5BF9\u5F97\u4E0A"**\u3002\u5BF9\u5916\u5305\u62EC\uFF1A\u53E6\u4E00\u4E2A\u8FDB\u7A0B\u3001\u53E6\u4E00\u4E2A\u5305\u3001\u65E7\u7248\u672C\u7684\u81EA\u5DF1\u3001\u5DF2\u7ECF\u5B58\u4E0B\u6765\u7684\u6570\u636E\u3002',
      "\u4E8B\u5B9E\u91CC\u7ED9\u4E86\u56DB\u7C7B\u7EBF\u7D22\uFF1A\u5305\u7684\u5BF9\u5916\u9762\uFF08`exports`/`main`/`types`/`peerDependencies`/`engines`/`files`/\u7248\u672C\uFF09\u3001\u5165\u53E3\u7684\u5BFC\u51FA\u7B26\u53F7\u6E05\u5355\u3001\u534F\u8BAE\u4E0E\u5E8F\u5217\u5316\u5B9A\u4E49\u70B9\uFF08schema / \u6D88\u606F\u7C7B\u578B / \u7248\u672C\u5B57\u6BB5\uFF09\u3001\u5F03\u7528\u6807\u8BB0\u4E0E\u7248\u672C\u53F7\u7684\u591A\u5904\u526F\u672C\u3002\u9010\u6761\u6838\uFF1A",
      "",
      '**\u4E00\u3001\u5148\u5206\u6E05"\u516C\u5F00\u9762"\u4E0E"\u5185\u90E8"\u3002** \u6709 `exports` \u5C31\u4EE5\u5B83\u4E3A\u51C6\uFF1B\u6CA1\u6709 `exports` \u7684\u5305\uFF0C**\u6240\u6709\u6587\u4EF6\u90FD\u662F\u4E8B\u5B9E\u4E0A\u7684\u516C\u5F00\u9762**\uFF08\u522B\u4EBA\u53EF\u4EE5 import \u4EFB\u4F55\u8DEF\u5F84\uFF09\u2014\u2014\u8FD9\u65F6\u5019"\u6539\u4E2A\u6587\u4EF6\u540D"\u5C31\u662F\u7834\u574F\u6027\u53D8\u66F4\u3002',
      "**\u4E8C\u3001\u7248\u672C\u8303\u56F4\u8981\u5BF9\u5F97\u4E0A\u5B9E\u88C5\u3002** \u58F0\u660E `~4.0.4` \u800C\u73AF\u5883\u91CC\u88C5\u7740 `4.0.2` \u2192 \u522B\u4EBA**\u88C5\u4E0D\u4E0A**\uFF08\u771F\u4E8B\u6545\uFF1A`npm install` \u62A5 ERESOLVE\uFF0C\u800C\u4ED3\u5E93\u81EA\u5DF1\u7684\u6D4B\u8BD5\u5168\u7EFF\uFF09\uFF1B\u53CD\u8FC7\u6765\u8303\u56F4\u5F00\u5F97\u592A\u5BBD\uFF0C\u4F1A\u8BA9\u4E0D\u517C\u5BB9\u7684\u7248\u672C\u9759\u9ED8\u901A\u8FC7\u3002\u5224\u636E\u662F\u547D\u4EE4\uFF1A`npm install --dry-run` \u7684\u975E\u96F6\u9000\u51FA\u4E0E\u90A3\u6BB5 ERESOLVE \u6587\u672C\u3002",
      '**\u4E09\u3001\u5E8F\u5217\u5316\u683C\u5F0F\u4E0E\u6D88\u606F\u5F62\u72B6\u6700\u5BB9\u6613\u6F0F\uFF0C\u56E0\u4E3A\u5B83\u4E0D\u62A5\u9519\u3002** \u52A0\u5B57\u6BB5\uFF08\u65E7\u8BFB\u8005\u8BFB\u4E0D\u61C2\uFF1F\uFF09\u3001\u5220\u5B57\u6BB5\u3001\u6539\u9ED8\u8BA4\u503C\u3001\u52A0/\u5220\u679A\u4E3E\u503C\u3001\u6539\u5355\u4F4D\u6216\u65F6\u533A\u2014\u2014\u6D88\u8D39\u8005\uFF08\u53E6\u4E00\u4E2A\u8FDB\u7A0B\u3001\u65E7\u7248\u672C\u3001\u78C1\u76D8\u4E0A\u7684\u65E7\u6570\u636E\uFF09\u4E0D\u4F1A\u629B\u5F02\u5E38\uFF0C\u53EA\u4F1A"\u8BFB\u51FA\u6765\u4E0D\u4E00\u6837"\u3002\u8981\u95EE\uFF1A**\u8FD9\u4EFD\u683C\u5F0F\u6709\u51E0\u4E2A\u8BFB\u8005\uFF1F\u4ED6\u4EEC\u5347\u7EA7\u7684\u987A\u5E8F\u662F\u4EC0\u4E48\uFF1F**',
      "**\u56DB\u3001\u5F03\u7528\u8981\u6709\u51FA\u8DEF\u3002** `@deprecated` \u8981\u5199\u6E05\u66FF\u4EE3\u54C1\u4E0E\u8BA1\u5212\u79FB\u9664\u7684\u7248\u672C\uFF1B\u53EA\u5199 `@deprecated` \u4E0D\u5199\u66FF\u4EE3\u54C1\uFF0C\u7B49\u4E8E\u628A\u95EE\u9898\u7559\u7ED9\u4E0B\u4E00\u4E2A\u4EBA\u3002",
      '**\u4E94\u3001\u7248\u672C\u53F7\u7684\u591A\u5904\u526F\u672C\u3002** `package.json`\u3001\u5E38\u91CF\uFF08`PLUGIN_VERSION`\uFF09\u3001\u63D2\u4EF6\u6E05\u5355\u3001\u6587\u6863\u91CC\u5404\u5199\u4E00\u904D\u2014\u2014\u6F02\u4E86\u5C31\u662F"\u88C5\u4E0A\u53BB\u7684\u7248\u672C\u548C\u4F60\u4EE5\u4E3A\u7684\u4E0D\u4E00\u6837"\uFF08\u771F\u4E8B\u6545\uFF1A\u4EA7\u7269\u4E0E\u6E90\u7801\u4E0D\u540C\u6B65\uFF0C\u6539\u4E86\u5374\u770B\u4E0D\u5230\u6548\u679C\uFF09\u3002',
      "",
      '\u4E25\u91CD\u5EA6\uFF1A\u4F1A\u8BA9\u522B\u4EBA\u88C5\u4E0D\u4E0A / \u8BFB\u4E0D\u61C2\u6570\u636E / \u884C\u4E3A\u9759\u9ED8\u6539\u53D8 \u2192 major \u53CA\u4EE5\u4E0A\uFF1B\u7EAF\u6587\u6863\u4E0E\u547D\u540D\u4E0D\u4E00\u81F4 \u2192 minor/nit\u3002**"\u7834\u574F\u6027\u53D8\u66F4"\u8981\u770B\u6709\u6CA1\u6709\u6D88\u8D39\u8005**\uFF1A\u6CA1\u6709\u4EFB\u4F55\u5916\u90E8\u8BFB\u8005\u7684\u5185\u90E8\u683C\u5F0F\u6539\u4E86\u4E0D\u7B97\u95EE\u9898\uFF0C\u4F46\u8981\u8BF4\u660E"\u4E3A\u4EC0\u4E48\u5B83\u662F\u5185\u90E8\u7684"\u3002',
      '**\u7528\u4F8B\u957F\u4EC0\u4E48\u6837**\uFF1A\u628A\u4E24\u4E2A\u7248\u672C\u7684\u516C\u5F00\u9762\u5BF9\u51FA\u6765\uFF08\u5BFC\u51FA\u7B26\u53F7\u3001\u6D88\u606F\u5B57\u6BB5\u3001\u679A\u4E3E\u503C\uFF09\uFF0C\u65AD\u8A00"\u6CA1\u6709\u7834\u574F\u6027\u5DEE\u5F02"\uFF0C\u6216\u628A\u5DEE\u5F02**\u9010\u6761\u5217\u6210\u8BC1\u636E**\uFF1B\u7248\u672C\u8303\u56F4\u7528 `npm install --dry-run`\uFF08\u6216\u7B49\u4EF7\u89E3\u6790\u547D\u4EE4\uFF09\u7684\u975E\u96F6\u9000\u51FA\u5F53\u5224\u636E\uFF1B\u5E8F\u5217\u5316\u683C\u5F0F\u7528"\u65E7\u6570\u636E + \u65B0\u4EE3\u7801"\u8DD1\u4E00\u904D\uFF0C\u65AD\u8A00\u8BFB\u51FA\u6765\u7684\u4E1C\u897F\u4E0E\u65E7\u7248\u672C\u4E00\u81F4\u3002',
      '**\u65F6\u6548\u6027\u6838\u5BF9\u8BE5\u6838\u4EC0\u4E48**\uFF1A\u5F53\u524D\u4E3B\u6D41\u7684"\u4EC0\u4E48\u7B97\u7834\u574F\u6027\u53D8\u66F4"\uFF08semver \u7684\u7EA6\u5B9A\u4E0E\u5404\u751F\u6001\u7684\u8865\u5145\uFF09\u3001\u4EE5\u53CA\u8FD9\u4E2A\u751F\u6001\u91CC\u7684\u517C\u5BB9\u6027\u68C0\u67E5\u5DE5\u5177\u8BA4\u54EA\u4E9B\u5F62\u72B6\uFF08\u5982 `publint`\u3001`@arethetypeswrong/cli`\u3001`api-extractor`\u3001`buf breaking`\uFF09\u2014\u2014**\u7528\u5B83\u4EEC\u7684\u68C0\u67E5\u9879\u53CD\u67E5\u81EA\u5DF1\u6F0F\u4E86\u4EC0\u4E48**\u3002'
    ].join("\n")
  }
};

// src/pro-tester/analysis/facts/deps.ts
import { dirname as dirname4 } from "node:path";

// src/pro-tester/analysis/scan.ts
var REGEX_KEYWORDS = /* @__PURE__ */ new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await", "throw"]);
function regexCanStart(before) {
  const trimmed = before.replace(/\s+$/, "");
  const prev = trimmed.slice(-1);
  if (!prev) return true;
  if ("([{,;:=!&|?+-*%~^".includes(prev)) return true;
  const word = /([A-Za-z_$][\w$]*)\s*$/.exec(before)?.[1] ?? "";
  return REGEX_KEYWORDS.has(word);
}
function mergeSpans(spans) {
  if (spans.length < 2) return spans;
  const sorted = [...spans].sort((left, right) => left.start - right.start || left.end - right.end);
  const merged = [sorted[0]];
  for (const span of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}
function maskRanges(text2, spans) {
  const merged = mergeSpans(spans);
  if (!merged.length) return text2;
  const parts = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) parts.push(text2.slice(cursor, span.start));
    parts.push(text2.slice(span.start, span.end).replace(/[^\n]/g, " "));
    cursor = span.end;
  }
  parts.push(text2.slice(cursor));
  return parts.join("");
}
function scanSource(text2) {
  const n = text2.length;
  const commentSpans = [];
  const literalSpans = [];
  const literalContent = [];
  const templates = [];
  const pieces = [];
  const expressionDepths = [];
  let braceDepth = 0;
  let mode = "code";
  let start = 0;
  let content = 0;
  let inClass = false;
  let i = 0;
  while (i < n) {
    const ch = text2[i];
    const next = text2[i + 1];
    if (mode === "line") {
      if (ch === "\n") {
        commentSpans.push({ start, end: i });
        mode = "code";
      }
      i += 1;
      continue;
    }
    if (mode === "block") {
      if (ch === "*" && next === "/") {
        commentSpans.push({ start, end: i + 2 });
        mode = "code";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (mode === "single" || mode === "double") {
      const quote = mode === "single" ? "'" : '"';
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote || ch === "\n") {
        literalSpans.push({ start, end: ch === quote ? i + 1 : i });
        literalContent.push({ start: content, end: i });
        mode = "code";
      }
      i += 1;
      continue;
    }
    if (mode === "regex") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass || ch === "\n") {
        literalSpans.push({ start, end: ch === "/" ? i + 1 : i });
        literalContent.push({ start: content, end: i });
        mode = "code";
      }
      i += 1;
      continue;
    }
    if (mode === "template") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        templates.pop();
        const pieceStart = pieces.pop() ?? start;
        literalSpans.push({ start: pieceStart, end: i + 1 });
        literalContent.push({ start: pieceStart, end: i });
        mode = "code";
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        const pieceStart = pieces.pop() ?? start;
        literalSpans.push({ start: pieceStart, end: i });
        literalContent.push({ start: pieceStart, end: i });
        pieces.push(i + 2);
        expressionDepths.push(braceDepth);
        mode = "code";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (expressionDepths.length && braceDepth === expressionDepths[expressionDepths.length - 1]) {
        expressionDepths.pop();
        mode = "template";
        pieces[pieces.length - 1] = i + 1;
      } else {
        braceDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      mode = "line";
      start = i;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      mode = "block";
      start = i;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      mode = ch === "'" ? "single" : "double";
      start = i;
      content = i + 1;
      i += 1;
      continue;
    }
    if (ch === "`") {
      templates.push(i);
      pieces.push(i);
      start = i;
      mode = "template";
      i += 1;
      continue;
    }
    if (ch === "/" && regexCanStart(text2.slice(Math.max(0, i - 40), i))) {
      mode = "regex";
      start = i;
      content = i + 1;
      inClass = false;
      i += 1;
      continue;
    }
    i += 1;
  }
  if (mode === "line" || mode === "block") commentSpans.push({ start, end: n });
  else if (mode === "single" || mode === "double" || mode === "regex") {
    literalSpans.push({ start, end: n });
    literalContent.push({ start: content, end: n });
  } else if (mode === "template") {
    for (const pieceStart of pieces) {
      literalSpans.push({ start: pieceStart, end: n });
      literalContent.push({ start: pieceStart, end: n });
    }
  }
  return {
    comments: maskRanges(text2, commentSpans),
    code: maskRanges(text2, [...commentSpans, ...literalContent]),
    contentMasked: maskRanges(text2, literalContent),
    literals: mergeSpans(literalSpans)
  };
}

// src/pro-tester/analysis/tokenize.ts
function insideSpans(spans, index) {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = low + high >> 1;
    const span = spans[mid];
    if (index < span.start) high = mid - 1;
    else if (index >= span.end) low = mid + 1;
    else return true;
  }
  return false;
}
var SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
];
var PY_SPECIFIER_PATTERNS = [
  // from a.b import x / from .mod import y / from ..pkg import z
  /^[ \t]*from[ \t]+([.\w]+)[ \t]+import\b/gm,
  // import a.b / import a.b as c / import a, b（逗号与 as 在下面拆开）
  /^[ \t]*import[ \t]+([^\n#]+)/gm
];
function pythonSpecifiers(raw) {
  return raw.split(",").map((piece) => piece.trim().split(/\s+as\s+/)[0].trim()).filter((name2) => /^[.\w]+$/.test(name2));
}
function specifiersIn(text2) {
  const { comments, literals } = scanSource(text2);
  const found = /* @__PURE__ */ new Set();
  const collect = (pattern, python) => {
    pattern.lastIndex = 0;
    for (const match of comments.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (insideSpans(literals, index)) continue;
      const raw = match[1];
      if (!raw) continue;
      for (const name2 of python ? pythonSpecifiers(raw) : [raw]) found.add(name2);
    }
  };
  for (const pattern of SPECIFIER_PATTERNS) collect(pattern, false);
  for (const pattern of PY_SPECIFIER_PATTERNS) collect(pattern, true);
  return [...found];
}
var CASE_PATTERNS = [
  /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|todo))?\s*\(/g,
  /^[ \t]*(?:async[ \t]+)?def[ \t]+test[\w$]*\s*\(/gm
];
var ASSERT_PATTERNS = [
  /(?<![.\w$])(?:assert(?:\.[\w$]+)?|expect)\s*\(/g,
  /(?<![\w$])(?:self|cls)\.assert[\w$]*\s*\(/g,
  /^[ \t]*assert[ \t]+(?!\()/gm,
  /(?<![\w$])pytest\.(?:raises|warns|deprecated_call)\s*\(/g,
  /(?<![\w$])(?:np|numpy)\.testing\.assert[\w$]*\s*\(/g
];
var countOf = (text2, patterns) => patterns.reduce((sum, pattern) => {
  pattern.lastIndex = 0;
  return sum + (text2.match(pattern) ?? []).length;
}, 0);
function countCases(code) {
  return countOf(code, CASE_PATTERNS);
}
function countAsserts(code) {
  return countOf(code, ASSERT_PATTERNS);
}
function stripComments(text2) {
  return scanSource(text2).comments;
}
function stripLiterals(text2) {
  return scanSource(text2).contentMasked;
}
function codeMask(text2) {
  return scanSource(text2).code;
}
function lineStarts(text2) {
  const starts = [0];
  for (let index = 0; index < text2.length; index += 1) if (text2[index] === "\n") starts.push(index + 1);
  return starts;
}
function lineAt(starts, index) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = low + high + 1 >> 1;
    if (starts[mid] <= index) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}
function argsSpan(code, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < code.length; index += 1) {
    const char = code[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return { start: openIndex + 1, end: index };
    }
  }
  return { start: openIndex + 1, end: Math.min(code.length, openIndex + 200) };
}

// src/pro-tester/analysis/reads.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { dirname as dirname3, join as join5, resolve as resolve3 } from "node:path";
function readSource(file) {
  try {
    return { ok: true, text: readFileSync3(file, "utf8") };
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : String(error);
    return { ok: false, reason };
  }
}
function resolveModule(fromFile, specifier) {
  if (fromFile.endsWith(".py")) return resolvePythonModule(fromFile, specifier);
  if (!specifier.startsWith(".")) return null;
  const base = resolve3(dirname3(fromFile), specifier);
  const candidates2 = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")];
  return candidates2.find((candidate) => existsSync3(candidate)) ?? null;
}
function ancestorsWithinProject(dir) {
  const out = [];
  let current = dir;
  for (; ; ) {
    out.push(current);
    if (existsSync3(join5(current, ".git"))) return out;
    const parent = dirname3(current);
    if (parent === current) return out;
    current = parent;
  }
}
function resolvePythonModule(fromFile, specifier) {
  const relative6 = specifier.startsWith(".");
  const parts = specifier.replace(/^\.+/, "").split(".").filter(Boolean);
  const bases = relative6 ? [dirname3(fromFile)] : ancestorsWithinProject(dirname3(fromFile));
  for (const base of bases) {
    const stem = parts.length ? join5(base, ...parts) : base;
    for (const candidate of [`${stem}.py`, join5(stem, "__init__.py")]) {
      if (existsSync3(candidate)) return candidate;
    }
  }
  return null;
}
function createSourceAccess() {
  const reads = /* @__PURE__ */ new Map();
  const commentCache = /* @__PURE__ */ new Map();
  const codeCache = /* @__PURE__ */ new Map();
  const specifierCache = /* @__PURE__ */ new Map();
  const depCache = /* @__PURE__ */ new Map();
  const resolveCache = /* @__PURE__ */ new Map();
  const lineCache = /* @__PURE__ */ new Map();
  const failures = /* @__PURE__ */ new Map();
  const read2 = (file) => {
    const known = reads.get(file);
    if (known) return known;
    const result = readSource(file);
    reads.set(file, result);
    if (!result.ok) failures.set(file, result.reason);
    return result;
  };
  const text2 = (file) => {
    const result = read2(file);
    return result.ok ? result.text : "";
  };
  const comments = (file) => {
    const known = commentCache.get(file);
    if (known !== void 0) return known;
    const result = stripComments(text2(file));
    commentCache.set(file, result);
    return result;
  };
  const code = (file) => {
    const known = codeCache.get(file);
    if (known !== void 0) return known;
    const result = codeMask(text2(file));
    codeCache.set(file, result);
    return result;
  };
  const specifiers = (file) => {
    const known = specifierCache.get(file);
    if (known !== void 0) return known;
    const result = specifiersIn(text2(file));
    specifierCache.set(file, result);
    return result;
  };
  const resolveSpecifier = (file, specifier) => {
    const key = `${file}\0${specifier}`;
    const known = resolveCache.get(key);
    if (known !== void 0) return known;
    const result = resolveModule(file, specifier);
    resolveCache.set(key, result);
    return result;
  };
  const relativeDeps = (file) => {
    const known = depCache.get(file);
    if (known !== void 0) return known;
    const result = specifiers(file).map((specifier) => resolveSpecifier(file, specifier)).filter((target) => target !== null);
    depCache.set(file, result);
    return result;
  };
  const startsFor = (file) => {
    const known = lineCache.get(file);
    if (known !== void 0) return known;
    const result = lineStarts(text2(file));
    lineCache.set(file, result);
    return result;
  };
  return {
    read: read2,
    text: text2,
    comments,
    code,
    specifiers,
    relativeDeps,
    resolve: resolveSpecifier,
    lineStarts: startsFor,
    lineOf: (file, index) => lineAt(startsFor(file), index),
    unreadable: () => [...failures.entries()].map(([file, reason]) => ({ file, reason })),
    unreadableOf: (files) => {
      const wanted = new Set(files);
      return [...failures.entries()].filter(([file]) => wanted.has(file)).map(([file, reason]) => ({ file, reason }));
    }
  };
}

// src/pro-tester/analysis/report.ts
function truncatedList(items, empty, max, note) {
  if (!items.length) return empty;
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest <= 0) return shown.join("\n");
  return `${shown.join("\n")}
${note ? note(rest) : `\u2026\uFF08\u8FD8\u6709 ${rest} \u6761\u672A\u5217\u51FA\uFF09`}`;
}
function unreadableLines(source, files, root) {
  return source.unreadableOf(files).map(({ file, reason }) => `\u8BFB\u4E0D\u4E86\uFF0C\u672A\u8BA1\u5165\uFF1A${showPath(root, file)}\uFF1A${reason}`);
}
function withUnreadable(output, lines2) {
  if (!lines2.length) return output;
  return `${output}

\u8FD9\u4E9B\u6587\u4EF6\u8BFB\u4E0D\u4E86\uFF0C\u6CA1\u6709\u8BA1\u5165\u4E0A\u9762\u8FD9\u4EFD\u4E8B\u5B9E\uFF1A
${lines2.join("\n")}`;
}

// src/pro-tester/analysis/facts/deps.ts
var MAX_EDGES = 150;
var MAX_CYCLES = 8;
var MAX_EXTERNAL = 60;
function findCycles(edges) {
  const adjacency = /* @__PURE__ */ new Map();
  for (const edge of edges) adjacency.set(edge.from, [...adjacency.get(edge.from) ?? [], edge.to]);
  const state = /* @__PURE__ */ new Map();
  const stack = [];
  const cycles = [];
  const visit = (node) => {
    if (cycles.length >= MAX_CYCLES) return;
    state.set(node, "visiting");
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) {
      if (cycles.length >= MAX_CYCLES) break;
      if (state.get(next) === "visiting") {
        const start = stack.indexOf(next);
        cycles.push([...stack.slice(start), next]);
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, "done");
  };
  for (const node of adjacency.keys()) if (!state.has(node)) visit(node);
  return cycles;
}
var depsFacts = {
  id: "deps",
  label: "\u4F9D\u8D56\u65B9\u5411\uFF1Aimport \u8FB9\u3001\u8DE8\u76EE\u5F55\u8FB9\u3001\u73AF\u3001\u5916\u90E8\u5305",
  async collect(scope, source = createSourceAccess()) {
    const inScope = new Set(scope.files);
    const edges = [];
    const seen = /* @__PURE__ */ new Set();
    const external = /* @__PURE__ */ new Map();
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      for (const specifier of source.specifiers(file)) {
        if (!specifier.startsWith(".")) {
          external.set(specifier, (external.get(specifier) ?? /* @__PURE__ */ new Set()).add(showPath(scope.root, file)));
          continue;
        }
        const target = source.resolve(file, specifier);
        if (!target) continue;
        const key = `${file}\0${target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ from: file, to: target });
      }
    }
    const shown = edges.slice(0, MAX_EDGES);
    const edgeLines = shown.map((edge) => `${showPath(scope.root, edge.from)} \u2192 ${showPath(scope.root, edge.to)}${inScope.has(edge.to) ? "" : "   # \u76EE\u6807\u5728\u8303\u56F4\u5916"}`);
    if (edges.length > shown.length) edgeLines.push(`\uFF08\u53EA\u5217\u4E86\u524D ${MAX_EDGES} \u6761\uFF0C\u8303\u56F4\u5185\u5171 ${edges.length} \u6761 import \u8FB9\uFF09`);
    const crossDir = /* @__PURE__ */ new Map();
    for (const edge of edges) {
      if (!inScope.has(edge.to)) continue;
      const fromDir = dirname4(showPath(scope.root, edge.from));
      const toDir = dirname4(showPath(scope.root, edge.to));
      crossDir.set(`${fromDir} \u2192 ${toDir}`, (crossDir.get(`${fromDir} \u2192 ${toDir}`) ?? 0) + 1);
    }
    const cycles = findCycles(edges);
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const noEdges = unreadable.length ? "\uFF08\u8BFB\u5F97\u5230\u7684\u6587\u4EF6\u91CC\u6CA1\u6709\u89E3\u6790\u51FA\u4EFB\u4F55 import \u8FB9\uFF1B\u4E0B\u9762\u5217\u51FA\u7684\u6587\u4EF6\u6CA1\u6709\u8BA1\u5165\uFF09" : "\uFF08\u8303\u56F4\u5185\u6CA1\u6709\u89E3\u6790\u51FA\u4EFB\u4F55 import \u8FB9\uFF09";
    return [
      {
        command: "pro-tester:facts/deps\uFF08import \u8FB9\uFF1B\u8303\u56F4\u5185\u6587\u4EF6\u4E4B\u95F4\u7684\u8FB9 + \u6307\u5411\u8303\u56F4\u5916\u7684\u8FB9\uFF09",
        output: withUnreadable(edgeLines.length ? edgeLines.join("\n") : noEdges, unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deps\uFF08\u76EE\u5F55\u4E4B\u95F4\u7684\u8FB9\u4E0E\u6761\u6570\uFF09",
        output: withUnreadable(crossDir.size ? [...crossDir.entries()].sort((left, right) => right[1] - left[1]).map(([pair, count]) => `${pair} \xD7 ${count}`).join("\n") : "\uFF08\u6CA1\u6709\u8DE8\u76EE\u5F55\u7684\u8FB9\uFF09", unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deps\uFF08\u73AF\uFF0C\u6DF1\u5EA6\u4F18\u5148\u627E\u56DE\u8FB9\uFF09",
        output: withUnreadable(cycles.length ? cycles.map((cycle) => cycle.map((file) => showPath(scope.root, file)).join(" \u2192 ")).join("\n") : "\u6CA1\u6709\u73AF", unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deps\uFF08\u5916\u90E8\u5305\uFF09",
        output: withUnreadable(
          external.size ? [...external.entries()].sort((left, right) => right[1].size - left[1].size).slice(0, MAX_EXTERNAL).map(([name2, files]) => `${name2} \u2190 ${files.size} \u4E2A\u6587\u4EF6`).concat(external.size > MAX_EXTERNAL ? [`\uFF08\u53EA\u5217\u4E86\u524D ${MAX_EXTERNAL} \u4E2A\uFF0C\u5171 ${external.size} \u4E2A\u5916\u90E8\u5305\uFF09`] : []).join("\n") : "\uFF08\u6CA1\u6709\u5916\u90E8\u5305\u4F9D\u8D56\uFF09",
          unreadable
        ),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/deletion.ts
var EXPORT_PATTERNS = [
  [/^export\s+abstract\s+class\s+([A-Za-z_$][\w$]*)/gm, "class"],
  [/^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm, "function"],
  [/^export\s+class\s+([A-Za-z_$][\w$]*)/gm, "class"],
  [/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm, "const"],
  [/^export\s+interface\s+([A-Za-z_$][\w$]*)/gm, "interface"],
  [/^export\s+type\s+([A-Za-z_$][\w$]*)/gm, "type"],
  [/^export\s+enum\s+([A-Za-z_$][\w$]*)/gm, "enum"]
];
function exportedSymbols(source, file) {
  const code = source.code(file);
  const found = /* @__PURE__ */ new Map();
  for (const [pattern, kind] of EXPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of code.matchAll(pattern)) {
      const name2 = match[1];
      if (found.has(name2)) continue;
      found.set(name2, { name: name2, kind, line: source.lineOf(file, match.index ?? 0) });
    }
  }
  for (const match of code.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const piece of match[1].split(",")) {
      const name2 = piece.trim().split(/\s+as\s+/).pop()?.trim() ?? "";
      if (!/^[A-Za-z_$][\w$]*$/.test(name2) || found.has(name2)) continue;
      found.set(name2, { name: name2, kind: "re-export", line: source.lineOf(file, match.index ?? 0) });
    }
  }
  return [...found.values()].sort((left, right) => left.line - right.line);
}
function referenceIndex(files, source, names) {
  const index = /* @__PURE__ */ new Map();
  if (!names.size) return index;
  for (const file of files) {
    for (const match of source.code(file).matchAll(/[A-Za-z_$][\w$]*/g)) {
      const name2 = match[0];
      if (!names.has(name2)) continue;
      const hits = index.get(name2) ?? [];
      const last = hits[hits.length - 1];
      if (last && last.file === file) last.count += 1;
      else hits.push({ file, count: 1, line: source.lineOf(file, match.index ?? 0) });
      index.set(name2, hits);
    }
  }
  return index;
}
function reachableFrom(entries, source) {
  const seen = /* @__PURE__ */ new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !file) continue;
    seen.add(file);
    queue.push(...source.relativeDeps(file));
  }
  return seen;
}
function componentsOf(files, source) {
  const wanted = new Set(files);
  const parent = /* @__PURE__ */ new Map();
  const find = (node) => {
    let current = node;
    while (parent.get(current) !== current) current = parent.get(current);
    return current;
  };
  const union = (left, right) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(a, b);
  };
  for (const file of files) parent.set(file, file);
  for (const file of files) for (const dep of source.relativeDeps(file)) if (wanted.has(dep)) union(file, dep);
  const groups = /* @__PURE__ */ new Map();
  for (const file of files) {
    const root = find(file);
    groups.set(root, [...groups.get(root) ?? [], file]);
  }
  return [...groups.values()].map((group) => group.sort()).sort((left, right) => right.length - left.length || left[0].localeCompare(right[0]));
}
function mentionsIn(files, source, name2, perFile = 3) {
  if (!/^[\w$.-]+$/.test(name2)) return [];
  const pattern = new RegExp(`(?<![\\w$])${name2.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`, "g");
  const hits = [];
  for (const file of files) {
    const text2 = source.read(file);
    if (!text2.ok) continue;
    const lines2 = [];
    for (const match of text2.text.matchAll(pattern)) {
      lines2.push(source.lineOf(file, match.index ?? 0));
      if (lines2.length >= perFile) break;
    }
    if (lines2.length) hits.push(`${file}\0${lines2.join(",")}`);
  }
  return hits;
}
function implementorsOf(files, source, names) {
  const out = /* @__PURE__ */ new Map();
  for (const file of files) {
    const code = source.code(file);
    for (const match of code.matchAll(/(?:implements|extends)\s+([A-Za-z_$][\w$]*)/g)) {
      const name2 = match[1];
      if (!names.has(name2)) continue;
      const hits = out.get(name2) ?? [];
      const last = hits[hits.length - 1];
      if (last && last.file === file) last.count += 1;
      else hits.push({ file, count: 1, line: source.lineOf(file, match.index ?? 0) });
      out.set(name2, hits);
    }
  }
  return out;
}

// src/pro-tester/analysis/residue.ts
var MARKER = /\b(TODO|FIXME|XXX|HACK)\b|@deprecated\b|\b(?:deprecated|legacy)\b|废弃|遗留|过时/;
var CODE_SHAPE = /(?:^|[^.\w])(?:const|let|var|function|class|if|else|for|while|switch|return|throw|import|export|await|async|try|catch|new)\b|[A-Za-z_$][\w$.]*\s*\([^)]*\)\s*[;{]?\s*$|\)\s*[;{]\s*$|=>/;
function commentPayload(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith("//")) return trimmed.slice(2).trim();
  if (trimmed.startsWith("*")) return trimmed.replace(/^\*+/, "").trim();
  return null;
}
function markersIn(raw, limit = 40) {
  const text2 = stripLiterals(raw);
  const found = [];
  for (const [index, line] of text2.split("\n").entries()) {
    const payload = commentPayload(line);
    if (!payload) continue;
    const match = MARKER.exec(payload);
    if (!match) continue;
    found.push({ line: index + 1, keyword: match[0], text: payload.slice(0, 120) });
    if (found.length >= limit) break;
  }
  return found;
}
function commentedCodeIn(raw, limit = 20) {
  const lines2 = stripLiterals(raw).split("\n");
  const found = [];
  let inBlock = false;
  for (const [index, line] of lines2.entries()) {
    if (!inBlock && line.includes("/*")) inBlock = true;
    const payload = commentPayload(line);
    if (inBlock && line.includes("*/")) inBlock = false;
    if (!payload || payload.length < 8) continue;
    if (!CODE_SHAPE.test(payload)) continue;
    found.push({ line: index + 1, text: payload.slice(0, 120) });
    if (found.length >= limit) break;
  }
  return found;
}
function barrelOf(raw) {
  const lines2 = stripComments(raw).split("\n").map((line) => line.trim()).filter(Boolean);
  if (!lines2.length) return null;
  const reExport = /^export\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"];?$/;
  const targets = [];
  for (const line of lines2) {
    const match = reExport.exec(line);
    if (!match) return null;
    targets.push(match[1]);
  }
  return targets.join("\u3001");
}
function commentOnly(raw) {
  return !/[A-Za-z_$0-9]/.test(codeMask(raw));
}

// src/pro-tester/analysis/entries.ts
import { existsSync as existsSync4 } from "node:fs";
import { join as join6, resolve as resolve4 } from "node:path";
var NOT_STATIC_NOTE = '\u8D70\u4E0D\u5230 \u2260 \u53EF\u4EE5\u5220\uFF1A\u63D2\u4EF6/\u5DE5\u5177\u6309\u540D\u5B57\u52A0\u8F7D\u3001prompt \u4E0E\u6587\u6863\u91CC\u7684\u8DEF\u5F84\u5B57\u7B26\u4E32\u3001\u914D\u7F6E\u9879\u3001\u5BBF\u4E3B\u7EA6\u5B9A\u3001shell \u811A\u672C\u4E92\u8C03\u90FD\u4E0D\u5728 import \u56FE\u91CC\uFF08\u4E0B\u9762\u90A3\u4EFD"\u540D\u5B57\u6709\u6CA1\u6709\u5728\u522B\u5904\u51FA\u73B0"\u5C31\u662F\u67E5\u8FD9\u4E2A\uFF09\u3002';
function readPackage(repoRoot, source) {
  const file = source.read(join6(repoRoot, "package.json"));
  if (!file.ok) return null;
  try {
    const parsed = JSON.parse(file.text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function sourceOf(output, repoRoot) {
  const clean = output.replace(/^\.\//, "");
  const candidates2 = [
    clean.replace(/\.js$/, ".ts"),
    clean.replace(/\.js$/, ".tsx"),
    clean.replace(/^lib\//, "src/").replace(/\.js$/, ".ts"),
    clean.replace(/^lib\//, "src/").replace(/\.js$/, ".tsx"),
    clean.replace(/^dist\//, "src/").replace(/\.js$/, ".ts"),
    clean.replace(/^lib\//, "src/")
  ];
  for (const candidate of candidates2) if (candidate !== clean && existsSync4(resolve4(repoRoot, candidate))) return resolve4(repoRoot, candidate);
  return resolve4(repoRoot, clean);
}
function exportStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) exportStrings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) exportStrings(item, out);
  return out;
}
function scriptTargets(repoRoot, scripts) {
  const out = [];
  for (const [name2, raw] of Object.entries(scripts)) {
    if (typeof raw !== "string") continue;
    for (const token of raw.split(/[\s&|;]+/)) {
      const clean = token.replace(/^["']|["']$/g, "");
      if (!clean || clean.startsWith("-") || clean.includes("*") || !/\.\w+$/.test(clean)) continue;
      const full = resolve4(repoRoot, clean);
      if (existsSync4(full)) out.push({ file: full, why: `package.json scripts.${name2}\uFF08${raw}\uFF09` });
    }
  }
  return out;
}
function bundleEntries(repoRoot, source) {
  const entries = [];
  for (const config of ["build.mjs", "esbuild.config.mjs", "esbuild.mjs", "build.js"]) {
    const file = source.read(join6(repoRoot, config));
    if (!file.ok) continue;
    const block = /entryPoints:\s*\[([^\]]*)\][\s\S]*?outfile:\s*['"]([^'"]+)['"]/g;
    for (const match of file.text.matchAll(block)) {
      for (const raw of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
        const entry = resolve4(repoRoot, raw[1]);
        if (existsSync4(entry)) entries.push({ output: match[2], source: entry });
      }
    }
  }
  if (entries.length) return entries;
  const pkg = readPackage(repoRoot, source);
  if (!pkg) return entries;
  const outputs = [pkg.main, ...exportStrings(pkg.exports)].filter((value) => typeof value === "string");
  for (const output of outputs) {
    const sourceFile = sourceOf(output, repoRoot);
    if (existsSync4(sourceFile)) entries.push({ output: output.replace(/^\.\//, ""), source: sourceFile });
  }
  return entries;
}
var CONVENTION_FILES = [
  ["main.py", "Python \u60EF\u4F8B main.py"],
  ["app.py", "Python \u60EF\u4F8B app.py"],
  ["manage.py", "Python \u60EF\u4F8B manage.py"],
  ["src/main.py", "Python \u60EF\u4F8B src/main.py"],
  ["src/index.ts", "\u515C\u5E95\uFF1Asrc/index.ts"],
  ["src/index.tsx", "\u515C\u5E95\uFF1Asrc/index.tsx"],
  ["index.ts", "\u515C\u5E95\uFF1Aindex.ts"]
];
var CONVENTION_DIRS = [
  ["bin", "\u60EF\u4F8B\u76EE\u5F55 bin/\uFF08\u53EF\u6267\u884C\u811A\u672C\uFF09"],
  ["scripts", "\u60EF\u4F8B\u76EE\u5F55 scripts/\uFF08\u4ED3\u5E93\u811A\u672C\uFF09"]
];
function runtimeEntries(repoRoot, source) {
  return runtimeEntriesAll(repoRoot, source).graph;
}
function entriesOf(repoRoot, source) {
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (file, why) => {
    if (seen.has(file)) return;
    seen.add(file);
    found.push({ file, why });
  };
  const pkg = readPackage(repoRoot, source);
  if (pkg) {
    for (const key of ["main", "module", "types"]) {
      const value = pkg[key];
      if (typeof value === "string") push(sourceOf(value, repoRoot), `package.json ${key}\uFF08${value}\uFF09`);
    }
    for (const value of exportStrings(pkg.exports)) push(sourceOf(value, repoRoot), `package.json exports\uFF08${value}\uFF09`);
    const bin = pkg.bin;
    const bins = typeof bin === "string" ? [bin] : bin && typeof bin === "object" ? Object.values(bin) : [];
    for (const value of bins) if (typeof value === "string") push(sourceOf(value, repoRoot), `package.json bin\uFF08${value}\uFF09`);
    if (pkg.scripts && typeof pkg.scripts === "object") for (const entry of scriptTargets(repoRoot, pkg.scripts)) push(entry.file, entry.why);
  }
  for (const entry of bundleEntries(repoRoot, source)) push(entry.source, `\u6784\u5EFA\u914D\u7F6E\u7684 entryPoints\uFF08\u4EA7\u7269 ${entry.output}\uFF09`);
  for (const [name2, why] of CONVENTION_FILES) {
    const full = resolve4(repoRoot, name2);
    if (existsSync4(full)) push(full, why);
  }
  for (const [dir, why] of CONVENTION_DIRS) for (const file of listAllFilesUnder(resolve4(repoRoot, dir), 60)) push(file, why);
  return found;
}
function runtimeEntriesAll(repoRoot, source) {
  const all = entriesOf(repoRoot, source);
  return { graph: all.filter((entry) => isSourceFile(entry.file)), assets: all.filter((entry) => !isSourceFile(entry.file)) };
}

// src/pro-tester/analysis/facts/deletable.ts
var MAX_ROWS = 40;
var MAX_CLUSTERS = 12;
var MAX_MENTIONS = 10;
var linesOf = (source, file) => source.text(file).split("\n").length;
var deletableFacts = {
  id: "deletable",
  label: "\u53EF\u5220\u51CF\uFF1A\u8FD0\u884C\u671F\u5165\u53E3\u3001\u4ECE\u5165\u53E3\u8D70\u4E0D\u5230\u7684\u6E90\u6587\u4EF6\uFF08\u542B\u81EA\u6210\u4E00\u5708\u7684\u7C07\uFF09\u3001\u540D\u5B57\u5728\u522B\u5904\u51FA\u73B0\u3001\u5BFC\u51FA\u7B26\u53F7\u7684\u5F15\u7528\u9762\u3001\u5355\u5B9E\u73B0\u8005\u7684\u62BD\u8C61\u3001\u6B8B\u7559\u75D5\u8FF9",
  async collect(scope, source = createSourceAccess()) {
    const repoFiles = listFilesUnder(scope.repoRoot);
    const sources = repoFiles.filter((file) => !isTestPath(file));
    const tests = repoFiles.filter((file) => isTestPath(file));
    const scopeSet = new Set(scope.files);
    const inScope = (file) => scopeSet.has(file) ? "\uFF3B\u672C\u6B21\u8303\u56F4\u5185\uFF3D" : "";
    const show = (file) => `${inScope(file)}${showPath(scope.root, file)}`;
    const entries = runtimeEntries(scope.repoRoot, source);
    const graphEntries = entries.map((entry) => entry.file).filter((file) => isSourceFile(file));
    const fromEntries = reachableFrom(graphEntries, source);
    const fromTests = reachableFrom(tests, source);
    const lost = sources.filter((file) => !fromEntries.has(file)).sort((left, right) => Number(scopeSet.has(right)) - Number(scopeSet.has(left)) || left.localeCompare(right));
    const onlyTests = lost.filter((file) => fromTests.has(file));
    const nobody = lost.filter((file) => !fromTests.has(file));
    const clusters = componentsOf(nobody, source).sort(
      (left, right) => Number(right.some((file) => scopeSet.has(file))) - Number(left.some((file) => scopeSet.has(file))) || right.length - left.length
    );
    const unreachable = new Set(nobody);
    const symbols = sources.flatMap((file) => exportedSymbols(source, file).map((symbol) => ({ ...symbol, file }))).sort((left, right) => Number(scopeSet.has(right.file)) - Number(scopeSet.has(left.file)) || left.file.localeCompare(right.file) || left.line - right.line);
    const names = new Set(symbols.map((symbol) => symbol.name));
    const index = referenceIndex(repoFiles, source, names);
    const implemented = implementorsOf(repoFiles, source, names);
    const entryFiles = new Set(entries.map((entry) => entry.file));
    const classify = (symbol) => {
      const hits = index.get(symbol.name) ?? [];
      const total = hits.reduce((sum, hit) => sum + hit.count, 0) - 1;
      const details = (list) => list.map((hit) => `${showPath(scope.root, hit.file)}:${hit.line}`).join("\u3001");
      if (total <= 0) return { kind: "\u5168\u4ED3\u6CA1\u6709\u4EFB\u4F55\u5F15\u7528", detail: "\uFF08\u53EA\u5728\u58F0\u660E\u5904\u51FA\u73B0\u8FC7\uFF09" };
      if (hits.every((hit) => hit.file === symbol.file)) return { kind: "\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528", detail: `\u672C\u6587\u4EF6 ${total} \u5904` };
      if (hits.every((hit) => hit.file === symbol.file || isTestPath(hit.file))) return { kind: "\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528", detail: details(hits.filter((hit) => hit.file !== symbol.file)) };
      if (hits.every((hit) => hit.file === symbol.file || unreachable.has(hit.file))) return { kind: "\u53EA\u88AB\u8D70\u4E0D\u5230\u7684\u6587\u4EF6\u5F15\u7528", detail: details(hits.filter((hit) => hit.file !== symbol.file)) };
      return total === 1 ? { kind: "\u53EA\u6709\u4E00\u5904\u5F15\u7528\uFF08\u8F6C\u53D1/\u5305\u88C5\u7684\u5F62\u72B6\uFF09", detail: details(hits.filter((hit) => hit.file !== symbol.file)) } : null;
    };
    const verdicts = symbols.map((symbol) => ({ symbol, verdict: classify(symbol) }));
    const entrySurface = verdicts.filter((row) => row.verdict?.kind === "\u5168\u4ED3\u6CA1\u6709\u4EFB\u4F55\u5F15\u7528" && entryFiles.has(row.symbol.file)).length;
    const declared = new Set(symbols.filter((symbol) => symbol.kind !== "re-export").map((symbol) => symbol.name));
    const RANK = {
      "\u5168\u4ED3\u6CA1\u6709\u4EFB\u4F55\u5F15\u7528": 0,
      "\u53EA\u88AB\u8D70\u4E0D\u5230\u7684\u6587\u4EF6\u5F15\u7528": 1,
      "\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528": 2,
      "\u53EA\u6709\u4E00\u5904\u5F15\u7528\uFF08\u8F6C\u53D1/\u5305\u88C5\u7684\u5F62\u72B6\uFF09": 3,
      "\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528": 4
    };
    const selfOnlyOutOfScope = verdicts.filter((row) => row.verdict?.kind === "\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528" && !scopeSet.has(row.symbol.file)).length;
    const refRows = verdicts.filter((row) => row.verdict !== null && !(row.verdict.kind === "\u5168\u4ED3\u6CA1\u6709\u4EFB\u4F55\u5F15\u7528" && entryFiles.has(row.symbol.file))).filter((row) => !(row.symbol.kind === "re-export" && declared.has(row.symbol.name))).filter((row) => !(row.verdict.kind === "\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528" && scopeSet.size > 0 && !scopeSet.has(row.symbol.file))).sort((left, right) => Number(scopeSet.has(right.symbol.file)) - Number(scopeSet.has(left.symbol.file)) || (RANK[left.verdict.kind] ?? 9) - (RANK[right.verdict.kind] ?? 9) || left.symbol.file.localeCompare(right.symbol.file) || left.symbol.line - right.symbol.line);
    const singleImpl = symbols.filter((symbol) => symbol.kind === "interface" || symbol.kind === "type" || symbol.kind === "class").map((symbol) => ({ symbol, users: (implemented.get(symbol.name) ?? []).filter((hit) => hit.file !== symbol.file) })).filter((row) => row.users.length === 1 && row.users[0].count === 1 && !isTestPath(row.users[0].file));
    const elsewhere = listAllFilesUnder(scope.repoRoot).filter((file) => !isSourceFile(file) || true);
    const mentionRows = [];
    for (const file of nobody.slice(0, MAX_MENTIONS)) {
      const base = showPath(scope.repoRoot, file).replace(/\.[^.]+$/, "");
      const hits = mentionsIn(elsewhere.filter((other) => other !== file), source, base.split("/").pop());
      if (hits.length) mentionRows.push(`${show(file)} \u2190 \u540D\u5B57\u300C${base.split("/").pop()}\u300D\u8FD8\u51FA\u73B0\u5728\uFF1A${hits.map((hit) => hit.replace("\0", ":")).join("\u3001")}`);
    }
    for (const { symbol } of refRows.filter((row) => row.verdict.kind === "\u5168\u4ED3\u6CA1\u6709\u4EFB\u4F55\u5F15\u7528").slice(0, MAX_MENTIONS)) {
      const hits = mentionsIn(elsewhere.filter((other) => other !== symbol.file), source, symbol.name);
      if (hits.length) mentionRows.push(`${symbol.name}\uFF08${show(symbol.file)}:${symbol.line}\uFF09\u2190 \u8FD8\u51FA\u73B0\u5728\uFF1A${hits.map((hit) => hit.replace("\0", ":")).join("\u3001")}`);
    }
    const scopeSources = (scopeSet.size ? scope.files : sources).filter((file) => isSourceFile(file) && !isTestPath(file));
    const markerRows = scopeSources.flatMap((file) => {
      const raw = source.text(file);
      return markersIn(raw).map((marker) => `${show(file)}:${marker.line} ${marker.keyword}\uFF1A${marker.text}`).concat(commentedCodeIn(raw).map((hit) => `${show(file)}:${hit.line} \u88AB\u6CE8\u91CA\u6389\u7684\u4EE3\u7801\uFF1A${hit.text}`));
    });
    const barrelRows = scopeSources.filter((file) => barrelOf(source.text(file))).map((file) => `${show(file)} \u2192 ${barrelOf(source.text(file))}`);
    const shellRows = scopeSources.filter((file) => commentOnly(source.text(file))).map((file) => `${show(file)}\uFF08${linesOf(source, file)} \u884C\uFF0C\u4EE3\u7801\u91CC\u4E00\u4E2A\u6807\u8BC6\u7B26\u90FD\u6CA1\u6709\uFF09`);
    const unreadable = unreadableLines(source, [.../* @__PURE__ */ new Set([...scopeSources, ...sources])], scope.root);
    return [
      {
        command: "pro-tester:facts/deletable\uFF08\u8FD0\u884C\u671F\u5165\u53E3\uFF1A\u6BCF\u4E2A\u5165\u53E3\u51ED\u4EC0\u4E48\u7B97\u5165\u53E3\uFF09",
        output: withUnreadable(
          entries.length ? entries.map((entry) => `${showPath(scope.root, entry.file)}  \u2190 ${entry.why}`).join("\n") : '\uFF08\u6CA1\u6709\u8BC6\u522B\u51FA\u8FD0\u884C\u671F\u5165\u53E3\uFF1A\u6CA1\u6709 package.json\u3001\u6CA1\u6709\u6784\u5EFA\u914D\u7F6E\uFF0C\u4E5F\u6CA1\u6709 bin/ \u4E0E\u60EF\u4F8B\u5165\u53E3\u2014\u2014"\u8D70\u4E0D\u5230"\u5728\u8FD9\u53F0\u673A\u5668\u4E0A\u6CA1\u6709\u610F\u4E49\uFF0C\u522B\u62FF\u5B83\u5F53\u7ED3\u8BBA\uFF09',
          unreadable
        ),
        exitCode: 0
      },
      {
        command: `pro-tester:facts/deletable\uFF08\u4ECE\u8FD0\u884C\u671F\u5165\u53E3\u8D70\u4E0D\u5230\u7684\u6E90\u6587\u4EF6\uFF1A\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528\u7684 / \u8C01\u90FD\u6CA1\u5F15\u7528\u7684\u6309\u7C07\u5206\u7EC4\uFF09`,
        output: withUnreadable(
          [
            `\u5165\u53E3 ${graphEntries.length} \u4E2A\uFF1B\u4ED3\u5E93\u6E90\u6587\u4EF6 ${sources.length} \u4E2A\uFF1B\u8D70\u4E0D\u5230 ${lost.length} \u4E2A\u3002`,
            "",
            onlyTests.length ? `**\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528**\uFF08\u8FD0\u884C\u671F\u5165\u53E3\u5230\u4E0D\u4E86\u3001\u6D4B\u8BD5 import \u5F97\u5230\uFF09${onlyTests.length} \u4E2A\uFF1A
${truncatedList(onlyTests.map(show), "", MAX_ROWS)}` : "**\u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528**\uFF1A\u6CA1\u6709\uFF08\u6BCF\u4E2A\u8D70\u4E0D\u5230\u7684\u6587\u4EF6\u8FDE\u6D4B\u8BD5\u4E5F\u6CA1\u78B0\uFF0C\u89C1\u4E0B\uFF09\u3002",
            "",
            nobody.length ? `**\u8C01\u90FD\u6CA1\u5F15\u7528**${nobody.length} \u4E2A\uFF0C\u6309\u4E92\u76F8 import \u7684\u7C07\u5206\u7EC4\uFF08\u540C\u4E00\u7C07\u4E92\u76F8\u5F15\u7528 = \u81EA\u6210\u4E00\u5708\uFF09\uFF1A
${truncatedList(
              clusters.slice(0, MAX_CLUSTERS).map((group) => {
                const lines2 = group.reduce((sum, file) => sum + linesOf(source, file), 0);
                const shape = group.length > 1 ? "\u81EA\u6210\u4E00\u5708" : "\u5B64\u7ACB\u6587\u4EF6";
                return `\u7C07\uFF08${group.length} \u4E2A\u6587\u4EF6 / \u7EA6 ${lines2} \u884C / ${shape}\uFF09\uFF1A${group.map(show).join(" \u2192 ")}`;
              }),
              "",
              MAX_CLUSTERS,
              (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u4E2A\u7C07\u672A\u5217\u51FA\uFF09`
            )}` : "**\u8C01\u90FD\u6CA1\u5F15\u7528**\uFF1A\u6CA1\u6709\u3002",
            "",
            NOT_STATIC_NOTE
          ].join("\n"),
          unreadable
        ),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deletable\uFF08\u4E0A\u9762\u90A3\u6279\u7684\u540D\u5B57\u5728\u522B\u5904\u51FA\u73B0\u8FC7\u5417\uFF1A\u52A8\u6001\u5F15\u7528 / \u914D\u7F6E / \u6587\u6863 / \u811A\u672C\uFF09",
        output: withUnreadable(
          mentionRows.length ? `${truncatedList(mentionRows, "", MAX_ROWS)}

\u547D\u4E2D\u5C31\u610F\u5473\u7740**\u6709\u9759\u6001\u56FE\u5916\u7684\u5F15\u7528\u53EF\u80FD**\uFF1A\u62FF\u5B83\u5F53"\u53EF\u4EE5\u5220"\u4E4B\u524D\u5148\u770B\u8FD9\u51E0\u5904\uFF08\u4E0A\u9762\u8FD9\u4E9B\u547D\u4E2D\u91CC\uFF0C\u6E90\u7801\u6587\u4EF6\u91CC\u7684\u547D\u4E2D\u662F\u5B57\u7B26\u4E32/\u6CE8\u91CA\uFF0C\u975E\u6E90\u7801\u6587\u4EF6\u662F\u914D\u7F6E\u6216\u6587\u6863\uFF09\u3002` : "\u6CA1\u6709\u547D\u4E2D\uFF1A\u4E0A\u9762\u90A3\u6279\u7684\u540D\u5B57\u5728\u4ED3\u5E93\u7684\u5176\u5B83\u6587\u4EF6\u91CC\uFF08\u542B\u914D\u7F6E\u3001\u6587\u6863\u3001\u811A\u672C\uFF09\u6CA1\u6709\u518D\u51FA\u73B0\u8FC7\u3002",
          unreadable
        ),
        exitCode: 0
      },
      {
        command: `pro-tester:facts/deletable\uFF08\u5BFC\u51FA\u7B26\u53F7\u7684\u5F15\u7528\u9762\uFF1A\u53EA\u5728\u4EE3\u7801\u4E0A\u6570\uFF0C\u5B57\u7B26\u4E32/\u6CE8\u91CA/\u914D\u7F6E\u4E0D\u7B97\uFF1B\u8303\u56F4\u5185 ${symbols.filter((symbol) => scopeSet.has(symbol.file)).length} \u4E2A / \u4ED3\u5E93\u5171 ${symbols.length} \u4E2A\u5BFC\u51FA\uFF1B\u5165\u53E3\u6587\u4EF6\u7684\u516C\u5F00\u5BFC\u51FA ${entrySurface} \u4E2A\u6CA1\u4EBA\u5F15\u7528\u5C5E\u6B63\u5E38\uFF0C\u672A\u5217\u51FA\u4E14\u4E0D\u95EE${selfOnlyOutOfScope ? `\uFF1B\u8303\u56F4\u5916"\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528"\u7684\u5BFC\u51FA ${selfOnlyOutOfScope} \u4E2A\u4E5F\u672A\u5217\u51FA` : ""}\uFF09`,
        output: withUnreadable(
          refRows.length ? truncatedList(
            refRows.slice(0, MAX_ROWS).map(({ symbol, verdict }) => `${verdict.kind.padEnd(14, " ")} ${show(symbol.file)}:${symbol.line} ${symbol.name}\uFF08${symbol.kind}\uFF09\u2190 ${verdict.detail}`),
            "",
            MAX_ROWS,
            (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u4E2A\u672A\u5217\u51FA\uFF09`
          ) : `\uFF08\u6CA1\u6709"\u6CA1\u4EBA\u5F15\u7528 / \u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528 / \u53EA\u88AB\u6D4B\u8BD5\u5F15\u7528 / \u53EA\u88AB\u8D70\u4E0D\u5230\u7684\u6587\u4EF6\u5F15\u7528 / \u53EA\u6709\u4E00\u5904\u5F15\u7528"\u7684\u5BFC\u51FA\u7B26\u53F7${selfOnlyOutOfScope ? `\uFF1B\u53E6\u6709 ${selfOnlyOutOfScope} \u4E2A"\u53EA\u88AB\u672C\u6587\u4EF6\u5F15\u7528"\u7684\u5BFC\u51FA\u5728\u672C\u6B21\u8303\u56F4\u4E4B\u5916\uFF0C\u5168\u4ED3\u8303\u56F4\u91CC\u90A3\u7C7B\u4E0D\u62A5` : ""}\uFF09`,
          unreadable
        ),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deletable\uFF08\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005\u7684\u62BD\u8C61\uFF1Aimplements/extends \u53EA\u51FA\u73B0\u4E00\u5904\uFF09",
        output: withUnreadable(
          singleImpl.length ? truncatedList(
            singleImpl.map(({ symbol, users }) => {
              const user = users[0];
              return `${show(symbol.file)}:${symbol.line} ${symbol.name}\uFF08${symbol.kind}\uFF09\u2190 \u5B9E\u73B0\u8005\u53EA\u6709 ${showPath(scope.root, user.file)}:${user.line}\uFF08\u6D4B\u8BD5\u91CC\u6CA1\u6709\u522B\u7684\u5B9E\u73B0\u8005\u2014\u2014\u662F\u63A5\u7F1D\u8FD8\u662F\u591A\u4F59\u7684\u95F4\u63A5\u5C42\uFF0C\u8981\u95EE\uFF09`;
            }),
            "",
            MAX_ROWS,
            (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u4E2A\u672A\u5217\u51FA\uFF09`
          ) : '\uFF08\u8303\u56F4\u5185\u6CA1\u6709"\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005\u3001\u6D4B\u8BD5\u91CC\u4E5F\u6CA1\u6709\u66FF\u8EAB"\u7684\u62BD\u8C61\uFF09',
          unreadable
        ),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/deletable\uFF08\u6B8B\u7559\u75D5\u8FF9\uFF1A\u6807\u8BB0 / \u88AB\u6CE8\u91CA\u6389\u7684\u4EE3\u7801 / \u7EAF\u8F6C\u53D1\u6587\u4EF6 / \u53EA\u5269\u6CE8\u91CA\u7684\u7A7A\u58F3\uFF09",
        output: withUnreadable(
          [
            `\u6807\u8BB0\uFF08TODO / FIXME / XXX / HACK / @deprecated / \u9057\u7559 / \u5E9F\u5F03 / \u8FC7\u65F6\uFF09\u4E0E\u88AB\u6CE8\u91CA\u6389\u7684\u4EE3\u7801 ${markerRows.length} \u5904\uFF1A
${truncatedList(markerRows, "\uFF08\u6CA1\u6709\uFF09", MAX_ROWS, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u5904\u672A\u5217\u51FA\uFF09`)}`,
            "",
            "",
            `\u7EAF\u8F6C\u53D1\u6587\u4EF6\uFF08\u53EA\u6709 re-export\uFF09${barrelRows.length} \u4E2A\uFF1A
${truncatedList(barrelRows, "\uFF08\u6CA1\u6709\uFF09", MAX_ROWS)}`,
            "",
            `\u53EA\u5269\u6CE8\u91CA/\u7A7A\u767D\u7684\u6587\u4EF6 ${shellRows.length} \u4E2A\uFF1A
${truncatedList(shellRows, "\uFF08\u6CA1\u6709\uFF09", MAX_ROWS)}`
          ].join("\n"),
          unreadable
        ),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/facts/logs.ts
var MAX_LINES = 40;
var LEVELS = "trace|debug|info|warn|error|log";
var LOG_CALL = new RegExp(
  [
    `(?<![.\\w$])(?:console|diag|logger|log|sharedLog|ctx\\.logger|this\\.logger|this\\.log|deps\\.logger|deps\\.log|[A-Za-z_$][\\w$]*[Ll]ogger)(?:\\s*\\?\\.)?\\s*\\.\\s*(?:${LEVELS})\\s*\\(`,
    `(?<![.\\w$])(?:deps\\.log|logRpc|sharedLog|this\\.log|log)(?:\\s*\\?\\.)?\\s*\\(`
  ].join("|"),
  "g"
);
var IO_CALL = /\b(readFile|readFileSync|writeFile|writeFileSync|fetch|request|execFile|execFileSync|spawn|connect|listen|query|transaction)\s*\(/;
var HAS_SIGNAL = /\b(?:console|logger|diag|log|sharedLog|logRpc)\b|\bthrow\b|\breject\b|\bemit\b|reportError|rethrow/i;
var levelOf = (call) => /(trace|debug|info|warn|error)\b/.exec(call)?.[1] ?? "log";
function isFixedText(args) {
  const trimmed = args.trim().replace(/,\s*$/, "");
  if (!trimmed) return false;
  let depth = 0;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (char === "," && depth === 0) return false;
  }
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === "'" || first === '"') && last === first && trimmed.length >= 2) return !trimmed.slice(1, -1).includes(first);
  if (first === "`" && last === "`" && trimmed.length >= 2) return !trimmed.includes("${");
  return false;
}
function catchBlock(code, start) {
  const open = code.indexOf("{", start);
  if (open === -1) return { body: code.slice(start, start + 400), open: start, close: start };
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    const char = code[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { body: code.slice(open, index + 1), open, close: index };
    }
  }
  return { body: code.slice(open, open + 400), open, close: Math.min(code.length - 1, open + 400) };
}
var logFacts = {
  id: "logs",
  label: "\u65E5\u5FD7\u4E0E\u6392\u67E5\u94FE\u8DEF\uFF1A\u8C03\u7528\u70B9\u4E0E\u7EA7\u522B\u3001\u9759\u9ED8\u7684 catch\u3001\u53EA\u6709\u56FA\u5B9A\u6587\u6848\u7684\u65E5\u5FD7\u3001\u6709 IO \u5374\u96F6\u65E5\u5FD7\u7684\u6587\u4EF6",
  async collect(scope, source = createSourceAccess()) {
    const silent = [];
    const fixedText = [];
    const ioWithoutLog = [];
    const levelCount = /* @__PURE__ */ new Map();
    const fileCounts = /* @__PURE__ */ new Map();
    let total = 0;
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const code = source.code(file);
      if (!code.trim()) continue;
      const raw = source.text(file);
      const name2 = showPath(scope.root, file);
      let own = 0;
      LOG_CALL.lastIndex = 0;
      for (const match of code.matchAll(LOG_CALL)) {
        const level = levelOf(match[0]);
        levelCount.set(level, (levelCount.get(level) ?? 0) + 1);
        own += 1;
        total += 1;
        const span = argsSpan(code, match.index + match[0].length - 1);
        const args = raw.slice(span.start, span.end);
        if (isFixedText(args)) fixedText.push(`${name2}:${source.lineOf(file, match.index)}: ${match[0].trim()}\uFF08\u53EA\u6709\u56FA\u5B9A\u6587\u6848\uFF09`);
      }
      if (own) fileCounts.set(name2, own);
      for (const match of code.matchAll(/(?<![.\w$])catch\b/g)) {
        const { body, open } = catchBlock(code, match.index + match[0].length);
        if (HAS_SIGNAL.test(body)) continue;
        silent.push(`${name2}:${source.lineOf(file, match.index)}: catch \u91CC\u65E2\u6CA1\u6709\u65E5\u5FD7\u4E5F\u6CA1\u6709\u629B\u51FA\uFF08\u5757\u4ECE\u7B2C ${source.lineOf(file, open)} \u884C\u5F00\u59CB\uFF09`);
      }
      if (!own && IO_CALL.test(code)) ioWithoutLog.push(name2);
    }
    const levels = [...levelCount.entries()].sort((left, right) => right[1] - left[1]).map(([level, count]) => `${level}=${count}`);
    const top = [...fileCounts.entries()].sort((left, right) => right[1] - left[1]).map(([file, count]) => `${file}  ${count} \u6761`);
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const callsOutput = [
      `\u65E5\u5FD7\u8C03\u7528\u70B9\u5171 ${total} \u6761`,
      `\u7EA7\u522B\u5206\u5E03\uFF1A${levels.length ? levels.join(" \xB7 ") : "\uFF08\u8303\u56F4\u5185\u4E00\u6761\u65E5\u5FD7\u90FD\u6CA1\u6709\uFF09"}`,
      ...top.length ? ["", `\u6253\u4E86\u65E5\u5FD7\u7684\u6587\u4EF6\uFF08\u5171 ${top.length} \u4E2A\uFF09\uFF1A`, truncatedList(top, "", MAX_LINES, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u4E2A\u6587\u4EF6\u672A\u5217\u51FA\uFF09`)] : []
    ].join("\n");
    const silentOutput = silent.length ? `\u5171 ${silent.length} \u6761\u9759\u9ED8 catch
${truncatedList(silent, "", MAX_LINES)}` : "\uFF08\u6CA1\u6709\u9759\u9ED8\u7684 catch\uFF1A\u9519\u8BEF\u8DEF\u5F84\u8981\u4E48\u6709\u65E5\u5FD7\uFF0C\u8981\u4E48\u7EE7\u7EED\u5F80\u4E0A\u629B\uFF09";
    const fixedOutput = fixedText.length ? `\u5171 ${fixedText.length} \u6761\u53EA\u6709\u56FA\u5B9A\u6587\u6848
${truncatedList(fixedText, "", MAX_LINES)}` : "\uFF08\u6BCF\u6761\u65E5\u5FD7\u90FD\u5E26\u4E86\u53D8\u91CF\u6216\u9519\u8BEF\u5BF9\u8C61\uFF0C\u6216\u6CA1\u6709\u65E5\u5FD7\uFF09";
    const ioOutput = ioWithoutLog.length ? `\u5171 ${ioWithoutLog.length} \u4E2A\u6587\u4EF6\u6709 IO/\u7F51\u7EDC/\u5B50\u8FDB\u7A0B\u5374\u4E00\u6761\u65E5\u5FD7\u90FD\u6CA1\u6709
${truncatedList(ioWithoutLog, "", MAX_LINES)}` : "\uFF08\u505A IO \u7684\u6587\u4EF6\u90FD\u6709\u65E5\u5FD7\uFF0C\u6216\u8303\u56F4\u91CC\u6CA1\u6709\u505A IO \u7684\u6587\u4EF6\uFF09";
    return [
      {
        command: "pro-tester:facts/logs\uFF08\u65E5\u5FD7\u8C03\u7528\u70B9\uFF1A\u6761\u6570\u4E0E\u7EA7\u522B\u5206\u5E03\uFF1B\u6587\u4EF6 \u2192 \u6761\u6570\uFF09",
        output: withUnreadable(callsOutput, unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/logs\uFF08\u9759\u9ED8\u7684\u9519\u8BEF\u8DEF\u5F84\uFF1Acatch \u91CC\u6CA1\u6709\u65E5\u5FD7\u4E5F\u6CA1\u6709\u629B\u51FA\uFF09",
        output: silentOutput,
        exitCode: 0
      },
      {
        command: "pro-tester:facts/logs\uFF08\u53EA\u6709\u56FA\u5B9A\u6587\u6848\u7684\u65E5\u5FD7\uFF1A\u6CA1\u6709\u53D8\u91CF\u6216\u9519\u8BEF\u5BF9\u8C61\uFF09",
        output: fixedOutput,
        exitCode: 0
      },
      {
        command: "pro-tester:facts/logs\uFF08\u6709 IO / \u7F51\u7EDC / \u5B50\u8FDB\u7A0B\u5374\u4E00\u6761\u65E5\u5FD7\u90FD\u6CA1\u6709\u7684\u6587\u4EF6\uFF09",
        output: withUnreadable(ioOutput, unreadable),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/facts/duplicates.ts
import { createHash } from "node:crypto";
var MIN_MAP_KEYS = 4;
var MAX_GROUPS = 20;
var CLONE_WINDOW = 6;
var MIN_CLONE_SIGNIFICANT = 4;
var MAX_CLONES = 20;
var ENTRY = /'?([A-Za-z_$][\w$-]*)'?\s*:\s*('[^']*'|"[^"]*"|`[^`]*`|\d+(?:\.\d+)?|true\b|false\b|null\b|undefined\b|[A-Za-z_$][\w$]*)/g;
var EXPORTED = /^export\s+(?:const|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
var LITERAL_WORDS = /* @__PURE__ */ new Set(["true", "false", "null", "undefined"]);
function objectRanges(code, starts) {
  const ranges = [];
  const stack = [];
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index];
    if (char === "{") stack.push(index);
    else if (char === "}") {
      const start = stack.pop();
      if (start !== void 0) ranges.push({ start, end: index + 1, line: lineAt(starts, start) });
    }
  }
  return ranges;
}
function mapBlocks(file, raw, code, starts) {
  const ranges = objectRanges(code, starts);
  const blocks = [];
  for (const range of ranges) {
    const children = ranges.filter((child) => child.start > range.start && child.end < range.end).sort((left, right) => left.start - right.start);
    const intervals = [];
    let cursor = range.start;
    for (const child of children) {
      if (child.start > cursor) intervals.push({ from: cursor, to: child.start });
      cursor = Math.max(cursor, child.end);
    }
    if (cursor < range.end) intervals.push({ from: cursor, to: range.end });
    const keys = /* @__PURE__ */ new Set();
    for (const interval of intervals) {
      for (const match of raw.slice(interval.from, interval.to).matchAll(ENTRY)) {
        const value = match[2];
        const identifier = /^[A-Za-z_$][\w$]*$/.test(value) && !LITERAL_WORDS.has(value);
        if (identifier) {
          const at = raw.lastIndexOf("\n", interval.from + match.index) + 1;
          const until = raw.indexOf("\n", interval.from + match.index);
          const line = raw.slice(at, until === -1 ? raw.length : until);
          if (/;\s*$/.test(line)) continue;
        }
        keys.add(match[1]);
      }
    }
    if (keys.size >= MIN_MAP_KEYS) blocks.push({ file, line: range.line, keys: [...keys].sort() });
  }
  return blocks;
}
var normalizeLine = (line) => line.replace(/\s+/g, " ").replace(/['"`]/g, "'").trim();
var significantLine = (line) => line.length > 2 && !/^[)}\];,]*$/.test(line);
function statementClones(files) {
  const windows = /* @__PURE__ */ new Map();
  for (const { file, lines: lines2 } of files) {
    for (let index = 0; index + CLONE_WINDOW <= lines2.length; index += 1) {
      const window = lines2.slice(index, index + CLONE_WINDOW);
      if (!window[0].length) continue;
      if (window.filter(significantLine).length < MIN_CLONE_SIGNIFICANT) continue;
      const signature = window.join("\n");
      windows.set(signature, [...windows.get(signature) ?? [], { file, line: index + 1 }]);
    }
  }
  const groups = [...windows.entries()].map(([signature, locations]) => ({ lines: signature.split("\n"), locations: [...locations].sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line) })).filter(({ locations }) => new Set(locations.map((location) => location.file)).size > 1).sort((left, right) => {
    const production = (group) => group.locations.filter((location) => !isTestPath(location.file)).length;
    const files2 = new Set(right.locations.map((location) => location.file)).size - new Set(left.locations.map((location) => location.file)).size;
    if (production(right) - production(left)) return production(right) - production(left);
    if (files2) return files2;
    return `${left.locations[0].file}:${left.locations[0].line}`.localeCompare(`${right.locations[0].file}:${right.locations[0].line}`);
  });
  const covered = /* @__PURE__ */ new Map();
  const isCovered = (location) => (covered.get(location.file) ?? []).some((range) => location.line >= range.start && location.line < range.end);
  const claim = (location) => {
    const ranges = covered.get(location.file) ?? [];
    const range = ranges.find((item) => location.line >= item.start && location.line < item.end);
    if (range) range.end = Math.max(range.end, location.line + CLONE_WINDOW);
    else ranges.push({ start: location.line, end: location.line + CLONE_WINDOW });
    covered.set(location.file, ranges);
  };
  const clones = [];
  for (const group of groups) {
    if (group.locations.every(isCovered)) {
      for (const location of group.locations) claim(location);
      continue;
    }
    clones.push({ label: group.lines.find(significantLine) ?? group.lines[0], lines: group.lines, locations: group.locations });
    for (const location of group.locations) claim(location);
  }
  return clones;
}
var duplicateFacts = {
  id: "duplicates",
  label: "\u91CD\u590D\uFF1A\u5185\u5BB9\u76F8\u540C\u7684\u6587\u4EF6\u3001\u952E\u96C6\u5408\u76F8\u540C\u7684\u5BF9\u8C61\u5B57\u9762\u91CF\u3001\u91CD\u540D\u5BFC\u51FA\u3001\u8BED\u53E5\u7EA7\u514B\u9686\uFF08\u8FDE\u7EED 6 \u884C\u3001\u22654 \u884C\u6709\u5185\u5BB9\uFF09",
  async collect(scope, source = createSourceAccess()) {
    if (!scope.files.length) return [];
    const texts = /* @__PURE__ */ new Map();
    for (const file of scope.files) {
      const result = source.read(file);
      if (result.ok) texts.set(file, { raw: result.text, comments: source.comments(file), code: source.code(file), starts: source.lineStarts(file) });
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const byHash = /* @__PURE__ */ new Map();
    for (const [file, entry] of texts) {
      const hash = createHash("sha1").update(entry.raw).digest("hex");
      byHash.set(hash, [...byHash.get(hash) ?? [], file]);
    }
    const identical = [...byHash.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);
    const byKeys = /* @__PURE__ */ new Map();
    for (const [file, entry] of texts) {
      for (const block of mapBlocks(file, entry.raw, entry.code, entry.starts)) {
        const signature = block.keys.join(",");
        byKeys.set(signature, [...byKeys.get(signature) ?? [], block]);
      }
    }
    const sameMaps = [...byKeys.values()].filter((group) => group.length > 1).slice(0, MAX_GROUPS);
    const byExport = /* @__PURE__ */ new Map();
    for (const [file, entry] of texts) {
      for (const match of entry.comments.matchAll(EXPORTED)) byExport.set(match[1], [...byExport.get(match[1]) ?? [], file]);
    }
    const sameExports = [...byExport.entries()].filter(([, files]) => files.length > 1).slice(0, MAX_GROUPS);
    const clones = statementClones([...texts].map(([file, entry]) => ({ file, lines: entry.comments.split("\n").map(normalizeLine) })));
    return [
      {
        command: "pro-tester:facts/duplicates\uFF08sha1 \u76F8\u540C\u7684\u6587\u4EF6\uFF09",
        output: withUnreadable(identical.length ? identical.map((group) => group.map((file) => showPath(scope.root, file)).join("  =  ")).join("\n") : "\u6CA1\u6709\u5185\u5BB9\u5B8C\u5168\u76F8\u540C\u7684\u6587\u4EF6", unreadable),
        exitCode: 0
      },
      {
        command: `pro-tester:facts/duplicates\uFF08\u952E\u96C6\u5408\u76F8\u540C\u7684\u5BF9\u8C61\u5B57\u9762\u91CF\uFF0C\u81F3\u5C11 ${MIN_MAP_KEYS} \u4E2A\u952E\uFF1B\u503C\u8986\u76D6\u5B57\u7B26\u4E32/\u6570\u5B57/\u5E03\u5C14/null/\u6807\u8BC6\u7B26\uFF0C\u884C\u5C3E\u5E26\u5206\u53F7\u7684\u7C7B\u578B\u6CE8\u89E3\u884C\u9664\u5916\uFF09`,
        output: withUnreadable(
          sameMaps.length ? sameMaps.map((group) => `[${group[0].keys.join(", ")}]
  ${group.map((block) => `${showPath(scope.root, block.file)}:${block.line}`).join("\n  ")}`).join("\n") : "\u6CA1\u6709\u952E\u96C6\u5408\u76F8\u540C\u7684\u5BF9\u8C61\u5B57\u9762\u91CF\uFF08\u8986\u76D6\u8303\u56F4\u89C1\u547D\u4EE4\u91CC\u7684\u8BF4\u660E\uFF1B\u9010\u5B57\u76F8\u540C\u7684\u8BED\u53E5\u5757\u53E6\u89C1\u4E0B\u4E00\u6761\uFF09",
          unreadable
        ),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/duplicates\uFF08\u91CD\u540D\u7684\u5BFC\u51FA\u7B26\u53F7\uFF1B\u8FD9\u4EFD\u53EA\u67E5\u5BFC\u51FA\u540D\uFF0C\u9010\u5B57\u76F8\u540C\u7684\u8BED\u53E5\u5757\u89C1\u4E0B\u4E00\u6761\uFF09",
        output: withUnreadable(sameExports.length ? sameExports.map(([name2, files]) => `${name2}: ${files.map((file) => showPath(scope.root, file)).join(", ")}`).join("\n") : "\u6CA1\u6709\u91CD\u540D\u7684\u5BFC\u51FA", unreadable),
        exitCode: 0
      },
      {
        command: `pro-tester:facts/duplicates\uFF08\u8BED\u53E5\u7EA7\u514B\u9686\uFF1A\u8FDE\u7EED ${CLONE_WINDOW} \u884C\u5F52\u4E00\u5316\uFF08\u7A7A\u767D/\u5F15\u53F7\u7EDF\u4E00\uFF09\u540E\u76F8\u540C\u3001\u5176\u4E2D\u81F3\u5C11 ${MIN_CLONE_SIGNIFICANT} \u884C\u6709\u5185\u5BB9\uFF0C\u51FA\u73B0\u5728\u4E0D\u6B62\u4E00\u4E2A\u6587\u4EF6\u91CC\uFF09`,
        output: withUnreadable(
          clones.length ? truncatedList(
            clones.map((clone) => `[${clone.label}]
  ${clone.locations.map((location) => `${showPath(scope.root, location.file)}:${location.line}`).join("\n  ")}`),
            "",
            MAX_CLONES,
            (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u7EC4\u672A\u5217\u51FA\uFF09`
          ) : `\u6CA1\u6709\u8DE8\u6587\u4EF6\u7684\u8FDE\u7EED\u884C\u5757\u514B\u9686\uFF08\u53EA\u67E5\u8FDE\u7EED ${CLONE_WINDOW} \u884C\u3001\u2265${MIN_CLONE_SIGNIFICANT} \u884C\u6709\u5185\u5BB9\u7684\u9010\u5B57\u91CD\u590D\uFF1B\u952E\u96C6\u5408\u76F8\u540C\u7684\u5BF9\u8C61\u5B57\u9762\u91CF\u89C1\u4E0A\u4E00\u6761\uFF09`,
          unreadable
        ),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/facts/patterns.ts
var MAX_LINES2 = 60;
var COMPARED_FIELD = /([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\??\.\s*(kind|type|status|state|mode|role|stage|action|category|level)\b\s*(?:===|!==|==|!=)/g;
var SWITCHED_FIELD = /switch\s*\(\s*([^()]{1,80}?)\s*\)/g;
var DECLARATION = /export\s+(?:interface|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g;
var REALIZATIONS = [
  /\bclass\s+[A-Za-z_$][\w$]*\s+implements\s+([A-Za-z_$][\w$]*)/g,
  /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+([A-Za-z_$][\w$]*)/g,
  /(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*:\s*([A-Za-z_$][\w$]*)\s*=\s*(?:\{|\()/g
];
var MUTABLE_TOP_LEVEL = /^(?:export\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/gm;
var PERSISTENCE = /(writeFileAtomic|writeFileSync|writeFile|readFileSync|readFile|mkdtempSync|mkdirSync)\s*\(|(join)\s*\(\s*(homedir|os\.homedir)\s*\(\s*\)|process\.env\.MESH_/g;
var countOf2 = (text2, pattern) => [...text2.matchAll(pattern)].map((match) => (match[1] ?? match[2] ?? "").trim()).filter(Boolean);
var patternFacts = {
  id: "patterns",
  label: "\u804C\u8D23\u4E0E\u534F\u4F5C\uFF1A\u62BD\u8C61/\u5B9E\u73B0\u3001\u6761\u4EF6\u5206\u6D3E\u70ED\u70B9\uFF08\u751F\u4EA7\u4E0E\u6D4B\u8BD5\u5206\u5F00\uFF09\u3001\u6A21\u5757\u7EA7\u53EF\u53D8\u72B6\u6001\u3001\u5165\u5EA6\u4E0E\u53CC\u5411\u4F9D\u8D56",
  async collect(scope, source = createSourceAccess()) {
    const inScope = new Set(scope.files);
    const read2 = (file) => source.comments(file);
    const name2 = (file) => showPath(scope.root, file);
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const edges = [];
    for (const file of scope.files) for (const target of source.relativeDeps(file)) if (inScope.has(target)) edges.push({ from: file, to: target });
    const importers = /* @__PURE__ */ new Map();
    for (const edge of edges) importers.set(edge.to, (importers.get(edge.to) ?? /* @__PURE__ */ new Set()).add(edge.from));
    const declarations = /* @__PURE__ */ new Map();
    for (const file of scope.files) for (const declared of countOf2(read2(file), DECLARATION)) declarations.set(declared, name2(file));
    const realizations = /* @__PURE__ */ new Map();
    for (const file of scope.files) {
      for (const pattern of REALIZATIONS) {
        for (const target of countOf2(read2(file), pattern)) realizations.set(target, [...realizations.get(target) ?? [], name2(file)]);
      }
    }
    const withImpls = [...declarations.entries()].map(([declared, where]) => ({ declared, where, impls: [...new Set(realizations.get(declared) ?? [])] })).filter((entry) => entry.impls.length > 0).map((entry) => `${entry.declared}\uFF08${entry.where}\uFF09\u2190 ${entry.impls.length} \u4E2A\u5B9E\u73B0\uFF1A${entry.impls.slice(0, 6).join("\u3001")}`);
    const withoutImpls = [...declarations.entries()].filter(([declared]) => (realizations.get(declared) ?? []).length === 0).map(([declared]) => declared);
    const dispatch2 = /* @__PURE__ */ new Map();
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const text2 = read2(file);
      const hit = /* @__PURE__ */ new Map();
      for (const match of text2.matchAll(COMPARED_FIELD)) {
        const key = `${match[1]}.${match[2]}`;
        hit.set(key, (hit.get(key) ?? 0) + 1);
      }
      for (const match of text2.matchAll(SWITCHED_FIELD)) {
        const expr = match[1].trim();
        if (!/^[A-Za-z_$][\w$?.[\]'"]*$/.test(expr)) continue;
        hit.set(expr, (hit.get(expr) ?? 0) + 1);
      }
      if (!hit.size) continue;
      const production = !isTestPath(file);
      for (const [key, count] of hit) {
        const perKey = dispatch2.get(key) ?? { production: /* @__PURE__ */ new Map(), tests: /* @__PURE__ */ new Map() };
        (production ? perKey.production : perKey.tests).set(name2(file), count);
        dispatch2.set(key, perKey);
      }
    }
    const sum = (counts) => [...counts.values()].reduce((total, count) => total + count, 0);
    const hotSpots = [...dispatch2.entries()].filter(([, hit]) => hit.production.size + hit.tests.size >= 3).sort((left, right) => right[1].production.size - left[1].production.size || sum(right[1].production) - sum(left[1].production) || right[1].tests.size - left[1].tests.size).map(([field, hit]) => {
      const shown = [...hit.production.keys()].slice(0, 6).join("\u3001");
      const testHits = sum(hit.tests);
      const note = testHits ? `\uFF08\u53E6\u6709 ${testHits} \u5904\u6765\u81EA\u6D4B\u8BD5\u4E0E\u5939\u5177\uFF09` : "";
      return `${field} \u2190 ${hit.production.size} \u4E2A\u751F\u4EA7\u6587\u4EF6 / ${sum(hit.production)} \u5904${note}${shown ? `\uFF1A${shown}` : ""}`;
    });
    const mutable = scope.files.flatMap((file) => countOf2(read2(file), MUTABLE_TOP_LEVEL).map((symbol) => `${name2(file)}: ${symbol}\uFF08\u88AB ${importers.get(file)?.size ?? 0} \u4E2A\u6587\u4EF6 import\uFF09`)).slice(0, MAX_LINES2);
    const persistence = [];
    for (const file of scope.files) {
      const lines2 = read2(file).split("\n");
      lines2.forEach((line, index) => {
        if (!line.match(PERSISTENCE)) return;
        if (persistence.length < MAX_LINES2) persistence.push(`${name2(file)}:${index + 1}: ${line.trim().slice(0, 140)}`);
      });
    }
    const topInDegree = [...importers.entries()].sort((left, right) => right[1].size - left[1].size).slice(0, 8).map(([file, from]) => `${name2(file)} \u2190 ${from.size} \u4E2A\u6587\u4EF6 import`);
    const pairs = new Set(edges.map((edge) => `${edge.from}\0${edge.to}`));
    const mutual = [...pairs].filter((pair) => pairs.has(pair.split("\0").reverse().join("\0"))).map((pair) => pair.split("\0")).filter(([from, to]) => from < to).map(([from, to]) => `${name2(from)} \u2194 ${name2(to)}`);
    return [
      {
        command: "pro-tester:facts/patterns\uFF08\u62BD\u8C61\u4E0E\u5B9E\u73B0\uFF1A\u6709\u51E0\u4E2A\u5B9E\u73B0\uFF1B\u53EA\u6709\u58F0\u660E\u7684\u5355\u72EC\u6570\uFF09",
        output: withUnreadable(
          declarations.size ? [
            ...withImpls.length ? withImpls.slice(0, MAX_LINES2) : ["\u6709\u5B9E\u73B0\u7684\u62BD\u8C61\uFF1A\u6CA1\u6709"],
            "",
            `\u53EA\u6709\u58F0\u660E\u3001\u8303\u56F4\u5185\u6CA1\u6709\u4EFB\u4F55\u5B9E\u73B0\u7684\u62BD\u8C61\uFF1A${withoutImpls.length} \u4E2A${withoutImpls.length ? `\uFF08${withoutImpls.slice(0, 20).join("\u3001")}${withoutImpls.length > 20 ? " \u2026" : ""}\uFF09` : ""}`
          ].join("\n") : "\uFF08\u8303\u56F4\u5185\u6CA1\u6709 export interface / abstract class\uFF09",
          unreadable
        ),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/patterns\uFF08\u6761\u4EF6\u5206\u6D3E\u70ED\u70B9\uFF1A\u5224\u522B\u5B57\u6BB5 \u2190 \u51E0\u4E2A**\u751F\u4EA7**\u6587\u4EF6\u5224\u8FC7\u5B83\uFF1B\u6D4B\u8BD5\u4E0E\u5939\u5177\u5355\u5217\uFF09",
        output: withUnreadable(hotSpots.length ? hotSpots.slice(0, MAX_LINES2).join("\n") : "\uFF08\u6CA1\u6709\u5728 3 \u4E2A\u4EE5\u4E0A\u6587\u4EF6\u91CC\u53CD\u590D\u88AB\u5224\u7684\u5224\u522B\u5B57\u6BB5\uFF09", unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/patterns\uFF08\u6A21\u5757\u7EA7\u53EF\u53D8\u72B6\u6001\uFF1A\u9876\u5C42 let/var \u4E0E\u53EF\u53D8\u5BB9\u5668\uFF09",
        output: withUnreadable(mutable.length ? mutable.join("\n") : "\uFF08\u8303\u56F4\u5185\u6CA1\u6709\u6A21\u5757\u7EA7\u53EF\u53D8\u72B6\u6001\uFF09", unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/patterns\uFF08\u6301\u4E45\u5316\u4E0E\u8BFB\u5199\u70B9\uFF1A\u8C01\u5728\u5199\u3001\u5199\u5230\u54EA\uFF1B\u72B6\u6001\u6839\u7684\u62FC\u6CD5\uFF09",
        output: withUnreadable(persistence.length ? persistence.join("\n") : "\uFF08\u8303\u56F4\u5185\u6CA1\u6709\u843D\u76D8/\u8BFB\u76D8\u8C03\u7528\uFF0C\u4E5F\u6CA1\u6709\u6A21\u5757\u7EA7\u7F13\u5B58\uFF09", unreadable),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/patterns\uFF08\u534F\u4F5C\u5F62\u72B6\uFF1A\u88AB import \u6700\u591A\u7684\u6A21\u5757 + \u53CC\u5411\u4F9D\u8D56\uFF09",
        output: withUnreadable([`\u5165\u5EA6\uFF08\u88AB\u6700\u591A\u6587\u4EF6 import\uFF09\uFF1A`, ...topInDegree, "", mutual.length ? `\u53CC\u5411\u4F9D\u8D56\uFF08\u534F\u4F5C\u73AF\uFF09\uFF1A${mutual.join("\u3001")}` : "\u53CC\u5411\u4F9D\u8D56\uFF1A\u6CA1\u6709"].join("\n"), unreadable),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/facts/contracts.ts
import { existsSync as existsSync5, readFileSync as readFileSync4 } from "node:fs";
import { join as join7 } from "node:path";
var MAX_LINES3 = 25;
var SCHEMA_FILE = /\.(?:schema\.json|proto|graphql|openapi\.ya?ml|thrift)$/i;
var SCHEMA_CODE = /\b(?:z\.object|Type\.Object|TypeBox|jsonSchema|rpcMessageSchema|apiSchema|messageSchema|createSchema)\b/g;
var DEPRECATED = /@deprecated|deprecated\s*[:=]\s*true|DEPRECATED/g;
var VERSION_CONST = /\b(?:VERSION|PLUGIN_VERSION|APP_VERSION|SCHEMA_VERSION|FORMAT_VERSION)\b\s*[:=]\s*['"]?([\w.\-+]+)['"]?/g;
function exportStrings2(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object") for (const child of Object.values(value)) exportStrings2(child, out);
  return out;
}
function rangeVerdict(range, installed) {
  const trimmed = range.trim();
  if (trimmed === "*" || trimmed === "" || trimmed.startsWith("file:") || trimmed.startsWith("link:")) return "\u8DF3\u8FC7\uFF08\u4E0D\u662F semver \u8303\u56F4\uFF09";
  const nums = (text2) => (text2.match(/\d+/g) ?? []).map(Number);
  const [major = 0, minor = 0, patch = 0] = nums(installed);
  const lower = /\d+\.\d+\.\d+/.exec(trimmed.replace(/^[~^>=<\s]+/, ""));
  if (lower) {
    const [lMajor = 0, lMinor = 0, lPatch = 0] = nums(lower[0]);
    if (major < lMajor || major === lMajor && (minor < lMinor || minor === lMinor && patch < lPatch)) return `**\u5B9E\u88C5\u4F4E\u4E8E\u4E0B\u9650**\uFF08${installed} \u4E0D\u6EE1\u8DB3 ${trimmed}\uFF09`;
  }
  const upper = /<\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(trimmed);
  if (upper) {
    const uMajor = Number(upper[1]);
    const uMinor = upper[2] === void 0 ? void 0 : Number(upper[2]);
    if (major > uMajor || major === uMajor && uMinor !== void 0 && minor >= uMinor) return `**\u5B9E\u88C5\u8D85\u51FA\u4E0A\u9650**\uFF08${installed} \u4E0D\u6EE1\u8DB3 ${trimmed}\uFF09`;
  }
  return "\u8986\u76D6\uFF08\u4FDD\u5B88\u5224\u65AD\uFF09";
}
var contractFacts = {
  id: "contracts",
  label: "\u5BF9\u5916\u5951\u7EA6\uFF1A\u5305\u7684\u5BF9\u5916\u9762\uFF08\u5165\u53E3/\u53D1\u5E03\u5185\u5BB9/\u7248\u672C\u8303\u56F4/\u7248\u672C\u53F7\uFF09\u3001\u516C\u5F00\u5BFC\u51FA\u9762\u3001\u534F\u8BAE\u4E0E\u5E8F\u5217\u5316\u5B9A\u4E49\u70B9\u3001\u5F03\u7528\u6807\u8BB0\u4E0E\u7248\u672C\u526F\u672C",
  async collect(scope, source = createSourceAccess()) {
    const facts = [];
    const manifestPath = join7(scope.repoRoot, "package.json");
    let manifest = null;
    try {
      const parsed = JSON.parse(readFileSync4(manifestPath, "utf8"));
      manifest = parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      manifest = null;
    }
    if (!manifest) {
      facts.push({ command: `cat ${showPath(scope.root, manifestPath)}`, output: "\u8BFB\u4E0D\u5230 package.json\uFF08\u6216\u4E0D\u662F\u5408\u6CD5 JSON\uFF09\uFF1A\u5BF9\u5916\u9762\u8FD9\u4E00\u8282\u6CA1\u6CD5\u5224\u2014\u2014\u5148\u786E\u8BA4\u8303\u56F4\u6839\u662F\u4E0D\u662F\u90A3\u4E2A\u5305\u7684\u6839\u3002", exitCode: 1 });
    } else {
      const entries = ["main", "module", "types", "browser"].flatMap((key) => typeof manifest[key] === "string" ? [`${key}: ${manifest[key]}`] : []);
      const exported = exportStrings2(manifest.exports);
      const files = Array.isArray(manifest.files) ? manifest.files.filter((item) => typeof item === "string") : [];
      const missingFiles = files.filter((entry) => !existsSync5(join7(scope.repoRoot, entry)));
      facts.push({
        command: `\u8BFB ${showPath(scope.root, manifestPath)}\uFF1A\u5BF9\u5916\u9762\uFF08\u5165\u53E3 / exports / files / \u7248\u672C\uFF09`,
        output: [
          `name: ${String(manifest.name ?? "(\u6CA1\u6709)")}  version: ${String(manifest.version ?? "(\u6CA1\u6709)")}`,
          `\u5165\u53E3\uFF1A${entries.length ? entries.join("\u3001") : "\uFF08\u6CA1\u6709 main/module/types\uFF09"}`,
          `exports\uFF1A${exported.length ? exported.join("\u3001") : "**\u6CA1\u6709 exports \u5B57\u6BB5 \u2192 \u6240\u6709\u6587\u4EF6\u90FD\u662F\u4E8B\u5B9E\u4E0A\u7684\u516C\u5F00\u9762**\uFF08\u522B\u4EBA\u53EF\u4EE5 import \u4EFB\u4F55\u8DEF\u5F84\uFF0C\u6539\u6587\u4EF6\u540D\u5C31\u662F\u7834\u574F\u6027\u53D8\u66F4\uFF09"}`,
          `\u53D1\u5E03\u5185\u5BB9 files\uFF1A${files.length ? files.join("\u3001") : "\uFF08\u6CA1\u6709 files \u5B57\u6BB5 \u2192 \u9ED8\u8BA4\u53D1\u5E03\u5168\u90E8\uFF0C\u5305\u62EC\u6D4B\u8BD5\u4E0E\u4EA7\u7269\uFF09"}`,
          ...missingFiles.length ? [`**files \u91CC\u8FD9\u4E9B\u8DEF\u5F84\u5728\u78C1\u76D8\u4E0A\u4E0D\u5B58\u5728**\uFF1A${missingFiles.join("\u3001")}\uFF08\u53D1\u51FA\u53BB\u7684\u5305\u91CC\u4E0D\u4F1A\u6709\uFF09`] : []
        ].join("\n"),
        exitCode: 0
      });
      const ranges = [];
      for (const field of ["peerDependencies", "dependencies", "devDependencies"]) {
        const deps = manifest[field];
        if (!deps || typeof deps !== "object") continue;
        for (const [name2, range] of Object.entries(deps)) {
          if (typeof range !== "string") continue;
          const installedPath = join7(scope.repoRoot, "node_modules", name2, "package.json");
          let installed;
          try {
            installed = JSON.parse(readFileSync4(installedPath, "utf8")).version;
          } catch {
            installed = void 0;
          }
          if (field === "peerDependencies") {
            ranges.push(`${name2}: \u58F0\u660E ${range}${installed ? ` / \u5B9E\u88C5 ${installed} \u2192 ${rangeVerdict(range, installed)}` : " / \u73AF\u5883\u91CC\u6CA1\u88C5\uFF08\u89E3\u6790\u7531\u6D88\u8D39\u8005\u8D1F\u8D23\uFF09"}`);
          } else if (installed && rangeVerdict(range, installed).includes("**")) {
            ranges.push(`${name2}: \u58F0\u660E ${range} / \u5B9E\u88C5 ${installed} \u2192 ${rangeVerdict(range, installed)}`);
          }
        }
      }
      const engines = manifest.engines && typeof manifest.engines === "object" ? JSON.stringify(manifest.engines) : "(\u6CA1\u6709 engines)";
      facts.push({
        command: "\u5BF9\u4E00\u904D\u7248\u672C\u8303\u56F4\u4E0E\u5B9E\u88C5\u7248\u672C\uFF08\u5728\u73AF\u5883\u91CC\u88C5\u4E0D\u88C5\u5F97\u4E0A\uFF1AERESOLVE \u7684\u5F62\u72B6\uFF09",
        output: [truncatedList(ranges, "\uFF08\u6CA1\u6709\u58F0\u660E\u4EFB\u4F55\u4F9D\u8D56\u8303\u56F4\uFF09", MAX_LINES3, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u6761\u672A\u5217\u51FA\uFF09`), "", `engines: ${engines}`, "\u5224\u636E\u662F\u547D\u4EE4\uFF1A`npm install --dry-run` \u7684\u975E\u96F6\u9000\u51FA\u4E0E\u90A3\u6BB5 ERESOLVE \u6587\u672C\u2014\u2014\u8303\u56F4\u4E0E\u5B9E\u88C5\u51B2\u7A81\u65F6\uFF0C\u4ED3\u5E93\u81EA\u5DF1\u7684\u6D4B\u8BD5\u5F80\u5F80\u8FD8\u662F\u5168\u7EFF\u7684\u3002"].join("\n"),
        exitCode: 0
      });
    }
    const entrySources = new Set(
      (manifest ? [manifest.main, manifest.module, manifest.types, ...exportStrings2(manifest.exports)] : []).filter((value) => typeof value === "string").map((value) => sourceOf(value, scope.repoRoot))
    );
    const exports = [];
    const schemas = [];
    const deprecated = [];
    const versions = [];
    for (const file of scope.files) {
      const shown = showPath(scope.root, file);
      if (SCHEMA_FILE.test(file)) schemas.push(`${shown}\uFF08\u683C\u5F0F\u5B9A\u4E49\u6587\u4EF6\uFF09`);
      if (!source.read(file).ok) continue;
      const shape = source.code(file);
      const literal = source.comments(file);
      const raw = source.text(file);
      if (!shape.trim() && !literal.trim()) continue;
      const lineOf = (index) => source.lineOf(file, index);
      if (entrySources.has(file)) {
        for (const match of shape.matchAll(/^export\s+(?:default\s+)?(?:const|function|class|interface|type|enum|async function)\s+([A-Za-z_$][\w$]*)/gm)) {
          exports.push(`${shown}:${lineOf(match.index ?? 0)}: export ${match[1]}`);
        }
      }
      for (const match of shape.matchAll(SCHEMA_CODE)) schemas.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0]}`);
      for (const match of raw.matchAll(DEPRECATED)) deprecated.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0]}`);
      for (const match of literal.matchAll(VERSION_CONST)) versions.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[1]}`);
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const list = (items, empty) => truncatedList(items, empty, MAX_LINES3, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u6761\u672A\u5217\u51FA\uFF1B\u5B8C\u6574\u6E05\u5355\u5728\u8BC1\u636E\u91CC\uFF09`);
    facts.push({ command: "\u5217\u516C\u5F00\u5BFC\u51FA\u9762\uFF08\u5165\u53E3\u6587\u4EF6\u7684 export\uFF1B\u8DE8\u7248\u672C diff \u7684\u5E95\u7A3F\uFF09", output: list(exports, "\uFF08\u5165\u53E3\u6587\u4EF6\u91CC\u6CA1\u626B\u5230 export\u2014\u2014\u8303\u56F4\u6307\u5BF9\u4E86\u5417\uFF1F\uFF09"), exitCode: 0 });
    facts.push({ command: "\u5217\u534F\u8BAE\u4E0E\u5E8F\u5217\u5316\u5B9A\u4E49\u70B9\uFF08schema \u6587\u4EF6\u4E0E\u4EE3\u7801\u91CC\u7684 schema \u5B9A\u4E49\uFF09", output: list(schemas, "\uFF08\u6CA1\u6709 schema/\u534F\u8BAE\u5B9A\u4E49\u70B9\uFF09"), exitCode: 0 });
    facts.push({
      command: "\u5217\u5F03\u7528\u6807\u8BB0\u4E0E\u7248\u672C\u53F7\u526F\u672C\uFF08\u51E0\u4E2A\u5730\u65B9\u5404\u5199\u4E86\u4E00\u904D\u7248\u672C\uFF1F\uFF09",
      output: [list([...deprecated, ...versions], "\uFF08\u6CA1\u6709\u5F03\u7528\u6807\u8BB0\uFF0C\u4E5F\u6CA1\u6709\u7248\u672C\u53F7\u5E38\u91CF\uFF09"), "", '\u5224\u636E\uFF1A\u7248\u672C\u53F7\u5728\u591A\u5904\u5404\u5199\u4E00\u904D\u65F6\uFF0C**\u6F02\u4E86\u5C31\u662F"\u88C5\u4E0A\u53BB\u7684\u7248\u672C\u548C\u4F60\u4EE5\u4E3A\u7684\u4E0D\u4E00\u6837"**\uFF1B\u5F03\u7528\u53EA\u5199\u6807\u8BB0\u4E0D\u5199\u66FF\u4EE3\u54C1 = \u628A\u95EE\u9898\u7559\u7ED9\u4E0B\u4E00\u4E2A\u4EBA\u3002'].join("\n"),
      exitCode: 0
    });
    if (unreadable.length) facts.push({ command: "pro-tester:facts/contracts\uFF08\u8BFB\u4E0D\u4E86\u7684\u6587\u4EF6\uFF09", output: unreadable.join("\n"), exitCode: 1 });
    return facts;
  }
};

// src/pro-tester/analysis/facts/handles.ts
var MAX_LINES4 = 30;
var INTERVAL = /\bsetInterval\s*\(/g;
var TIMEOUT = /\bsetTimeout\s*\(/g;
var HANDLE = /\b(?:new\s+WebSocket|new\s+Server|createServer|createConnection|net\.connect|\.listen\s*\(|spawn\s*\(|fork\s*\(|execFile\s*\(|watch\s*\(|watchFile\s*\()/g;
var SUBSCRIBE = /\b(?:process\.(?:on|once|addListener)|addEventListener|ctx\.on|\.subscribe)\s*\(/g;
var EFFECT = /\bctx\.effect\s*\(/g;
var RELEASE = /\b(?:clearInterval|clearTimeout|removeListener|removeEventListener|unsubscribe|\.close\s*\(|\.dispose\s*\(|\.destroy\s*\(|\.unref\s*\()/g;
var UNREF = /\.unref\s*\??\.\s*\(\s*\)/;
var atTopLevel = (line) => /\S/.test(line) && !/^\s/.test(line);
var handleFacts = {
  id: "handles",
  label: "\u5E38\u9A7B\u53E5\u67C4\u4E0E\u91CA\u653E\u9762\uFF1A\u5B9A\u65F6\u5668\uFF08\u542B unref\uFF09\u3001\u957F\u8FDE\u63A5\u4E0E\u5B50\u8FDB\u7A0B\u3001\u8FDB\u7A0B\u7EA7\u8BA2\u9605\u3001ctx.effect \u7684 disposer\u3001clear/close/dispose \u8C03\u7528\u70B9",
  async collect(scope, source = createSourceAccess()) {
    const timers = [];
    const handles = [];
    const subscriptions = [];
    const effects = [];
    const counts = { interval: 0, intervalUnref: 0, topTimeout: 0, effect: 0, effectWithDisposer: 0, release: 0 };
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const text2 = source.code(file);
      if (!text2.trim()) continue;
      const shown = showPath(scope.root, file);
      const lines2 = text2.split("\n");
      const lineOf = (index) => source.lineOf(file, index);
      const trailerAt = (index, openOffset) => {
        const after = text2.slice(argsSpan(text2, index + openOffset).end);
        const semi = after.indexOf(";");
        return semi === -1 ? after.slice(0, 200) : after.slice(0, semi + 1);
      };
      for (const pattern of [INTERVAL, TIMEOUT]) {
        pattern.lastIndex = 0;
        for (const match of text2.matchAll(pattern)) {
          const index = match.index ?? 0;
          const line = lineOf(index);
          const trailer = trailerAt(index, match[0].length - 1);
          const top = atTopLevel(lines2[line - 1] ?? "");
          const isInterval = pattern === INTERVAL;
          if (isInterval) counts.interval += 1;
          else if (!top) continue;
          else counts.topTimeout += 1;
          const unref = UNREF.test(trailer);
          if (unref && isInterval) counts.intervalUnref += 1;
          const kind = isInterval ? "setInterval" : "\u6A21\u5757\u7EA7 setTimeout";
          const hint = unref ? '\u5DF2 unref\uFF08\u53EA\u89E3\u51B3"\u9000\u51FA"\uFF0C\u4E0D\u89E3\u51B3"\u8FD8\u5728\u8DD1"\uFF09' : top ? "**\u6A21\u5757\u7EA7\u5E38\u9A7B\u3001\u672A unref**\uFF1A\u5FC5\u987B\u6709 unref\uFF0C\u6216\u5728 disposer \u91CC\u6E05\u6389" : "\u51FD\u6570\u5185\u3001\u672A unref\uFF1A\u770B\u5B83\u6709\u6CA1\u6709\u914D\u5BF9\u7684 clearInterval / \u5378\u8F7D\u6E05\u7406\uFF08\u6D4F\u89C8\u5668\u4FA7\u65E0 unref\uFF09";
          timers.push(`${shown}:${line}: ${kind}${top ? "\uFF08\u6A21\u5757\u7EA7\uFF09" : "\uFF08\u51FD\u6570\u5185\uFF09"} \u2014 ${hint}`);
        }
      }
      for (const match of text2.matchAll(HANDLE)) handles.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, "(")}`);
      for (const match of text2.matchAll(SUBSCRIBE)) subscriptions.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, "(")}`);
      for (const match of text2.matchAll(EFFECT)) {
        counts.effect += 1;
        const span = argsSpan(text2, match.index + match[0].length - 1);
        const body = text2.slice(span.start, span.end);
        const arrowBody = body.slice(body.indexOf("=>") + 2).trim();
        const returnsSomething = arrowBody.startsWith("{") ? /\breturn\b/.test(arrowBody) : arrowBody.length > 0;
        if (returnsSomething) counts.effectWithDisposer += 1;
        const head = body.replace(/\s+/g, " ").trim().slice(0, 120);
        effects.push(`${shown}:${lineOf(match.index ?? 0)}: ctx.effect \u2014\u2014 ${returnsSomething ? "\u5378\u8F7D\u65F6\u4F1A\u6267\u884C\u5B83\u7684\u8FD4\u56DE\u503C" : "**body \u91CC\u6CA1\u6709\u4EFB\u4F55\u8FD4\u56DE**\uFF1A\u5378\u8F7D\u65F6\u4E0D\u4F1A\u6267\u884C\u6E05\u7406"}\uFF08body: ${head}\uFF09`);
      }
      RELEASE.lastIndex = 0;
      for (const _ of text2.matchAll(RELEASE)) counts.release += 1;
    }
    const facts = [];
    const list = (items, empty) => truncatedList(items, empty, MAX_LINES4, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u5904\u672A\u5217\u51FA\uFF1B\u5B8C\u6574\u6E05\u5355\u5728\u8BC1\u636E\u91CC\uFF09`);
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const summary = [
      `\u5B9A\u65F6\u5668 ${counts.interval} \u5904 setInterval\uFF08\u5176\u4E2D ${counts.intervalUnref} \u5904 unref\uFF09+ ${counts.topTimeout} \u5904\u6A21\u5757\u7EA7 setTimeout\uFF1B`,
      `ctx.effect ${counts.effect} \u5904\uFF08${counts.effectWithDisposer} \u5904\u7684 body \u91CC\u6709\u8FD4\u56DE\uFF0C\u5373\u5378\u8F7D\u65F6\u6709\u6E05\u7406\u53EF\u6267\u884C\uFF09\uFF1Bclear/close/dispose/unref \u8C03\u7528\u70B9 ${counts.release} \u5904\u3002`,
      "\u6CE8\u610F\uFF1A`unref` \u53EA\u5BF9 **Node \u4FA7\u5E38\u9A7B**\u53E5\u67C4\u6709\u610F\u4E49\uFF08\u6D4F\u89C8\u5668\u4FA7\u6CA1\u6709\u5B83\uFF09\uFF1B\u7EC4\u4EF6/\u8BF7\u6C42\u5185\u7684\u5B9A\u65F6\u5668\u770B\u7684\u662F\u914D\u5BF9\u7684 clear \u4E0E\u5378\u8F7D\u6E05\u7406\u3002"
    ].join("");
    facts.push({
      command: "\u6570\u5E38\u9A7B\u53E5\u67C4\u4E0E\u91CA\u653E\u9762\uFF08setInterval/setTimeout/\u957F\u8FDE\u63A5/\u8BA2\u9605/ctx.effect/clear\xB7close\xB7dispose\uFF09\uFF0C\u6309\u6587\u4EF6:\u884C\u5217\u51FA",
      output: [summary, ...unreadable.length ? ["", ...unreadable, "\uFF08\u8FD9\u4E9B\u6587\u4EF6\u6CA1\u8BFB\u8FDB\u6765\uFF0C\u5E38\u9A7B\u53E5\u67C4\u53EF\u80FD\u6F0F\u6570\uFF09"] : [], "", timers.length ? `\u5B9A\u65F6\u5668\uFF1A
${timers.join("\n")}` : "\u5B9A\u65F6\u5668\uFF1A\u4E00\u5904\u90FD\u6CA1\u6709"].join("\n")
    });
    facts.push({
      command: "\u5217\u957F\u8FDE\u63A5 / \u5B50\u8FDB\u7A0B / \u6587\u4EF6\u76D1\u89C6\u7684\u521B\u5EFA\u70B9\uFF08handle = \u4F1A\u62FF\u4F4F\u4E8B\u4EF6\u5FAA\u73AF\u7684\u4E1C\u897F\uFF09",
      output: list(handles, "\uFF08\u6CA1\u6709 new WebSocket / createServer / listen / spawn / watch \u8FD9\u7C7B\u521B\u5EFA\u70B9\uFF09")
    });
    facts.push({
      command: "\u5217\u8FDB\u7A0B\u7EA7\u4E0E\u6846\u67B6\u7EA7\u8BA2\u9605\uFF08process.on / addEventListener / ctx.on / subscribe\uFF09",
      output: list(subscriptions, "\uFF08\u6CA1\u6709\u8FDB\u7A0B\u7EA7/\u6846\u67B6\u7EA7\u8BA2\u9605\uFF09")
    });
    facts.push({
      command: "\u5217 ctx.effect \u6CE8\u518C\u70B9\uFF0C\u5E76\u5224\u65AD\u5B83\u6709\u6CA1\u6709\u8FD4\u56DE disposer",
      output: list(effects, "\uFF08\u6CA1\u6709 ctx.effect \u6CE8\u518C\u70B9\uFF09")
    });
    facts.push({
      command: "\u6570\u91CA\u653E\u9762\u8C03\u7528\u70B9\uFF08clearInterval/clearTimeout/removeListener/close/dispose/destroy/unref\uFF09",
      output: [
        `\u91CA\u653E\u9762\u8C03\u7528\u70B9 ${counts.release} \u5904\u3002`,
        '\u5224\u636E\uFF1A**\u6CE8\u518C\u4E0E\u91CA\u653E\u8981\u6210\u5BF9**\u2014\u2014\u4E0A\u9762\u6BCF\u4E00\u6761"\u672A unref / \u6CA1\u8FD4\u56DE disposer / \u6CA1\u6709\u5BF9\u5E94 close"\u90FD\u8981\u80FD\u56DE\u7B54"\u8C01\u91CA\u653E\u5B83\u3001\u4EC0\u4E48\u65F6\u5019\u91CA\u653E"\uFF1B',
        "\u7B54\u4E0D\u4E0A\u6765\u5C31\u610F\u5473\u7740\u8FD9\u4E2A\u53E5\u67C4\u4F1A\u51B3\u5B9A\u5BBF\u4E3B\u8FDB\u7A0B\u80FD\u4E0D\u80FD\u9000\u51FA\uFF08\u5BBF\u4E3B\u6536\u5230 shutdown \u540E\u4E0D\u8C03 process.exit()\uFF0C\u9760\u4E8B\u4EF6\u5FAA\u73AF\u81EA\u7136\u7A7A\u6389\u2014\u2014\u89C1\u65B9\u5411 skill \u7684\u7B2C\u4E00\u6761\uFF09\u3002"
      ].join("\n")
    });
    return facts;
  }
};

// src/pro-tester/analysis/facts/perf.ts
var MAX_LINES5 = 30;
var SYNC_IO = /\b(readFileSync|writeFileSync|execFileSync|execSync|spawnSync|mkdirSync|readdirSync|statSync|existsSync)\s*\(/g;
var LINEAR_CALL = /\.(?:find|includes|indexOf|some)\s*\(/g;
var CALLBACK_CALL = /\.(?:map|filter|forEach|reduce|flatMap)\s*\(/g;
var MODULE_CONTAINER = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(?:Map|Set|Array|WeakMap|WeakSet)\b/gm;
var BUFFER_ALL = /\b(?:readFileSync|readFile)\s*\(|JSON\.parse\s*\(/g;
var DEEP_COPY = /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/g;
var escapeRegExp = (text2) => text2.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function loopBody(code, keywordEnd) {
  let index = keywordEnd;
  const skip = () => {
    while (index < code.length && /\s/.test(code[index])) index += 1;
  };
  skip();
  if (code.startsWith("await", index)) {
    index += "await".length;
    skip();
  }
  if (code[index] !== "(") return null;
  const condition = argsSpan(code, index);
  index = condition.end + 1;
  skip();
  if (code[index] === "{") {
    let depth = 0;
    for (let cursor = index; cursor < code.length; cursor += 1) {
      const char = code[cursor];
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return { start: index + 1, end: cursor };
      }
    }
    return { start: index + 1, end: code.length };
  }
  const semi = code.indexOf(";", index);
  const lineEnd = code.indexOf("\n", index);
  let end = semi === -1 ? code.length : semi;
  if (lineEnd !== -1 && lineEnd < end) end = lineEnd;
  return { start: index, end };
}
var perfFacts = {
  id: "perf",
  label: "\u6027\u80FD\u5F62\u72B6\uFF1A\u540C\u6B65 IO\u3001\u5FAA\u73AF\u91CC await\u3001\u5FAA\u73AF\u91CC\u7EBF\u6027\u67E5\u627E\u3001\u6A21\u5757\u7EA7\u53EF\u53D8\u5BB9\u5668\u4E0E\u5199\u5165\u70B9\u3001\u6574\u4EFD\u8BFB\u5165\u3001\u6DF1\u62F7\u8D1D\u3001\u5FAA\u73AF\u62FC\u63A5",
  async collect(scope, source = createSourceAccess()) {
    const syncIo = [];
    const awaitLoop = [];
    const linearLoop = [];
    const bufferAll = [];
    const deepCopy = [];
    const concatLoop = [];
    const containers = [];
    const texts = [];
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const text2 = source.code(file);
      if (!text2.trim()) continue;
      const shown = showPath(scope.root, file);
      const lineOf = (index) => source.lineOf(file, index);
      texts.push({ shown, text: text2, lineOf });
      const collect = (pattern, into, label) => {
        pattern.lastIndex = 0;
        for (const match of text2.matchAll(pattern)) into.push(`${shown}:${lineOf(match.index ?? 0)}: ${label}`);
      };
      collect(SYNC_IO, syncIo, "\u540C\u6B65 IO");
      collect(BUFFER_ALL, bufferAll, "\u6574\u4EFD\u8BFB\u5165 / JSON.parse");
      collect(DEEP_COPY, deepCopy, "JSON \u6DF1\u62F7\u8D1D");
      const awaited = /* @__PURE__ */ new Set();
      const linear = /* @__PURE__ */ new Set();
      const concatenated = /* @__PURE__ */ new Set();
      for (const match of text2.matchAll(/\b(?:for|while)\b/g)) {
        const body = loopBody(text2, match.index + match[0].length);
        if (!body) continue;
        const slice = text2.slice(body.start, body.end);
        for (const hit of slice.matchAll(/\bawait\b/g)) awaited.add(body.start + hit.index);
        for (const hit of slice.matchAll(LINEAR_CALL)) linear.add(body.start + hit.index);
        for (const hit of slice.matchAll(/\+=(?!=)/g)) concatenated.add(body.start + hit.index);
      }
      for (const match of text2.matchAll(CALLBACK_CALL)) {
        const span = argsSpan(text2, match.index + match[0].length - 1);
        const slice = text2.slice(span.start, span.end);
        for (const hit of slice.matchAll(LINEAR_CALL)) linear.add(span.start + hit.index);
      }
      for (const index of [...awaited].sort((left, right) => left - right)) awaitLoop.push(`${shown}:${lineOf(index)}: \u5FAA\u73AF\u91CC await\uFF08\u53EF\u4EE5\u5E76\u884C\u5417\uFF1F\uFF09`);
      for (const index of [...linear].sort((left, right) => left - right)) linearLoop.push(`${shown}:${lineOf(index)}: \u5FAA\u73AF\u91CC\u7EBF\u6027\u67E5\u627E\uFF08O(n\xB2) \u5F62\u72B6\uFF09`);
      for (const index of [...concatenated].sort((left, right) => left - right)) concatLoop.push(`${shown}:${lineOf(index)}: \u5FAA\u73AF\u91CC\u62FC\u5B57\u7B26\u4E32`);
      for (const match of text2.matchAll(MODULE_CONTAINER)) {
        containers.push({ name: match[1], where: `${shown}:${lineOf(match.index ?? 0)}` });
      }
    }
    const writes = [];
    const names = [...new Set(containers.map((container) => container.name))];
    if (names.length) {
      const pattern = new RegExp(`\\b(?:${names.map(escapeRegExp).join("|")})\\.(push|set|add)\\s*\\(`, "g");
      for (const { shown, text: text2, lineOf } of texts) {
        pattern.lastIndex = 0;
        for (const match of text2.matchAll(pattern)) writes.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, "")}\uFF08\u5199\u5165\u70B9\uFF09`);
      }
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const counts = [
      `\u540C\u6B65 IO ${syncIo.length} \u5904`,
      `\u5FAA\u73AF\u91CC await ${awaitLoop.length} \u5904`,
      `\u5FAA\u73AF\u91CC\u7EBF\u6027\u67E5\u627E ${linearLoop.length} \u5904`,
      `\u6A21\u5757\u7EA7\u53EF\u53D8\u5BB9\u5668 ${containers.length} \u4E2A / \u5199\u5165\u70B9 ${writes.length} \u5904`,
      `\u6574\u4EFD\u8BFB\u5165/JSON.parse ${bufferAll.length} \u5904`,
      `JSON \u6DF1\u62F7\u8D1D ${deepCopy.length} \u5904`,
      `\u5FAA\u73AF\u91CC\u62FC\u5B57\u7B26\u4E32 ${concatLoop.length} \u5904`,
      ...unreadable.length ? ["", ...unreadable] : []
    ];
    const list = (items, empty) => truncatedList(items, empty, MAX_LINES5, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u5904\u672A\u5217\u51FA\uFF1B\u5B8C\u6574\u6E05\u5355\u5728\u8BC1\u636E\u91CC\uFF09`);
    return [
      { command: "pro-tester:facts/perf\uFF08\u5F62\u72B6\u8BA1\u6570\uFF1A\u5148\u77E5\u9053\u54EA\u4E00\u7C7B\u503C\u5F97\u770B\uFF09", output: counts.join("\n"), exitCode: 0 },
      { command: "pro-tester:facts/perf\uFF08\u540C\u6B65 IO\uFF1A\u4F1A\u6321\u4F4F\u4E8B\u4EF6\u5FAA\u73AF/\u8BF7\u6C42\u7EBF\u7A0B\uFF09", output: list(syncIo, "\uFF08\u6CA1\u6709\u540C\u6B65 IO\uFF09"), exitCode: 0 },
      { command: "pro-tester:facts/perf\uFF08\u5FAA\u73AF\u91CC await\uFF1A\u672C\u53EF\u5E76\u884C\u7684\u4E00\u4E32\u7B49\u5F85\uFF09", output: list(awaitLoop, "\uFF08\u6CA1\u6709\u5728\u5FAA\u73AF\u91CC await\uFF09"), exitCode: 0 },
      { command: "pro-tester:facts/perf\uFF08\u5FAA\u73AF\u91CC\u7EBF\u6027\u67E5\u627E\uFF1AO(n\xB2) \u5F62\u72B6\uFF09", output: list(linearLoop, "\uFF08\u6CA1\u6709\u5FAA\u73AF\u91CC\u7684\u7EBF\u6027\u67E5\u627E\uFF09"), exitCode: 0 },
      {
        command: "pro-tester:facts/perf\uFF08\u6A21\u5757\u7EA7\u53EF\u53D8\u5BB9\u5668\uFF1A\u4E0A\u9650\u5728\u54EA\u3001\u8C01\u6765\u6E05\uFF09",
        output: [list(containers.map((container) => `${container.where}: ${container.name}\uFF08\u6A21\u5757\u7EA7\u5BB9\u5668\uFF09`), "\uFF08\u8303\u56F4\u5185\u6CA1\u6709\u6A21\u5757\u7EA7\u53EF\u53D8\u5BB9\u5668\uFF09"), writes.length ? `\u5199\u5165\u70B9\uFF08\u53EA\u5217\u4E0A\u9762\u8FD9\u4E9B\u5BB9\u5668\uFF09\uFF1A
${list(writes, "")}` : "\uFF08\u8FD9\u4E9B\u5BB9\u5668\u8303\u56F4\u5185\u6CA1\u6709\u5199\u5165\u70B9\uFF09"].join("\n"),
        exitCode: 0
      },
      { command: "pro-tester:facts/perf\uFF08\u6574\u4EFD\u8BFB\u5165 / \u6DF1\u62F7\u8D1D / \u5FAA\u73AF\u62FC\u63A5\uFF1A\u5185\u5B58\u4E0E\u5EF6\u8FDF\uFF09", output: list([...bufferAll, ...deepCopy, ...concatLoop], "\uFF08\u6CA1\u6709\u6574\u4EFD\u8BFB\u5165\u3001\u6DF1\u62F7\u8D1D\u6216\u5FAA\u73AF\u62FC\u63A5\uFF09"), exitCode: 0 }
    ];
  }
};

// src/pro-tester/analysis/facts/safety.ts
var MAX_LINES6 = 25;
var DANGEROUS = /\b(?:eval|new\s+Function|vm\.runIn\w+|vm\.createContext|vm\.compileFunction)\s*\(/g;
var SPAWN = /\b(?:exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(/g;
var SHELL_TRUE = /shell\s*:\s*true/;
var INTERPOLATION = /\$\{|\+\s*[\w(]|[\w)]\s*\+/;
var SECRET_LITERAL = /\b(?:api[-_]?key|apikey|secret|token|password|passwd|credential)\w*\s*[:=]\s*['"]([A-Za-z0-9_\-./+=]{12,})['"]/gi;
var SECRET_PREFIX = /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
var LOG_CALL2 = /\b(?:console\.\w+|diag\.\w+|logger\.\w+|log\.\w+)\s*\(/g;
var SENSITIVE_NAME = /\b(?:api[-_]?key|apikey|secret|token|password|passwd|authorization|credential)\b/i;
var DEFAULT_RISK = /\b(?:0\.0\.0\.0|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|strictSSL\s*:\s*false|--no-sandbox|origin\s*:\s*['"]\*['"]|allowAnonymous\s*:\s*true|mode\s*:\s*0o?7{3}|chmod\w*\s*\(\s*[^)]*7{3})/g;
var safetyFacts = {
  id: "safety",
  label: "\u5B89\u5168\u7EBF\u7D22\uFF1A\u5371\u9669 API\uFF08eval/vm\uFF09\u3001\u62FC\u51FA\u6765\u7684\u547D\u4EE4\u4E0E\u8DEF\u5F84\u3001\u79D8\u5BC6\u5B57\u9762\u91CF\u4E0E\u8FDB\u65E5\u5FD7\u7684\u654F\u611F\u503C\u3001\u5371\u9669\u9ED8\u8BA4\u503C\uFF080.0.0.0/\u5173\u6821\u9A8C/777\uFF09\u3001\u6743\u9650\u4E0E\u4FE1\u4EFB\u8FB9\u754C",
  async collect(scope, source = createSourceAccess()) {
    const dangerous = [];
    const built = [];
    const secrets = [];
    const inLog = [];
    const defaults = [];
    const counts = { dangerous: 0, built: 0, secrets: 0, inLog: 0, defaults: 0, spawns: 0 };
    for (const file of scope.files) {
      if (!source.read(file).ok) continue;
      const shape = source.code(file);
      const literal = source.comments(file);
      if (!shape.trim() && !literal.trim()) continue;
      const shown = showPath(scope.root, file);
      const lineOf = (index) => source.lineOf(file, index);
      const collect = (pattern, into, label) => {
        pattern.lastIndex = 0;
        for (const match of literal.matchAll(pattern)) into.push(`${shown}:${lineOf(match.index ?? 0)}: ${label}`);
      };
      DANGEROUS.lastIndex = 0;
      for (const match of shape.matchAll(DANGEROUS)) dangerous.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, "(")}\u628A\u6570\u636E\u53D8\u6210\u4EE3\u7801`);
      SECRET_PREFIX.lastIndex = 0;
      for (const match of literal.matchAll(SECRET_PREFIX)) {
        const value = match[0];
        secrets.push(`${shown}:${lineOf(match.index ?? 0)}: \u5B57\u9762\u91CF\u50CF\u5BC6\u94A5\uFF08\u524D\u7F00 ${value.slice(0, 4)}\u2026\uFF0C\u5171 ${value.length} \u4F4D\uFF09`);
      }
      DEFAULT_RISK.lastIndex = 0;
      for (const match of literal.matchAll(DEFAULT_RISK)) defaults.push(`${shown}:${lineOf(match.index ?? 0)}: \u5371\u9669\u9ED8\u8BA4\u503C \`${match[0].slice(0, 40)}\``);
      SECRET_LITERAL.lastIndex = 0;
      for (const match of literal.matchAll(SECRET_LITERAL)) {
        const value = match[1] ?? "";
        if (/^(?:process\.env|env\.|config\.|settings\.)/.test(value)) continue;
        if (/^(.)\1+$/.test(value) || /^(?:changeme|placeholder|example|xxx+)$/i.test(value)) continue;
        secrets.push(`${shown}:${lineOf(match.index ?? 0)}: \u957F\u5B57\u9762\u91CF\u8D4B\u7ED9 \`${match[0].slice(0, 24)}\u2026\`\uFF08\u5185\u7F6E\u5BC6\u94A5\u7684\u5F62\u72B6\uFF09`);
      }
      SPAWN.lastIndex = 0;
      for (const match of shape.matchAll(SPAWN)) {
        counts.spawns += 1;
        const end = shape.indexOf(";", match.index ?? 0);
        const span = shape.slice(match.index ?? 0, end === -1 ? (match.index ?? 0) + 300 : end);
        if (!INTERPOLATION.test(span)) continue;
        counts.built += 1;
        built.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, "(")} \u7684\u53C2\u6570\u91CC\u6709\u63D2\u503C/\u76F8\u52A0\uFF08\u8981\u7528 execFile + argv \u6570\u7EC4\uFF0C\u6216\u660E\u786E\u6821\u9A8C\u8F93\u5165\uFF09`);
      }
      for (const match of literal.matchAll(new RegExp(SHELL_TRUE.source, "g"))) {
        defaults.push(`${shown}:${lineOf(match.index ?? 0)}: shell: true\uFF08argv \u6570\u7EC4\u7684\u9694\u79BB\u4F1A\u88AB\u5B83\u53D6\u6D88\uFF09`);
      }
      const lines2 = literal.split("\n");
      for (const match of literal.matchAll(LOG_CALL2)) {
        const line = lineOf(match.index ?? 0);
        const content = lines2[line - 1] ?? "";
        if (!SENSITIVE_NAME.test(content)) continue;
        counts.inLog += 1;
        inLog.push(`${shown}:${line}: \u65E5\u5FD7\u8C03\u7528\u91CC\u51FA\u73B0\u654F\u611F\u6807\u8BC6\uFF08\u8981\u4E48 redact\uFF0C\u8981\u4E48\u522B\u6253\uFF09`);
      }
      counts.dangerous = dangerous.length;
      counts.secrets = secrets.length;
      counts.defaults = defaults.length;
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const list = (items, empty) => truncatedList(items, empty, MAX_LINES6, (rest) => `\u2026\uFF08\u8FD8\u6709 ${rest} \u5904\u672A\u5217\u51FA\uFF1B\u5B8C\u6574\u6E05\u5355\u5728\u8BC1\u636E\u91CC\uFF09`);
    return [
      {
        command: "pro-tester:facts/safety\uFF08\u5B89\u5168\u7EBF\u7D22\u8BA1\u6570\uFF1A\u5148\u77E5\u9053\u54EA\u4E00\u7C7B\u503C\u5F97\u770B\uFF09",
        output: [
          `\u628A\u6570\u636E\u53D8\u6210\u4EE3\u7801 ${counts.dangerous} \u5904\uFF1B\u8D77\u8FDB\u7A0B ${counts.spawns} \u5904\uFF08\u5176\u4E2D\u53C2\u6570\u5E26\u63D2\u503C/\u76F8\u52A0 ${counts.built} \u5904\uFF09\uFF1B`,
          `\u50CF\u5BC6\u94A5\u7684\u5B57\u9762\u91CF ${counts.secrets} \u5904\uFF1B\u65E5\u5FD7\u91CC\u51FA\u73B0\u654F\u611F\u6807\u8BC6 ${counts.inLog} \u5904\uFF1B\u5371\u9669\u9ED8\u8BA4\u503C ${counts.defaults} \u5904\u3002`,
          '\u5224\u636E\uFF1A**\u5F62\u72B6 + \u53EF\u63A7\u8F93\u5165\u624D\u662F\u6F0F\u6D1E**\u2014\u2014\u53EA\u6709\u5F62\u72B6\u5C31\u5982\u5B9E\u5199"\u4EC5\u5F62\u72B6"\uFF0C\u5E76\u7ED9\u51FA"\u8C01\u80FD\u8BA9\u8FD9\u4E2A\u8F93\u5165\u53D8\u6210\u53EF\u63A7"\u7684\u89C2\u5BDF\u547D\u4EE4\u3002',
          ...unreadable.length ? ["", ...unreadable] : []
        ].join("\n"),
        exitCode: 0
      },
      { command: "pro-tester:facts/safety\uFF08\u628A\u6570\u636E\u53D8\u6210\u4EE3\u7801\u7684 API\uFF1Aeval / new Function / vm.*\uFF09", output: list(dangerous, "\uFF08\u6CA1\u6709 eval / new Function / vm.*\uFF09"), exitCode: 0 },
      { command: "pro-tester:facts/safety\uFF08\u62FC\u51FA\u6765\u7684\u547D\u4EE4\uFF1A\u8D77\u8FDB\u7A0B\u7684\u53C2\u6570\u91CC\u51FA\u73B0\u63D2\u503C\u6216\u76F8\u52A0\uFF09", output: list(built, "\uFF08\u6CA1\u6709\u628A\u5916\u90E8\u8F93\u5165\u62FC\u8FDB\u547D\u4EE4\u7684\u8C03\u7528\u70B9\uFF09"), exitCode: 0 },
      { command: "pro-tester:facts/safety\uFF08\u50CF\u5BC6\u94A5\u7684\u957F\u5B57\u9762\u91CF\u3001\u65E5\u5FD7\u91CC\u51FA\u73B0\u654F\u611F\u6807\u8BC6\uFF09", output: list([...secrets, ...inLog], "\uFF08\u6CA1\u6709\u5185\u7F6E\u5BC6\u94A5\u5F62\u72B6\uFF0C\u4E5F\u6CA1\u6709\u628A\u654F\u611F\u503C\u6253\u8FDB\u65E5\u5FD7\uFF09"), exitCode: 0 },
      { command: "pro-tester:facts/safety\uFF08\u5371\u9669\u7684\u9ED8\u8BA4\u503C\uFF1A\u76D1\u542C\u5730\u5740\u3001\u5173\u6821\u9A8C\u3001\u5BBD\u677E\u6743\u9650\u3001shell: true\uFF09", output: list(defaults, "\uFF08\u6CA1\u6709 0.0.0.0 / rejectUnauthorized:false / 777 / shell:true \u8FD9\u7C7B\u9ED8\u8BA4\u503C\uFF09"), exitCode: 0 }
    ];
  }
};

// src/pro-tester/analysis/facts/size.ts
import { execFile as execFile2 } from "node:child_process";
import { promisify as promisify2 } from "node:util";
import { statSync as statSync4 } from "node:fs";
var run2 = promisify2(execFile2);
var MAX_FILES2 = 200;
var TOP_LEVEL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s/gm;
var sizeFacts = {
  id: "size",
  label: "\u6587\u4EF6\u4E0E\u804C\u8D23\u89C4\u6A21\uFF1A\u884C\u6570\uFF08wc -l\uFF09\u4E0E\u9876\u5C42\u58F0\u660E\u6570",
  async collect(scope, source = createSourceAccess()) {
    const readable = [];
    const skipped = [];
    for (const file of scope.files) {
      try {
        (statSync4(file).isFile() ? readable : skipped).push(file);
      } catch {
        skipped.push(file);
      }
    }
    if (!readable.length && !skipped.length) return [];
    const files = readable.slice(0, MAX_FILES2);
    const facts = [];
    if (files.length) {
      const rel = files.map((file) => showPath(scope.root, file));
      const truncated = readable.length > MAX_FILES2 ? `   # \u8303\u56F4\u5185\u5171 ${readable.length} \u4E2A\u6587\u4EF6\uFF0C\u8FD9\u91CC\u53EA\u7EDF\u8BA1\u524D ${MAX_FILES2} \u4E2A` : "";
      try {
        const { stdout } = await run2("wc", ["-l", ...rel], { cwd: scope.root, maxBuffer: 16 * 1024 * 1024 });
        facts.push({ command: `wc -l ${rel.join(" ")}${truncated}`, output: stdout.trim(), exitCode: 0 });
      } catch (error) {
        facts.push({ command: `wc -l ${rel.join(" ")}`, output: error instanceof Error ? error.message : String(error), exitCode: 1 });
      }
      const counters = [];
      const unreadable = [];
      for (const file of files) {
        const result = source.read(file);
        if (!result.ok) {
          unreadable.push(`\u8BFB\u4E0D\u4E86\uFF0C\u672A\u8BA1\u5165\uFF1A${showPath(scope.root, file)}\uFF1A${result.reason}`);
          continue;
        }
        counters.push(`${showPath(scope.root, file)}: ${(result.text.match(TOP_LEVEL) ?? []).length}`);
      }
      facts.push({
        command: "pro-tester:facts/size\uFF08\u9876\u5C42\u58F0\u660E\u8BA1\u6570\uFF1A\u884C\u9996\u7684 function/class/const/interface/type\uFF09",
        output: [...counters, ...unreadable.length ? ["", ...unreadable] : []].join("\n") || "\uFF08\u8BFB\u5F97\u5230\u7684\u6587\u4EF6\u91CC\u6CA1\u6709\u9876\u5C42\u58F0\u660E\uFF09",
        exitCode: 0
      });
    }
    if (skipped.length) {
      facts.push({
        command: "pro-tester:facts/size\uFF08\u8DF3\u8FC7\uFF1A\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u5E38\u89C4\u6587\u4EF6\uFF09",
        output: skipped.map((file) => showPath(scope.root, file)).join("\n"),
        exitCode: 0
      });
    }
    return facts;
  }
};

// src/pro-tester/analysis/facts/structure.ts
import { relative as relative3, sep as sep2 } from "node:path";
var MAX_LINES7 = 40;
var MAX_DEPTH = 5;
function style(name2) {
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name2)) return "kebab/lowercase";
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name2)) return "snake_case";
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(name2)) return "camel/Pascal";
  return "\u5176\u5B83";
}
var structureFacts = {
  id: "structure",
  label: "\u76EE\u5F55\u7ED3\u6784\uFF1A\u9876\u5C42\u76EE\u5F55\u4E0E\u6587\u4EF6\u6570\u3001\u6563\u843D\u7684\u6E90\u6587\u4EF6\u3001\u547D\u540D\u98CE\u683C\u6DF7\u7528\u3001\u8FC7\u6DF1\u5D4C\u5957",
  async collect(scope) {
    const names = scope.files.map((file) => showPath(scope.root, file));
    const top = /* @__PURE__ */ new Map();
    const loose = [];
    const styles = /* @__PURE__ */ new Map();
    const deep = [];
    for (const file of scope.files) {
      const shown = showPath(scope.root, file);
      const rel = relative3(scope.root, file);
      const parts = rel.split(sep2);
      if (parts.length > 1) top.set(parts[0], (top.get(parts[0]) ?? 0) + 1);
      else loose.push(shown);
      for (let index = 1; index < parts.length; index += 1) {
        const parentKey = index === 1 ? "(\u8303\u56F4\u6839)" : parts.slice(0, index).join(sep2);
        const childName = index === parts.length - 1 ? parts[index].replace(/\.[^.]+$/, "") : parts[index];
        const seen = styles.get(parentKey) ?? /* @__PURE__ */ new Set();
        seen.add(style(childName));
        styles.set(parentKey, seen);
      }
      if (parts.length > MAX_DEPTH) deep.push(shown);
    }
    const topLines = [...top.entries()].sort((left, right) => right[1] - left[1]).slice(0, MAX_LINES7).map(([dir, count]) => `${dir}/  ${count} \u4E2A\u6587\u4EF6`);
    const mixed = [...styles.entries()].filter(([, own]) => own.size > 1).map(([dir, own]) => `${dir}: ${[...own].join(" + ")}`);
    return [
      {
        command: "pro-tester:facts/structure\uFF08\u9876\u5C42\u76EE\u5F55 \u2192 \u6587\u4EF6\u6570\uFF09",
        output: topLines.length ? topLines.join("\n") : "\uFF08\u8303\u56F4\u5185\u6CA1\u6709\u5B50\u76EE\u5F55\uFF1A\u6587\u4EF6\u90FD\u5728\u6839\u4E0A\uFF09",
        exitCode: 0
      },
      {
        command: "pro-tester:facts/structure\uFF08\u6563\u5728\u8303\u56F4\u6839\u4E0A\u7684\u6E90\u6587\u4EF6\uFF09",
        output: loose.length ? `${loose.length} \u4E2A\uFF1A
${loose.slice(0, MAX_LINES7).join("\n")}` : "\uFF08\u6CA1\u6709\u6563\u843D\u7684\u6E90\u6587\u4EF6\uFF1A\u6BCF\u4E2A\u90FD\u5728\u76EE\u5F55\u91CC\uFF09",
        exitCode: 0
      },
      {
        command: "pro-tester:facts/structure\uFF08\u540C\u4E00\u4E2A\u7236\u76EE\u5F55\u4E0B\u547D\u540D\u98CE\u683C\u6DF7\u7528\uFF09",
        output: mixed.length ? mixed.slice(0, MAX_LINES7).join("\n") : "\uFF08\u6CA1\u6709\u6DF7\u7528\uFF1A\u6BCF\u4E2A\u7236\u76EE\u5F55\u53EA\u51FA\u73B0\u4E00\u79CD\u547D\u540D\u98CE\u683C\uFF09",
        exitCode: 0
      },
      {
        command: `pro-tester:facts/structure\uFF08\u5D4C\u5957\u8D85\u8FC7 ${MAX_DEPTH} \u5C42\u7684\u8DEF\u5F84\uFF09`,
        output: deep.length ? deep.slice(0, MAX_LINES7).join("\n") : `\uFF08\u6CA1\u6709\u8D85\u8FC7 ${MAX_DEPTH} \u5C42\u7684\u8DEF\u5F84\uFF09`,
        exitCode: 0
      },
      {
        command: "pro-tester:facts/structure\uFF08\u6587\u4EF6\u5168\u540D\u6E05\u5355\uFF0C\u6700\u591A 40 \u6761\uFF1A\u7ED3\u6784\u7ED3\u8BBA\u8981\u80FD\u6309\u8DEF\u5F84\u590D\u7B97\uFF09",
        output: names.slice(0, MAX_LINES7).join("\n"),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/facts/tests.ts
var MAX_LINES8 = 60;
var testFacts = {
  id: "tests",
  label: "\u6D4B\u8BD5\u9762\uFF1A\u6D4B\u8BD5\u6E05\u5355\u3001\u65AD\u8A00\u6570\u3001\u6CA1\u6709\u4EFB\u4F55\u6D4B\u8BD5\u5F15\u7528\u7684\u6E90\u6587\u4EF6\uFF08\u542B\u95F4\u63A5\u4E0E\u6784\u5EFA\u4EA7\u7269\u5165\u53E3\uFF09",
  async collect(scope, source = createSourceAccess()) {
    const all = listFilesUnder(scope.repoRoot);
    const importsOf = (file) => source.relativeDeps(file);
    const testDir = all.filter((file) => isTestPath(file));
    const suite = testDir.map((file) => {
      const text2 = source.code(file);
      return { file, cases: countCases(text2), asserts: countAsserts(text2) };
    }).filter((entry) => entry.cases > 0);
    const reachable = /* @__PURE__ */ new Set();
    const queue = testDir.flatMap(importsOf);
    const loaded = [];
    for (const entry of bundleEntries(scope.repoRoot, source)) {
      const loadedByTest = testDir.some((file) => {
        const text2 = source.read(file);
        return text2.ok && text2.text.includes(entry.output);
      });
      if (loadedByTest) {
        loaded.push(entry);
        queue.push(entry.source);
      }
    }
    while (queue.length) {
      const file = queue.pop();
      if (reachable.has(file)) continue;
      reachable.add(file);
      queue.push(...importsOf(file));
    }
    const sources = (scope.files.length ? scope.files : all.filter(isSourceFile)).filter((file) => !isTestPath(file));
    const uncovered = sources.filter((file) => !reachable.has(file)).slice(0, MAX_LINES8);
    const unreadableTests = unreadableLines(source, testDir, scope.repoRoot);
    const unreadableSources = unreadableLines(source, sources, scope.root);
    const method = loaded.length ? `\u6309\u6E90\u7801 import \u56FE + \u6784\u5EFA\u4EA7\u7269\u5165\u53E3\uFF1A\u6D4B\u8BD5\u91CC\u52A0\u8F7D\u4E86 ${loaded.map((entry) => entry.output).join("\u3001")}\uFF0C\u5B83\u5165\u53E3\uFF08${[...new Set(loaded.map((entry) => showPath(scope.repoRoot, entry.source)))].join("\u3001")}\uFF09\u53EF\u8FBE\u7684\u6E90\u7801\u4E5F\u7B97\u88AB\u5F15\u7528` : "\u6309\u6E90\u7801 import \u56FE\uFF1B\u6CA1\u6709\u53D1\u73B0\u6D4B\u8BD5\u52A0\u8F7D\u6784\u5EFA\u4EA7\u7269\uFF08\u6784\u5EFA\u5165\u53E3\u7684\u53EF\u8FBE\u6027\u4E0D\u5728\u672C\u4EFD\u4E8B\u5B9E\u91CC\uFF09";
    return [
      {
        command: "pro-tester:facts/tests\uFF08\u6D4B\u8BD5\u6E05\u5355\uFF1A\u6587\u4EF6 / \u7528\u4F8B\u6570 / \u65AD\u8A00\u6570\uFF1B\u53EA\u5728\u4EE3\u7801\u4E0A\u6570\uFF0C\u5B57\u7B26\u4E32\u5939\u5177\u4E0E\u6CE8\u91CA\u4E0D\u7B97\uFF09",
        output: [
          suite.length ? suite.map(({ file, cases, asserts }) => `${showPath(scope.repoRoot, file)}: ${cases} \u4E2A\u7528\u4F8B / ${asserts} \u5904\u65AD\u8A00`).join("\n") : "\uFF08\u6CA1\u6709\u627E\u5230\u6709\u7528\u4F8B\u7684\u6D4B\u8BD5\u6587\u4EF6\uFF09",
          ...unreadableTests.length ? ["", ...unreadableTests] : []
        ].join("\n"),
        exitCode: 0
      },
      {
        command: "pro-tester:facts/tests\uFF08\u96F6\u65AD\u8A00\u7684\u6D4B\u8BD5\u6587\u4EF6\uFF09",
        output: suite.filter(({ asserts }) => asserts === 0).map(({ file, cases }) => `${showPath(scope.repoRoot, file)}: ${cases} \u4E2A\u7528\u4F8B\u4F46 0 \u5904\u65AD\u8A00`).join("\n") || "\u6CA1\u6709\u96F6\u65AD\u8A00\u7684\u6D4B\u8BD5\u6587\u4EF6",
        exitCode: 0
      },
      {
        command: `pro-tester:facts/tests\uFF08\u6CA1\u6709\u4EFB\u4F55\u6D4B\u8BD5\u5F15\u7528\u8FC7\u7684\u6E90\u6587\u4EF6${uncovered.length >= MAX_LINES8 ? `\uFF0C\u53EA\u5217\u524D ${MAX_LINES8} \u4E2A` : ""}\uFF1B${method}\uFF09`,
        output: [
          uncovered.length ? uncovered.map((file) => showPath(scope.root, file)).join("\n") : "\u8303\u56F4\u5185\u6BCF\u4E2A\u6E90\u6587\u4EF6\u90FD\u88AB\u6D4B\u8BD5\u5F15\u7528\u8FC7\uFF08\u6216\u8303\u56F4\u91CC\u6CA1\u6709\u6E90\u6587\u4EF6\uFF09",
          ...unreadableSources.length ? ["", ...unreadableSources] : []
        ].join("\n"),
        exitCode: 0
      }
    ];
  }
};

// src/pro-tester/analysis/registry.ts
var FACT_PROVIDERS = {
  [sizeFacts.id]: sizeFacts,
  [depsFacts.id]: depsFacts,
  [duplicateFacts.id]: duplicateFacts,
  [patternFacts.id]: patternFacts,
  [testFacts.id]: testFacts,
  [logFacts.id]: logFacts,
  [structureFacts.id]: structureFacts,
  [perfFacts.id]: perfFacts,
  [handleFacts.id]: handleFacts,
  [safetyFacts.id]: safetyFacts,
  [contractFacts.id]: contractFacts,
  [deletableFacts.id]: deletableFacts
};
var FACTS_OF = {
  // 架构：规模 + 依赖方向 + 目录结构（真需求：分层分析里也要能说清结构合不合理）
  architecture: ["size", "deps", "structure"],
  // 职责与协作：形状事实（抽象/分派/可变状态/入度）+ 规模（上帝文件要先看得见它有多大）
  pattern: ["patterns", "size"],
  duplication: ["duplicates"],
  "test-gap": ["tests"],
  behavior: [],
  // 可运维性：日志与排查链路的事实（调用点、静默 catch、固定文案、零日志的 IO 文件）
  logging: ["logs"],
  // 性能：形状线索（同步 IO / 循环里 await / 线性查找 / 无界增长…）+ 规模
  performance: ["perf", "size"],
  // 可删减：入口/可达性、引用面、单实现抽象、残留痕迹——全在这一份事实里（不然每加一条线索就要改两处）
  deletable: ["deletable"],
  // 生命周期：常驻句柄与释放面（注册与注销成不成对；谁会决定宿主进程能不能退出）
  lifecycle: ["handles"],
  // 安全：五类形状线索（危险 API / 拼命令 / 秘密落点 / 危险默认值）——**结论要可控输入**，形状只是形状
  security: ["safety"],
  // 对外契约：包的对外面 + 公开导出面 + 协议定义点（版本范围与实装版本要对得上）
  contract: ["contracts"]
};
var STRATEGIES = Object.fromEntries(
  STRATEGY_IDS.map((id) => [
    id,
    {
      id,
      // 元数据（label / group / whenToUse）+ **面板也在读的同一份清单**；正文只在 method/ 里有一份。
      ...STRATEGY_META[id],
      ...STRATEGY_SKILLS[id],
      facts: FACTS_OF[id].map((factId) => ({ id: factId, label: FACT_PROVIDERS[factId]?.label ?? factId }))
    }
  ])
);
var strategyList = () => STRATEGY_IDS.map((id) => STRATEGIES[id]);
function strategyById(id) {
  const resolved = strategyIdOf(id);
  return resolved ? STRATEGIES[resolved] : void 0;
}

// src/pro-tester/analysis/collect.ts
function dedupeFacts(facts) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const fact of facts) {
    const key = `${fact.command}\0${fact.output}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fact);
  }
  return out;
}
async function collectProviderFacts(factId, scopes, source = createSourceAccess()) {
  const facts = [];
  const failed = [];
  const provider = FACT_PROVIDERS[factId];
  if (!provider) return { facts, failed: [{ provider: factId, reason: "\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E2A\u4E8B\u5B9E\u63D0\u4F9B\u65B9" }] };
  for (const scope of scopes) {
    try {
      facts.push(...await provider.collect(scope, source));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failed.push({ provider: factId, reason });
      facts.push({ command: `pro-tester:facts/${factId}`, output: `\u4E8B\u5B9E\u91C7\u96C6\u5931\u8D25\uFF1A${reason}`, exitCode: 1 });
    }
  }
  const scopeFiles = [...new Set(scopes.flatMap((scope) => scope.files))];
  const unreadable = source.unreadableOf(scopeFiles);
  if (unreadable.length) {
    const root = scopes[0]?.root ?? process.cwd();
    facts.push({
      command: "pro-tester:facts\uFF08\u8303\u56F4\u91CC\u8BFB\u4E0D\u4E86\u7684\u6E90\u6587\u4EF6\uFF1A\u4E0B\u9762\u6BCF\u4E00\u884C\u7684\u6587\u4EF6\u90FD\u6CA1\u6709\u8FDB\u5165\u4EFB\u4F55\u4E00\u4EFD\u4E8B\u5B9E\uFF09",
      output: unreadable.map(({ file, reason }) => `\u8BFB\u4E0D\u4E86\uFF0C\u672A\u8BA1\u5165\uFF1A${showPath(root, file)}\uFF1A${reason}`).join("\n"),
      exitCode: 0
    });
  }
  return { facts, failed };
}
function renderFacts(facts, limit = 6e3) {
  const blocks = [];
  let used = 0;
  for (const [index, fact] of facts.entries()) {
    const output = fact.output.length > 1800 ? `${fact.output.slice(0, 1800)}
\u2026\uFF08\u8F93\u51FA\u88AB\u622A\u65AD\uFF0C\u5B8C\u6574\u5185\u5BB9\u5728\u8BC1\u636E\u91CC\uFF09` : fact.output;
    const block = commandBlock({ index, command: fact.command, output, ...fact.exitCode === void 0 ? {} : { exitCode: fact.exitCode } });
    if (used + block.length > limit) {
      blocks.push(`\u2026\uFF08\u8FD8\u6709 ${facts.length - index} \u6761\u4E8B\u5B9E\u672A\u5728\u63D0\u793A\u8BCD\u91CC\u5C55\u5F00\uFF0C\u5B8C\u6574\u5185\u5BB9\u89C1 run \u7684\u8BC1\u636E\uFF09`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  return blocks.join("\n\n");
}

// src/pro-tester/analysis/scope.ts
import { existsSync as existsSync6 } from "node:fs";
import { dirname as dirname6, resolve as resolve5 } from "node:path";
function scopesOfRun(run3, cwd = process.cwd()) {
  const scopes = [];
  for (const target of run3.scope.targets ?? []) {
    const files = target.files.map((file) => resolve5(target.repo, file)).filter((file) => isFile(file));
    if (files.length) scopes.push({ root: target.repo, files, repoRoot: findRepoRoot(target.repo) });
  }
  if (scopes.length) return scopes;
  if (run3.scope.paths.length) {
    const files = [];
    let root = run3.scope.repo ? resolve5(run3.scope.repo) : void 0;
    for (const path of run3.scope.paths) {
      const abs = resolve5(run3.scope.repo ?? cwd, path);
      const isDir = isDirectory(abs);
      if (isDir) {
        files.push(...listFilesUnder(abs));
        root = root ?? abs;
      } else if (isSourceFile(abs)) {
        files.push(abs);
        root = root ?? dirname6(abs);
      }
    }
    if (files.length) {
      const unique = [...new Set(files)];
      scopes.push({ root: root ?? cwd, files: unique, repoRoot: findRepoRoot(run3.scope.repo ?? root ?? cwd) });
    }
  }
  if (scopes.length) return scopes;
  const repo = resolve5(run3.scope.repo ?? cwd);
  if (!existsSync6(repo)) return scopes;
  scopes.push({ root: repo, files: listFilesUnder(repo), repoRoot: findRepoRoot(repo) });
  return scopes;
}

// src/pro-tester/dispatch/schema.ts
var COMMANDS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["command", "output"],
    properties: {
      command: { type: "string" },
      exitCode: { type: "integer" },
      output: { type: "string" }
    }
  }
};
var CASE_FIELD_DOC = {
  code: "\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801\uFF08node:test \u98CE\u683C\uFF1Aimport + test(...) + \u65AD\u8A00\uFF09\u3002**\u4E0D\u662F\u63CF\u8FF0**\u2014\u2014\u5B83\u8981\u80FD\u771F\u8DD1\u8D77\u6765\u3002",
  target: "\u843D\u5230\u54EA\u4E2A\u6587\u4EF6\uFF08\u76F8\u5BF9\u4ED3\u5E93\u6839\uFF09\u3002\u4E0D\u7ED9\u5C31\u843D\u5230 .pro-tester/<\u8FD9\u6761\u53D1\u73B0\u7684 id>.test.mjs\uFF08\u7EAF JS\uFF0Cnode \u81EA\u5E26 --test \u5373\u53EF\u8DD1\uFF09\u3002",
  command: "\u8DD1\u5B83\u7684\u547D\u4EE4\u3002\u4E0D\u7ED9\u7528\u9ED8\u8BA4\uFF1A.mjs/.js \u2192 node --test <target>\uFF1B.ts/.tsx \u2192 node --import tsx --test <target>\u3002\u8981\u7528\u4ED3\u5E93\u81EA\u5DF1\u7684 runner\uFF08vitest/pnpm test\u2026\uFF09\u6216 import \u4ED3\u5E93\u7684 TS \u6E90\u7801\uFF0C\u5C31\u663E\u5F0F\u7ED9\u3002"
};
var CASE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["code"],
  properties: {
    code: { type: "string", description: CASE_FIELD_DOC.code },
    target: { type: "string", description: CASE_FIELD_DOC.target },
    command: { type: "string", description: CASE_FIELD_DOC.command }
  }
};
var JSON_DELIVERY_DISCIPLINE = [
  "## \u4EA4\u56DE JSON \u7684\u7EAA\u5F8B\uFF08**\u6574\u8F6E\u767D\u8DD1\u6700\u5E38\u89C1\u7684\u539F\u56E0**\uFF09",
  "- \u7ED3\u8BBA\u53EA\u5728**\u6700\u540E\u4E00\u6B21** `structured_output` \u8C03\u7528\u91CC\u4EA4\u56DE\uFF1A\u53C2\u6570\u5FC5\u987B\u662F**\u5408\u6CD5 JSON**\uFF0C\u522B\u5728\u524D\u540E\u52A0\u89E3\u91CA\u6027\u6587\u5B57\u3002",
  '- \u5B57\u7B26\u4E32\u5185\u90E8**\u4E0D\u8981\u51FA\u73B0\u6CA1\u8F6C\u4E49\u7684 ASCII \u53CC\u5F15\u53F7 `"`**\uFF1A\u4E2D\u6587\u5F15\u53F7\u7528 \u300C\u300D\uFF0C\u9700\u8981\u5F3A\u8C03\u7528 **\uFF1B\u4EE3\u7801\u91CC\u7684 `"` \u5FC5\u987B\u5199\u6210 `\\"`\u3002',
  "- \u4EE3\u7801/\u547D\u4EE4\u91CC\u7684\u6362\u884C\u5199\u6210 `\\n`\uFF08\u53CD\u659C\u6760 + n\uFF09\uFF0C\u4E0D\u8981\u771F\u7684\u6362\u884C\uFF1B\u53CD\u659C\u6760\u5199\u6210 `\\\\`\u3002",
  // 真事故：30 条检索命令里 18 条被写成 `…/skills/…`、`<包名>/skills/…`、"… 的 web-info-search/search.sh"——
  // 报告里谁都照着跑不起来，而"能照着复现"正是证据的硬要求。
  "- **\u547D\u4EE4\u9010\u5B57\u7C98\u8D34**\uFF1A\u8DD1\u7684\u662F\u4EC0\u4E48\u5C31\u5199\u4EC0\u4E48\uFF08\u542B\u5B8C\u6574\u8DEF\u5F84\u4E0E\u53C2\u6570\uFF09\uFF0C\u4E0D\u8BB8\u5199 `\u2026`\u3001`...`\u3001`<\u5305\u540D>`\u3001\u4E2D\u6587\u8F6C\u8FF0\u3002\u7F29\u5199\u7684\u547D\u4EE4\u7B49\u4E8E\u6CA1\u6709\u8BC1\u636E\u3002",
  "- \u6BCF\u4E2A\u5B57\u6BB5\u90FD**\u77ED**\uFF1A`cause` / `fix` / `test` / `observed` \u5404\u63A7\u5236\u5728 300 \u5B57\u4EE5\u5185\uFF0C`case.code` \u63A7\u5236\u5728 30 \u884C\u4EE5\u5185\u3002",
  "  \u957F\u5185\u5BB9\u4E0D\u662F\u4E0D\u80FD\u5199\uFF0C\u800C\u662F**\u522B\u585E\u8FDB\u8FD9\u4E00\u4EFD JSON**\u2014\u2014\u5199\u8FDB\u62A5\u544A/\u6587\u4EF6\u91CC\uFF0CJSON \u91CC\u53EA\u7559\u7ED3\u8BBA\u4E0E\u843D\u70B9\u3002",
  "- \u4EA4\u56DE\u524D\u81EA\u5DF1\u626B\u4E00\u904D\uFF1A`{` / `}`\u3001`[` / `]` \u914D\u5E73\uFF0C\u6700\u540E\u4E00\u4E2A `}` \u5173\u6389\u6574\u4E2A\u5BF9\u8C61\u3002"
].join("\n");

// src/pro-tester/dispatch/check.ts
var MAX_EVIDENCE_CHARS = 900;
function renderCheckEvidence(evidence) {
  if (!evidence.length) return ["\uFF08\u8FD9\u6761\u53D1\u73B0\u6CA1\u6709\u5F52\u6863\u8BC1\u636E\uFF1A\u5F53\u65F6\u53EA\u8BFB\u8FC7\u4EE3\u7801\u3002\u590D\u6838\u65F6\u8BF7\u81EA\u5DF1\u627E\u5230\u53EF\u6267\u884C\u7684\u68C0\u67E5\u65B9\u5F0F\u3002\uFF09"];
  return evidence.map((item, index) => {
    const output = item.output.length > MAX_EVIDENCE_CHARS ? `${item.output.slice(0, MAX_EVIDENCE_CHARS)}
\u2026\uFF08\u622A\u65AD\uFF09` : item.output;
    return commandBlock({ index, command: item.command, output, ...item.exitCode === void 0 ? {} : { exitCode: item.exitCode } });
  });
}
function checkPrompt(input) {
  const finding = input.finding;
  return [
    `\u4F60\u5728\u505A\u4E00\u6B21**\u590D\u6838**\uFF1A\u6D4B\u8BD5\u300C${input.runTitle}\u300D\u91CC\u7684\u4E00\u6761\u5F85\u68C0\u67E5\u9879\uFF0C\u53EA\u56DE\u7B54\u5B83**\u73B0\u5728\u8FD8\u6210\u4E0D\u6210\u7ACB**\u3002`,
    `\u8303\u56F4\uFF1A${input.scope}`,
    "",
    "## \u5F85\u68C0\u67E5\u9879",
    `- \u6807\u9898\uFF1A${finding.title}`,
    `- \u7C7B\u522B / \u4E25\u91CD\u5EA6\uFF1A${finding.kind} / ${finding.severity}`,
    finding.where ? `- \u4F4D\u7F6E\uFF1A${finding.where}` : "",
    `- \u5F53\u65F6\u7684\u6839\u56E0\u5224\u65AD\uFF1A${finding.cause}`,
    finding.expected ? `- \u671F\u671B\uFF1A${finding.expected}` : "",
    finding.observed ? `- \u5F53\u65F6\u89C2\u5BDF\u5230\u7684\uFF1A${finding.observed}` : "",
    finding.repro.length ? `- \u590D\u73B0\u6B65\u9AA4\uFF1A${finding.repro.join(" / ")}` : "",
    "",
    "## \u5F53\u65F6\u7684\u8BC1\u636E\uFF08\u7167\u7740\u5B83\u91CD\u65B0\u8DD1\u4E00\u904D\uFF09",
    ...input.evidence,
    "",
    "## \u89C4\u77E9",
    "- **\u53EA\u56DE\u7B54\u8FD9\u4E00\u6761**\uFF1A\u91CD\u65B0\u6267\u884C\u90A3\u4E2A\u590D\u73B0\uFF08\u6216\u7B49\u4EF7\u7684\u68C0\u67E5\uFF09\uFF0C\u770B\u73B0\u8C61\u662F\u5426\u8FD8\u51FA\u73B0\uFF1B",
    "- **\u4E0D\u8981\u63D0\u51FA\u65B0\u95EE\u9898\u3001\u4E0D\u8981\u5199 findings**\u2014\u2014\u4F60\u7684\u8F93\u51FA\u5951\u7EA6\u91CC\u6CA1\u6709\u90A3\u6837\u7684\u5B57\u6BB5\uFF1B",
    "- `status` \u53EA\u80FD\u662F `fixed`\uFF08\u73B0\u8C61\u4E0D\u518D\u51FA\u73B0\uFF09| `unfixed`\uFF08\u4ECD\u7136\u51FA\u73B0\uFF09| `unclear`\uFF08\u62FF\u4E0D\u51C6\uFF0C\u6BD4\u5982\u547D\u4EE4\u8DD1\u4E0D\u8D77\u6765\uFF09| `obsolete`\uFF08\u539F\u573A\u666F\u5DF2\u53D8\uFF0C\u89C1\u4E0B\uFF09\uFF1B",
    "- \u8BF4 `fixed` / `unfixed` / `obsolete` \u90FD\u5FC5\u987B\u5E26\u4E0A\u4F60\u8DD1\u7684\u547D\u4EE4\u4E0E\u771F\u5B9E\u8F93\u51FA\uFF1B\u62FF\u4E0D\u51C6\u5C31\u5199 `unclear`\uFF0C\u4E0D\u8981\u731C\u3002",
    "- **\u539F\u5224\u636E\u53EF\u80FD\u5DF2\u7ECF\u53D8\u4E86**\uFF1A\u4FEE\u590D/\u91CD\u6784\u4E4B\u540E\uFF0C\u5F53\u65F6\u7684\u4F4D\u7F6E\u3001\u6587\u4EF6\u3001\u63A5\u53E3\u53EF\u80FD\u5DF2\u7ECF\u4E0D\u5B58\u5728\u3002\u5982\u679C\u4F60\u80FD\u7528\u547D\u4EE4\u8BC1\u660E",
    '  "\u539F\u6765\u7684\u5224\u636E/\u4F4D\u7F6E\u6CA1\u6709\u4E86"\uFF08\u6587\u4EF6\u88AB\u5220\u3001\u7B26\u53F7\u88AB\u6539\u540D\u3001\u63A5\u53E3\u6574\u4F53\u6362\u6389\uFF09\uFF0C\u5C31\u9009 `obsolete`\uFF0C\u5E76\u5728 note \u91CC\u5199\u6E05',
    '  "\u539F\u6765\u7684\u4EC0\u4E48\u4E0D\u5B58\u5728\u4E86\u3001\u73B0\u5728\u662F\u4EC0\u4E48\u5F62\u72B6"\u2014\u2014\u5177\u4F53\u5230**\u65B0\u7684\u4F4D\u7F6E / \u540D\u5B57 / \u63A5\u53E3**\uFF08\u6539\u540D\u4E86\u5199\u660E\u6539\u6210\u4EC0\u4E48\uFF09\u3002',
    "  \u8FD9\u53E5\u8BF4\u660E\u4F1A\u88AB\u5E26\u53BB\u300C\u5F00\u59CB\u4FEE\u590D\u300D\uFF1A\u4FEE\u7684\u4EBA\u53EA\u6709\u5B83\uFF0C\u624D\u80FD\u6309\u65B0\u573A\u666F\u5224\u65AD\u8FD9\u6761\u95EE\u9898\u662F\u5426\u8FD8\u5728\u3002",
    "  **\u4E0D\u8981**\u8D81\u673A\u8BC4\u5BA1\u65B0\u4EE3\u7801\u3001\u4E0D\u8981\u63D0\u51FA\u65B0\u95EE\u9898\u2014\u2014\u4F60\u53EA\u56DE\u7B54\u8FD9\u4E00\u6761\u3002",
    "- `obsolete` \u4E0D\u662F\u9003\u751F\u95E8\uFF1A\u53EA\u662F\u547D\u4EE4\u8DD1\u4E0D\u8D77\u6765 / \u6CA1\u770B\u61C2\uFF0C\u5199 `unclear`\uFF1B\u73B0\u8C61\u8FD8\u5728\u5199 `unfixed`\uFF1B\u73B0\u8C61\u6D88\u5931\u5199 `fixed`\u3002",
    "",
    "## \u8F93\u51FA\u5951\u7EA6\uFF08\u5FC5\u987B\u662F\u8FD9\u4E2A JSON\uFF0C\u4E0D\u8981\u52A0\u89E3\u91CA\u6027\u524D\u540E\u6587\uFF09",
    "```json",
    JSON.stringify(
      {
        findingId: finding.id,
        status: "fixed | unfixed | unclear | obsolete",
        note: "\u4E00\u53E5\u8BDD\u8BF4\u660E\u4E3A\u4EC0\u4E48\u662F\u8FD9\u4E2A\u7ED3\u8BBA",
        commandsRun: [{ command: "\u91CD\u65B0\u8DD1\u7684\u547D\u4EE4", exitCode: 0, output: "\u5B83\u771F\u5B9E\u7684\u8F93\u51FA" }]
      },
      null,
      2
    ),
    "```",
    "",
    // 交回纪律：复核的 JSON 比探针小得多，但"没转义的双引号"是同一个坑（见 schema.ts 的说明）。
    JSON_DELIVERY_DISCIPLINE,
    // 自校那一步：复核同样要先写成文件校一遍再交回。
    ...input.contractCheck ? ["", input.contractCheck] : []
  ].filter(Boolean).join("\n");
}
var CHECK_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findingId", "status", "commandsRun"],
  properties: {
    findingId: { type: "string" },
    // 取值清单取 domain 那一份：契约与标签表、读盘守卫是同一份名单（加一个状态不会只改一处）。
    status: { type: "string", enum: CHECK_STATUSES },
    note: { type: "string" },
    commandsRun: COMMANDS_SCHEMA
  }
};
function buildCheckTasks(run3, findingIds, contractCheckFor) {
  const tasks = [];
  const unknown = [];
  for (const findingId of findingIds) {
    const finding = run3.findings.find((item) => item.id === findingId);
    if (!finding) {
      unknown.push(findingId);
      continue;
    }
    tasks.push({
      label: `\u590D\u6838\uFF1A${finding.title.slice(0, 36)}`,
      area: finding.where ?? finding.area,
      prompt: checkPrompt({
        runTitle: run3.title,
        scope: describeScope(run3.scope),
        finding,
        evidence: renderCheckEvidence(run3.evidence.filter((item) => finding.evidenceIds.includes(item.id))),
        ...contractCheckFor ? { contractCheck: contractCheckFor(finding) } : {}
      }),
      checkOf: finding.id
    });
  }
  return { tasks, unknown };
}

// src/pro-tester/method/skill.ts
var FRESHNESS_DISCIPLINE = [
  '**\u65F6\u6548\u6027\u6838\u5BF9\uFF08\u6BCF\u4E2A\u65B9\u5411\u90FD\u8981\u505A\uFF0C\u4E0D\u662F\u53EA\u770B\u6027\u80FD\uFF09**\uFF1A\u51E1\u662F\u7ED3\u8BBA\u4F9D\u8D56"\u6846\u67B6\u7684\u6700\u4F73\u5B9E\u8DF5"\u6216"\u5E95\u5C42 API \u73B0\u5728\u600E\u4E48\u7528"\u7684\uFF0C',
  '\u6309**\u5F53\u524D\u8FD0\u884C\u65F6/\u7248\u672C**\u7684\u5B98\u65B9\u6587\u6863\u6216\u6743\u5A01\u6765\u6E90\u6838\u4E00\u6B21\u2014\u2014\u8FD9\u4E9B\u4E0D\u5728\u88AB\u6D4B\u4ED3\u5E93\u91CC\uFF0C\u8BFB\u4EE3\u7801\u8BFB\u4E0D\u51FA"\u8FD9\u4E2A\u5047\u8BBE\u4ECA\u5929\u8FD8\u6210\u4E0D\u6210\u7ACB"\u3002',
  '\u5F15\u7528\u8981\u5E26\u6765\u6E90\uFF08\u94FE\u63A5\u6216\u6807\u9898 + \u7248\u672C/\u65E5\u671F\uFF09\uFF1B**\u68C0\u7D22\u4E0D\u5230\u6743\u5A01\u8BF4\u6CD5\u5C31\u5982\u5B9E\u8BF4"\u6CA1\u68C0\u7D22\u5230\uFF0C\u6309\u7B2C\u4E00\u6027\u539F\u7406\u8BBA\u8BC1"**\uFF0C\u4E0D\u8981\u7F16\u4E00\u4E2A"\u4E1A\u754C\u5171\u8BC6"\uFF1B',
  '**\u68C0\u7D22\u7ED3\u8BBA\u4E0D\u80FD\u66FF\u4EE3\u5B9E\u6D4B**\uFF1A\u5B83\u53EA\u56DE\u7B54"\u8FD9\u662F\u4E0D\u662F\u73B0\u5728\u7684\u63A8\u8350\u505A\u6CD5"\uFF0C\u4E0D\u56DE\u7B54"\u8FD9\u91CC\u5230\u5E95\u574F\u4E0D\u574F"\u2014\u2014\u540E\u8005\u8981\u4F60\u81EA\u5DF1\u7684\u547D\u4EE4\u3002',
  "\u68C0\u7D22\u65F6\u4E0D\u8981\u5916\u4F20\u88AB\u6D4B\u4ED3\u5E93\u7684\u654F\u611F\u5185\u5BB9\uFF08\u5BC6\u94A5\u3001\u79C1\u6709\u4EE3\u7801\u7247\u6BB5\u3001\u5185\u90E8\u547D\u540D\uFF09\uFF0C\u53EA\u53D1\u6280\u672F\u95EE\u9898\u3002",
  // 会话里那份 `web-info-search` skill 与插件自带的脚本是**同一份东西**（同名、同源、都走阿里云 IQS）：
  // 主对话能加载 skill，探针（子代理）没有 skill 通道——它们拿的是宿主给的那条命令。
  "**\u600E\u4E48\u641C**\uFF1A\u4E3B\u5BF9\u8BDD\u91CC\u4F18\u5148\u52A0\u8F7D `web-info-search` skill\uFF08\u90A3\u5957\u811A\u672C\u4E0E\u63D2\u4EF6\u81EA\u5E26\u7684\u662F\u540C\u4E00\u4EFD\uFF09\uFF1B\u63A2\u9488\u6CA1\u6709 skill \u901A\u9053\uFF0C",
  '\u76F4\u63A5\u7528\u5BBF\u4E3B\u5728\u63D0\u793A\u8BCD\u91CC\u7ED9\u7684\u90A3\u6761\u68C0\u7D22\u547D\u4EE4\u3002**\u547D\u4EE4\u9010\u5B57\u7C98\u8D34**\uFF08\u4E0D\u8BB8 `\u2026`/`<\u5305\u540D>`/\u4E2D\u6587\u8F6C\u8FF0\uFF09\uFF1A\u7F29\u5199\u7684\u547D\u4EE4\u62A5\u544A\u91CC\u4F1A\u88AB\u6807\u6210"\u4E0D\u53EF\u590D\u8DD1"\u3002'
].join("\n");
var CASE_DISCIPLINE = [
  "**\u6BCF\u4E00\u4E2A\u65B9\u5411\u90FD\u8981\u5C3D\u53EF\u80FD\u7ED9\u51FA\u53EF\u6267\u884C\u7684\u7528\u4F8B**\uFF08\u4E0D\u662F\u63CF\u8FF0\uFF09\uFF1A\u7ED9\u5B83 `case`\u2014\u2014`code`\uFF08`node:test` \u98CE\u683C\uFF1Aimport + test(...) + \u65AD\u8A00\uFF09\u3001",
  "`target`\uFF08\u843D\u5230\u54EA\u4E2A\u6587\u4EF6\uFF09\u3001`command`\uFF08\u600E\u4E48\u8DD1\uFF09\u3002\u5BBF\u4E3B\u4F1A\u5728\u88AB\u6D4B\u4ED3\u5E93\u91CC\u628A\u5B83\u843D\u76D8\u771F\u8DD1\uFF0C\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\uFF0C\u9762\u677F\u4E0A\u8FD9\u6761\u53D1\u73B0\u5E26\u300C\u8DD1\u7528\u4F8B\u300D\u3002",
  "\u7528\u4F8B\u65AD\u8A00\u7684\u662F**\u6B63\u786E\u884C\u4E3A**\uFF1A\u8DD1\u51FA\u6765**\u5931\u8D25 = \u73B0\u8C61\u88AB\u6293\u4F4F\u4E86**\uFF08\u90A3\u6BB5\u8F93\u51FA\u5C31\u662F\u8BC1\u636E\uFF09\uFF1B\u8DD1\u51FA\u6765\u901A\u8FC7 = \u8FD9\u6761\u8DEF\u5F84\u5F53\u524D\u6CA1\u95EE\u9898\uFF08\u53EF\u80FD\u5DF2\u7ECF\u4FEE\u597D\uFF09\u3002",
  "\u7ED9\u4E0D\u51FA\u7528\u4F8B\u7684\uFF08\u7EAF\u7ED3\u6784\u5224\u65AD\uFF1A\u804C\u8D23\u653E\u9519\u5C42\u3001\u91CD\u590D\u5B9E\u73B0\u3001\u7F3A\u4E00\u6761\u94FE\u8DEF\uFF09\uFF0C\u8981\u5728 `test` \u91CC\u8BF4\u6E05\u4E3A\u4EC0\u4E48\u5199\u4E0D\u51FA\u7528\u4F8B\uFF0C",
  '\u6216\u8005\u9000\u4E00\u6B65\u7ED9\u4E00\u6761**\u80FD\u8DD1\u7684\u89C2\u5BDF\u547D\u4EE4**\uFF08\u6570\u8C03\u7528\u70B9\u3001\u628A\u4E24\u4EFD\u5B9E\u73B0\u7684\u503C\u5404\u6253\u4E00\u904D\uFF09\u2014\u2014"\u7ED9\u4E0D\u51FA"\u4E0D\u7B49\u4E8E"\u968F\u4FBF\u5199\u4E00\u53E5"\u3002'
].join("\n");
var EVIDENCE_DISCIPLINE = [
  '**\u6CA1\u6709\u8DD1\u8FC7\u7684\uFF0C\u4E0D\u53EB\u53D1\u73B0\uFF0C\u53EB\u6000\u7591\u3002** \u4E00\u6761\u53D1\u73B0\u8981\u4E48\u5E26\u4E0A"\u6211\u6267\u884C\u7684\u547D\u4EE4 + \u5B83\u771F\u5B9E\u5410\u51FA\u6765\u7684\u8F93\u51FA"\uFF0C\u8981\u4E48\u88AB\u6807\u6210"\u4EC5\u9759\u6001"\u3002',
  '\u8BFB\u4EE3\u7801\u53EA\u80FD\u5F97\u51FA**\u6000\u7591**\u3002\u6000\u7591\u6709\u4EF7\u503C\uFF0C\u4F46\u5B83\u8FDB\u7684\u662F\u62A5\u544A\u91CC\u5355\u72EC\u4E00\u533A\uFF0C\u6807\u9898\u5C31\u662F"\u672A\u9A8C\u8BC1\u7684\u6000\u7591"\uFF0C\u4E0D\u662F bug \u5217\u8868\u3002',
  '\u4E0D\u63A5\u53D7"\u5E94\u8BE5\u4F1A"\u3001"\u53EF\u80FD\u5B58\u5728"\u3001"\u770B\u8D77\u6765\u50CF"\u4F5C\u4E3A\u6839\u56E0\u3002\u6839\u56E0\u8981\u843D\u5230 `\u6587\u4EF6:\u884C` \u4E0E\u90A3\u4E00\u53E5\u5224\u65AD\u4E0A\u3002',
  "**\u4E0D\u8BB8\u4E3A\u4E86\u8BA9\u62A5\u544A\u597D\u770B\u800C\u7F16\u8F93\u51FA\u3002** \u547D\u4EE4\u6CA1\u8DD1\u901A\u5C31\u5199\u547D\u4EE4\u6CA1\u8DD1\u901A\u2014\u2014\u90A3\u672C\u8EAB\u5E38\u5E38\u662F\u6700\u6709\u4EF7\u503C\u7684\u53D1\u73B0\u3002",
  '\u6570\u5B57\u8981\u80FD\u88AB\u522B\u4EBA\u590D\u7B97\uFF1A\u8BF4"17 \u5904"\uFF0C\u5C31\u7ED9\u51FA\u8FD9 17 \u5904\u662F\u600E\u4E48\u6570\u51FA\u6765\u7684\uFF08\u547D\u4EE4 + \u7ED3\u679C\uFF09\u3002',
  // 用词纪律也放在这里（不是只放在 SKILL_BODY）：**探针的提示词里嵌的是这一份**，
  // 而发现是探针写的——结论里冒出"夹具""跑成"这种词，根子就在这里没约束。
  //
  // 时效性核对的**规则**同样放在这里（上面那段 `FRESHNESS_DISCIPLINE`）：它是每个方向共有的，
  // 不是性能方向的私货。`method/` 层按架构守卫只能依赖自身，所以规则只能写在本文件里；
  // 探针提示词拿到的"怎么做"由 `dispatch/prompt.ts` 拼上（`method/freshness.ts` 渲染文案 +
  // `analysis/web-scripts.ts` 解析脚本路径）。
  FRESHNESS_DISCIPLINE,
  // 同理：「用用例证明」也是每个方向共有的纪律，不是某个方向的私货。
  CASE_DISCIPLINE,
  '**\u7528\u8BCD**\uFF1A\u72B6\u6001\u53EA\u8BF4"\u5DF2\u5B8C\u6210 / \u6267\u884C\u4E2D / \u5931\u8D25 / \u672A\u6267\u884C"\uFF1B`test/helpers/*` \u8FD9\u7C7B\u662F"\u6D4B\u8BD5\u8F85\u52A9\u4EE3\u7801\uFF08fixtures\uFF09"\uFF0C\u4E0D\u8981\u5199"\u5939\u5177"\uFF0C\u4E5F\u4E0D\u8981\u628A\u5B83\u5F53\u6210\u88AB\u6D4B\u5BF9\u8C61\u5199\u8FDB\u7ED3\u8BBA\uFF1B\u7528\u6807\u51C6\u8F6F\u4EF6\u5DE5\u7A0B\u8BCD\uFF08\u65AD\u8A00\u3001\u5951\u7EA6\u3001\u5E42\u7B49\u3001\u56DE\u5F52\u6D4B\u8BD5\u3001\u6D4B\u8BD5\u66FF\u8EAB\u2026\uFF09\uFF0C\u522B\u81EA\u521B\u8BD1\u540D\u3002'
].join("\n");
var QUESTION_CLASSES = [
  '**\u62BD\u8C61\u5206\u5C42\u9519\u8BEF\u6216\u7F3A\u5931**\uFF1A\u8BE5\u5728\u5E95\u5C42\u590D\u7528\u7684\u89C4\u5219\u88AB\u590D\u5236\u5230\u4E0A\u5C42\uFF1B\u6216\u8005\u53CD\u8FC7\u6765\uFF0C\u4E1A\u52A1\u89E6\u53D1\u88AB\u585E\u8FDB\u5E95\u5C42\u3002\u5224\u65AD\u6807\u51C6\u662F"\u540C\u4E00\u6761\u89C4\u5219\u6709\u51E0\u4E2A\u5B9A\u4E49\u3001\u8C01\u8D1F\u8D23\u5B83\u4EEC\u4E00\u81F4"\u3002',
  "**\u8BBE\u8BA1\u6A21\u5F0F\u9519\u8BEF**\uFF1A\u4E3A\u4E00\u4E2A\u9700\u6C42\u5F15\u5165\u4E86\u4E24\u5957\u673A\u5236\uFF1B\u6216\u8005\u8BE5\u6709\u7684\u63A5\u7F1D\uFF08\u7B56\u7565\u3001\u6CE8\u518C\u8868\u3001\u5355\u4E00\u5165\u53E3\uFF09\u4E0D\u5B58\u5728\uFF0C\u4E8E\u662F\u6BCF\u52A0\u4E00\u4E2A\u5206\u652F\u5C31\u8981\u6539 N \u5904\u3002",
  "**\u91CD\u590D\u4EE3\u7801**\uFF1A\u540C\u4E00\u6982\u5FF5\u7684\u591A\u4EFD\u5B9E\u73B0\uFF0C\u5C24\u5176\u662F**\u5DF2\u7ECF\u5206\u53C9**\u7684\u90A3\u79CD\u2014\u2014\u4E24\u4EFD\u770B\u8D77\u6765\u4E00\u6837\u4F46\u5224\u636E\u4E0D\u540C\uFF0C\u90A3\u662F\u6B63\u5728\u53D1\u751F\u7684 bug\uFF0C\u4E0D\u662F\u5C06\u6765\u53EF\u80FD\u53D1\u751F\u3002",
  '**\u884C\u4E3A\u4E0E\u58F0\u79F0\u4E0D\u4E00\u81F4**\uFF08\u65B9\u5411 id \u662F `behavior`\uFF1B\u53D1\u73B0\u7C7B\u522B `implementation` \u8BF4\u7684\u662F"\u4EE3\u7801\u5C42\u9762\u7684\u5B9E\u73B0\u95EE\u9898"\uFF0C\u4E24\u56DE\u4E8B\uFF09\uFF1A\u8FB9\u754C\u3001\u5E76\u53D1\u3001\u9519\u8BEF\u8DEF\u5F84\u3001\u72B6\u6001\u673A\u975E\u6CD5\u8F6C\u79FB\u3001\u5E42\u7B49\u6027\uFF08**\u53E5\u67C4\u7684\u91CA\u653E\u672C\u8EAB**\u5F52\u300C\u751F\u547D\u5468\u671F\u300D\uFF1A\u8FD9\u91CC\u53EA\u770B"\u91CA\u653E\u7684\u65F6\u673A\u4E0E\u987A\u5E8F\u5BF9\u4E0D\u5BF9\u3001\u9519\u8BEF\u8DEF\u5F84\u4E0A\u6709\u6CA1\u6709\u6F0F\u653E"\uFF09\u3002',
  '**\u751F\u547D\u5468\u671F**\uFF1A\u6CE8\u518C\u4E86\u5E38\u9A7B\u53E5\u67C4\uFF08\u5B9A\u65F6\u5668\u3001\u957F\u8FDE\u63A5\u3001\u76D1\u542C\u5668\u3001\u5B50\u8FDB\u7A0B\uFF09\u4E4B\u540E\u8C01\u5728\u4EC0\u4E48\u65F6\u5019\u91CA\u653E\u5B83\u2014\u2014\u7B54\u4E0D\u4E0A\u6765\uFF0C\u5B83\u5C31\u4F1A\u51B3\u5B9A\u5BBF\u4E3B\u8FDB\u7A0B\u80FD\u4E0D\u80FD\u5E72\u51C0\u9000\u51FA\uFF08\u91CD\u8F7D/\u91CD\u542F\u540E\u7559\u4E0B\u50F5\u5C38\u5B9E\u4F8B\uFF0C\u5360\u7740\u7AEF\u53E3\u4E0E\u8EAB\u4EFD\uFF09\u3002\u5224\u636E\u662F"\u8DD1\u5B8C\u5168\u90E8 disposer \u4E4B\u540E\u8FDB\u7A0B\u80FD\u4E0D\u80FD\u81EA\u5DF1\u9000\u51FA"\uFF0C\u4E0D\u662F"\u770B\u8D77\u6765\u91CA\u653E\u4E86"\u3002',
  "**\u6D4B\u8BD5\u7F3A\u53E3**\uFF1A\u54EA\u6761\u771F\u5B9E\u8DEF\u5F84\u6CA1\u6709\u4EFB\u4F55\u6D4B\u8BD5\u8986\u76D6\uFF1B\u54EA\u6761\u6D4B\u8BD5\u5176\u5B9E\u4EC0\u4E48\u90FD\u6CA1\u65AD\u8A00\u3002",
  "**\u53EF\u8FD0\u7EF4\u6027**\uFF1A\u51FA\u9519\u65F6\u65E5\u5FD7\u91CC\u6709\u6CA1\u6709\u8DB3\u591F\u4FE1\u606F\u5B9A\u4F4D\uFF1B\u5931\u8D25\u662F\u5426\u4F1A\u9759\u9ED8\uFF08\u8FD9\u662F\u6700\u8D35\u7684\u4E00\u7C7B\uFF09\u3002",
  "**\u6027\u80FD**\uFF1A\u70ED\u70B9\u8DEF\u5F84\u4E0A\u6709\u6CA1\u6709\u6D6A\u8D39\uFF08\u540C\u6B65 IO\u3001\u5FAA\u73AF\u91CC\u4E32\u884C\u7B49\u5F85\u3001O(n\xB2) \u67E5\u627E\u3001\u53EA\u589E\u4E0D\u51CF\u7684\u5BB9\u5668\u3001\u6574\u4EFD\u8BFB\u5165\u5185\u5B58\uFF09\uFF1B\u5199\u6CD5\u662F\u4E0D\u662F\u5F53\u524D\u8FD0\u884C\u65F6/\u7248\u672C\u4E0B\u7684\u6700\u4F73\u5B9E\u8DF5\u3002**\u6162\u4E0D\u6162\u7528\u672C\u5730\u8BC1\u636E\u8BF4\uFF08\u5B9E\u6D4B\u6216\u91CF\u7EA7\u63A8\u7B97\uFF09\uFF0C\u662F\u4E0D\u662F\u6700\u4F73\u5B9E\u8DF5\u6309\u7EAA\u5F8B\u91CC\u7684\u300C\u65F6\u6548\u6027\u6838\u5BF9\u300D\u6838\u4E00\u6B21\u5E76\u5E26\u6765\u6E90**\uFF08\u8FD9\u4E00\u6B65\u662F\u6BCF\u4E2A\u65B9\u5411\u5171\u6709\u7684\uFF0C\u4E0D\u53EA\u770B\u6027\u80FD\uFF09\u3002",
  '**\u53EF\u5220\u51CF**\uFF1A\u8FD9\u5757\u4EE3\u7801\u8FD8\u6709\u4EBA\u7528\u5417\u2014\u2014\u6CA1\u6709\u4EFB\u4F55\u8FD0\u884C\u671F\u8DEF\u5F84 import \u5F97\u5230\u7684\u6587\u4EF6/\u5BFC\u51FA\u3001\u53EA\u6709\u4E00\u4E2A\u5B9E\u73B0\u8005\u53C8\u6CA1\u6709\u6D4B\u8BD5\u66FF\u8EAB\u7684\u62BD\u8C61\u3001\u642C\u7A7A\u4E4B\u540E\u7559\u4E0B\u7684\u6B8B\u7559\uFF08\u6807\u8BB0\u3001\u88AB\u6CE8\u91CA\u6389\u7684\u4EE3\u7801\u3001\u7EAF\u8F6C\u53D1\u6587\u4EF6\uFF09\u3002**\u8D70\u4E0D\u5230 \u2260 \u6B7B\u4EE3\u7801**\uFF1A\u5148\u6392\u9664\u6309\u540D\u5B57\u52A0\u8F7D\u3001\u914D\u7F6E\u4E0E\u6587\u6863\u91CC\u7684\u5B57\u7B26\u4E32\u5F15\u7528\uFF0C\u8BC1\u636E\u662F"\u5220\u6389\u540E\u5168\u91CF\u6D4B\u8BD5\u4ECD\u7136\u7EFF"\uFF0C\u4E0D\u662F"\u6211\u8BF4\u5B83\u6CA1\u88AB\u5F15\u7528"\u3002'
].join("\n");
var TASK_SHAPES = [
  "**\u590D\u73B0**\uFF1A\u6309\u58F0\u79F0\u7684\u884C\u4E3A\u8DD1\u4E00\u904D\u771F\u5B9E\u8DEF\u5F84\uFF0C\u8BB0\u5F55\u5B9E\u9645\u7ED3\u679C\u3002",
  "**\u8FB9\u754C\u63A2\u6D4B**\uFF1A\u6784\u9020\u6781\u7AEF\u8F93\u5165\uFF08\u7A7A\u3001\u8D85\u957F\u3001\u5E76\u53D1\u3001\u9519\u8BEF\u8FD4\u56DE\u503C\u3001\u4E2D\u65AD\uFF09\uFF0C\u770B\u5B83\u662F\u5426\u5B88\u4F4F\u3002",
  "**\u7ED3\u6784\u5BA1\u8BA1**\uFF1A\u627E\u540C\u4E00\u6982\u5FF5\u7684\u591A\u4EFD\u5B9A\u4E49/\u591A\u5904\u5224\u636E\uFF0C\u5E76**\u9A8C\u8BC1\u5B83\u4EEC\u4ECA\u5929\u662F\u5426\u5DF2\u5206\u53C9**\uFF08\u8DD1\u51FA\u4E24\u79CD\u7ED3\u679C\u624D\u7B97\uFF09\u3002",
  "**\u6D4B\u8BD5\u5BA1\u8BA1**\uFF1A\u627E\u51FA\u6CA1\u6709\u4EFB\u4F55\u65AD\u8A00\u3001\u6216\u65AD\u8A00\u4E0E\u6D4B\u8BD5\u540D\u65E0\u5173\u7684\u6D4B\u8BD5\uFF1B\u627E\u51FA\u660E\u663E\u8BE5\u6709\u6D4B\u8BD5\u5374\u5B8C\u5168\u6CA1\u6709\u7684\u8DEF\u5F84\u3002"
].join("\n");
var REPORT_OUTLINE = [
  "\u8303\u56F4\u4E0E\u7ED3\u8BBA\uFF08\u4E00\u53E5\u8BDD\uFF09\uFF0C\u4EE5\u53CA**\u5DF2\u9A8C\u8BC1/\u4EC5\u9759\u6001\u7684\u6BD4\u4F8B**",
  "\u53EF\u590D\u73B0 bug \u5217\u8868\uFF1A\u6BCF\u6761 = \u73B0\u8C61 \xB7 \u590D\u73B0\u547D\u4EE4 \xB7 \u89C2\u5BDF\u8F93\u51FA \xB7 \u671F\u671B \xB7 \u6839\u56E0(file:line) \xB7 \u4FEE\u590D\u5EFA\u8BAE \xB7 \u80FD\u6293\u4F4F\u5B83\u7684\u6D4B\u8BD5",
  '\u67B6\u6784\u95EE\u9898\uFF1A\u62BD\u8C61\u5206\u5C42 / \u8BBE\u8BA1\u6A21\u5F0F / \u91CD\u590D\u4EE3\u7801\uFF0C\u540C\u6837\u8981\u6709\u8BC1\u636E\u6216\u660E\u786E\u6807\u6CE8"\u4EC5\u9759\u6001"',
  "\u5355\u6D4B\u65B9\u6848\u4E0E\u7AEF\u5230\u7AEF\u65B9\u6848\uFF08\u4E00\u6761\u4E00\u6761\uFF0C\u80FD\u7167\u7740\u5199\uFF09",
  "\u672A\u9A8C\u8BC1\u7684\u6000\u7591\uFF08**\u4E0E\u4E0A\u9762\u7684 bug \u5217\u8868\u5206\u5F00**\uFF0C\u4E0D\u8981\u6DF7\uFF09",
  "\u8BC1\u636E\u9644\u5F55\uFF1A\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF08\u53EF\u590D\u7B97\uFF09"
].join("\n");
var SKILL_BODY = `# \u505A\u4E00\u4E2A\u4F18\u79C0\u7684\u6D4B\u8BD5\u5F00\u53D1\u5DE5\u7A0B\u5E08

\u76EE\u6807\u4E0D\u662F"\u591A\u5199\u51E0\u4E2A\u6D4B\u8BD5"\uFF0C\u800C\u662F**\u7528\u771F\u5B9E\u8DD1\u51FA\u6765\u7684\u8BC1\u636E\uFF0C\u8BF4\u51FA\u7CFB\u7EDF\u771F\u6B63\u7684\u95EE\u9898**\u2014\u2014\u67B6\u6784\u4E0A\u7684\u3001\u5B9E\u73B0\u4E0A\u7684\uFF0C
\u5E76\u4E14\u7ED9\u51FA\u522B\u4EBA\u80FD\u7167\u7740\u590D\u73B0\u3001\u7167\u7740\u6392\u67E5\u7684\u7ED3\u8BBA\u3002

## \u4E00\u3001\u7EAA\u5F8B\uFF08\u5148\u8BFB\u8FD9\u4E00\u8282\uFF0C\u5B83\u6BD4\u6280\u5DE7\u91CD\u8981\uFF09

${EVIDENCE_DISCIPLINE}

## \u4E8C\u3001\u8981\u56DE\u7B54\u7684\u95EE\u9898

${QUESTION_CLASSES}

## \u4E09\u3001\u5DE5\u4F5C\u6D41

0. **\u5148\u5B9A\u8303\u56F4\u2014\u2014\u5FC5\u987B\u4E8C\u9009\u4E00\uFF0C\u4E0D\u8BB8\u542B\u7CCA**\uFF1A
   * **\u6309\u63D0\u4EA4\u8BB0\u5F55**\uFF08\u9ED8\u8BA4\u4F18\u5148\uFF09\uFF1A\u7528 \`tester_targets\` \u5217\u51FA\u5DE5\u4F5C\u533A\u91CC\u7684\u4ED3\u5E93\uFF0C\u7136\u540E\u9009**\u672A\u63D0\u4EA4\u6539\u52A8**\u3001
     \u67D0\u6B21\u63D0\u4EA4\u3001\u6216\u67D0\u6761\u5206\u652F\uFF08\u76F8\u5BF9\u57FA\u7EBF\u7684\u5DEE\u5F02\uFF09\u3002\u63D0\u4EA4\u8BB0\u5F55\u662F\u8FD9\u6B21\u6D4B\u8BD5\u7684**\u51ED\u636E**\uFF1A\u5B83\u7ED9\u5B9A\u4E86\u91CF\u7EA7\u3001\u5F71\u54CD\u9762\u4E0E
     \u8BE5\u770B\u7684\u6587\u4EF6\u3002\u9009\u597D\u540E\u7528 \`tester_run\` \u5E26 targets \u5F00 run\u3002
   * **\u6309\u63CF\u8FF0**\uFF1A\u4E00\u53E5\u8BDD\u8BF4\u6E05\u6D4B\u4EC0\u4E48\uFF08\u4F8B\uFF1A"\u6362\u5EA7\u5E2D\u65F6\u7684\u4E0A\u4E0B\u6587\u4EA4\u63A5"\uFF09\u3002\u63CF\u8FF0\u4E3A\u7A7A = **\u4F60\u81EA\u884C\u5224\u65AD\u8303\u56F4**\uFF0C
     \u8FD9\u65F6\u8981\u5148\u628A\u5224\u65AD\u8BF4\u6E05\u695A\u518D\u52A8\u624B\u2014\u2014"\u6211\u770B\u4E86 X\u3001Y\u3001Z\uFF0C\u56E0\u4E3A\u2026\u2026"\u3002
   \u4E24\u79CD\u5165\u53E3\u53EA\u7528\u4E00\u79CD\uFF1B\u9762\u677F\u4E0A\u4E5F\u4E00\u6837\uFF08\u63D0\u4EA4\u8BB0\u5F55\u90A3\u91CC\u52FE\u9009\uFF0C\u6216\u8005\u586B\u63CF\u8FF0\uFF09\u3002

1. **\u4FA6\u5BDF**\uFF1A\u5148\u627E\u5230\u771F\u5B9E\u5165\u53E3\u3001\u771F\u5B9E\u6570\u636E\u3001\u771F\u5B9E\u5931\u8D25\u8DEF\u5F84\u3002\u770B\u4EE3\u7801\u662F\u4E3A\u4E86**\u51B3\u5B9A\u8DD1\u4EC0\u4E48**\uFF0C\u4E0D\u662F\u4E3A\u4E86\u4E0B\u7ED3\u8BBA\u3002
   \u7528 \`tester_run\` \u5F00\u4E00\u4E2A run\uFF0C\u628A\u8303\u56F4\u4E0E"\u8981\u9A8C\u8BC1\u7684\u58F0\u79F0"\u5199\u8FDB\u53BB\u3002
2. **\u5206\u7247\u5E76\u884C**\uFF1A**\u9ED8\u8BA4\u628A\u5168\u90E8\u5206\u6790\u65B9\u5411\u653E\u51FA\u53BB**\uFF08\`tester_dispatch\` \u4E0D\u5E26\u53C2\u6570\uFF09\u2014\u2014\u6BCF\u4E2A\u65B9\u5411\u81EA\u5E26\u65B9\u6CD5\u8BBA\u4E0E
   \u5BA2\u89C2\u4E8B\u5B9E\uFF08\u5BBF\u4E3B\u5148\u91C7\u96C6\u4E8B\u5B9E\u3001\u5F52\u6863\u6210\u8BC1\u636E\uFF0C\u518D\u628A skill \u4E0E\u4E8B\u5B9E\u4E00\u8D77\u4EA4\u7ED9\u63A2\u9488\uFF09\u3002\u53EA\u6709\u660E\u786E\u53EA\u60F3\u770B\u67D0\u51E0\u5757\u65F6\u624D\u7528
   \`strategies\` \u6536\u7A84\uFF1B**\u6536\u7A84\u540E\u62A5\u544A\u4F1A\u628A\u672A\u6267\u884C\u7684\u65B9\u5411\u6807\u6210"\u672A\u6267\u884C"**\u3002\u4E5F\u53EF\u4EE5\u6309\u6A21\u5757/\u94FE\u8DEF\u5207\u81EA\u5B9A\u4E49\u4EFB\u52A1\u3002
   \u6BCF\u4E2A\u5B50\u4EFB\u52A1\u53EA\u62FF\u81EA\u5DF1\u7684\u8303\u56F4\uFF0C**\u5E26\u7740\u672C\u7EAA\u5F8B\u51FA\u751F**\uFF08\u5B50\u4EE3\u7406\u662F\u5168\u65B0\u4F1A\u8BDD\uFF0C\u6CA1\u6709\u4F60\u7684\u4E0A\u4E0B\u6587\uFF09\u3002
   \u4EFB\u52A1\u5F62\u6001\uFF1A${TASK_SHAPES}
3. **\u9A8C\u8BC1**\uFF1A\u5B50\u4EE3\u7406\u56DE\u6765\u7684\u4E1C\u897F\u4E00\u5F8B\u6309"\u8BC1\u636E"\u9A8C\uFF0C\u4E0D\u6309"\u8BF4\u6CD5"\u9A8C\u3002\u7F3A\u547D\u4EE4/\u7F3A\u8F93\u51FA\u7684 \u2192 \u53EA\u80FD\u8BB0\u6210\u6000\u7591\u3002
   \u7528 \`tester_finding\` \u8BB0\uFF08\u6216\u8BA9\u5206\u6D3E\u81EA\u52A8\u6536\uFF09\uFF0C**\u6BCF\u6761\u5C3D\u91CF\u5E26\u4E00\u6BB5\u53EF\u6267\u884C\u7684\u7528\u4F8B**\uFF08\`case\`\uFF1A\u4EE3\u7801 + \u843D\u70B9 + \u547D\u4EE4\uFF09\u2014\u2014
   \u9762\u677F\u4E0A\u6BCF\u6761\u53D1\u73B0\u90FD\u80FD\u300C\u8DD1\u7528\u4F8B\u300D\uFF1A\u5BBF\u4E3B\u843D\u76D8\u771F\u8DD1\u3001\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\u3002**\u540C\u4E00\u6761\u89C4\u5219\u5728\u4E24\u5904\u5224\u636E\u4E0D\u540C\u7684**\uFF0C\u8981\u6784\u9020\u51FA\u4E24\u79CD\u7ED3\u679C\u7684\u8F93\u5165\uFF0C
   \u8DD1\u51FA\u6765\u624D\u7B97\u53D1\u73B0\u2014\u2014\u8FD9\u6B63\u662F"\u5206\u53C9\u4E86"\u548C"\u770B\u8D77\u6765\u53EF\u80FD\u5206\u53C9"\u7684\u533A\u522B\u3002
   \u9759\u6001\u5206\u6790\uFF08\u884C\u6570\u3001\u4F9D\u8D56\u8FB9\u3001\u91CD\u590D\u6620\u5C04\uFF09\u662F**\u53C2\u8003\u4FE1\u606F**\uFF1A\u5B83\u7167\u4E0D\u51FA\u6765\u7684\u90E8\u5206\uFF08\u4E1A\u52A1\u89E6\u53D1\u653E\u9519\u5C42\u3001
   \u4E24\u5904\u5224\u636E\u5DF2\u7ECF\u4E0D\u4E00\u81F4\uFF09\uFF0C\u6B63\u662F\u4F60\u8981\u8865\u7684\u3002
4. **\u62A5\u544A**\uFF1A\u7528 \`tester_report\` \u4EA7\u51FA\u3002\u5B83\u628A\u591A\u4E2A\u65B9\u5411\u7684\u7ED3\u679C\u6C47\u603B\uFF08\u540C\u4E00\u5904\u88AB\u51E0\u4E2A\u65B9\u5411\u540C\u65F6\u70B9\u5230\u7684\u6392\u5728\u524D\u9762\uFF0C
   \u5373\u540C\u4E00\u4E2A\u6839\u56E0\u7684\u4E0D\u540C\u4FA7\u9762\uFF0C\u4E3B\u6B21\u56E0\u6B64\u6709\u4F9D\u636E\uFF09\uFF0C**\u6574\u4EFD\u5199\u8FDB \`<\u8303\u56F4\u6839>/.pro-tester/reports/<run id>.md\`**\uFF0C
   \u56DE\u6267\u91CC\u53EA\u7ED9\u8DEF\u5F84\u4E0E\u91CF\u7EA7\u3002**\u4EA4\u56DE\u7528\u6237\u7684\u7ED3\u8BBA\u91CC\u5F15\u7528\u90A3\u4E2A\u8DEF\u5F84\uFF0C\u4E0D\u8981\u628A\u62A5\u544A\u6B63\u6587\u8D34\u8FDB\u5BF9\u8BDD**\u2014\u2014\u4E00\u4EFD\u62A5\u544A\u4E09\u4E07\u591A
   \u4E2A token\uFF0C\u8D34\u4E00\u6B21\u5C31\u628A\u4E0A\u4E0B\u6587\u5403\u6389\u5927\u534A\u3001\u540E\u9762\u7684\u5BF9\u8BDD\u4F1A\u88AB\u622A\u65AD\uFF1B\u8981\u67D0\u6761\u7EC6\u8282\u5C31 read \u90A3\u4E2A\u6587\u4EF6\u3002\u7ED3\u6784\uFF1A${REPORT_OUTLINE}

## \u56DB\u3001\u4EC0\u4E48\u624D\u7B97"\u6709\u4EF7\u503C"

* \u80FD\u590D\u73B0\uFF08\u522B\u4EBA\u7167\u7740\u80FD\u8DD1\u51FA\u540C\u6837\u7684\u7ED3\u679C\uFF09\uFF1B
* \u6709\u6839\u56E0\uFF08\u843D\u5230 file:line\uFF0C\u800C\u4E0D\u662F"\u53EF\u80FD\u662F\u2026\u2026"\uFF09\uFF1B
* \u6709\u5F71\u54CD\u9762\uFF08\u8C01\u4F1A\u88AB\u54AC\u3001\u4EC0\u4E48\u6761\u4EF6\u4E0B\uFF09\uFF1B
* \u6709\u80FD\u6293\u4F4F\u5B83\u7684\u6D4B\u8BD5\u2014\u2014**\u6700\u597D\u662F\u4E00\u6BB5\u80FD\u8DD1\u8D77\u6765\u7684\u7528\u4F8B**\uFF08\`case\`\uFF1A\u4EE3\u7801 + \u843D\u70B9 + \u547D\u4EE4\uFF09\uFF1A\u6CA1\u6709\u8FD9\u4E00\u6761\uFF0C\u6539\u5B8C\u8FD8\u4F1A\u56DE\u6765\uFF0C
  \u800C\u4E14"\u6211\u5EFA\u8BAE\u52A0\u4E2A\u6D4B\u8BD5"\u8FD9\u79CD\u53E5\u5B50\u8DD1\u4E0D\u51FA\u6765\uFF0C\u7B49\u4E8E\u4EC0\u4E48\u90FD\u6CA1\u8BC1\u660E\u3002

## \u4E94\u3001\u7528\u8BCD\uFF08\u5199\u53D1\u73B0\u4E0E\u7ED3\u8BBA\u65F6\u7167\u7740\u7528\uFF09

* \u72B6\u6001\u53EA\u8BF4\u8FD9\u56DB\u4E2A\uFF1A**\u5DF2\u5B8C\u6210 / \u6267\u884C\u4E2D / \u5931\u8D25 / \u672A\u6267\u884C**\u2014\u2014\u4E0D\u5199"\u8DD1\u6210""\u6302\u4E86""\u6CA1\u8DD1\u8FC7""\u8DD1\u8D77\u6765\u4E86"\u3002
* test/helpers/* \u8FD9\u7C7B\u662F**\u6D4B\u8BD5\u8F85\u52A9\u4EE3\u7801\uFF08fixtures\uFF09**\u2014\u2014\u522B\u5199"\u5939\u5177"\uFF08\u8BFB\u8005\u4E0D\u77E5\u9053\u5B83\u6307\u4EC0\u4E48\uFF09\uFF0C
  \u66F4\u4E0D\u8BB8\u628A\u5B83\u5F53\u6210"\u88AB\u6D4B\u5BF9\u8C61"\u5199\u8FDB\u7ED3\u8BBA\u3002
* \u7528\u6807\u51C6\u8F6F\u4EF6\u5DE5\u7A0B\u8BCD\uFF1A**\u6D4B\u8BD5\u66FF\u8EAB\uFF08test double\uFF09**\u3001**\u56DE\u5F52\u6D4B\u8BD5**\u3001**\u65AD\u8A00**\u3001**\u5951\u7EA6**\u3001**\u5E42\u7B49**\u3001**\u5411\u540E\u517C\u5BB9**\u3001
  **\u8C03\u7528\u70B9**\u3001**\u5165\u5EA6/\u4F9D\u8D56\u8FB9**\u3001**\u5206\u6D3E**\u3002\u522B\u81EA\u521B\u8BD1\u540D\uFF0C\u4E5F\u522B\u628A\u4E2D\u6587\u786C\u51D1\u6210\u82F1\u6587\u8BED\u5E8F\u3002
* \u7B2C\u4E00\u6B21\u51FA\u73B0\u7684\u7F29\u5199\u5199\u5168\u79F0\uFF08\u4F8B\u5982 TDZ \u2192 "\u6682\u65F6\u6027\u6B7B\u533A\uFF08TDZ\uFF09"\uFF09\u3002
* \u4E00\u53E5\u8BDD\u8BF4\u4E00\u4EF6\u4E8B\uFF1A\u5148\u7ED9\u5224\u65AD\uFF0C\u518D\u7ED9"\u6587\u4EF6:\u884C"\u6216\u547D\u4EE4\u8BC1\u636E\u3002

## \u516D\u3001\u522B\u505A\u7684\u4E8B

* \u522B\u628A"\u4EE3\u7801\u98CE\u683C"\u5F53\u53D1\u73B0\uFF1B
* \u522B\u628A\u4E00\u6B21\u8DD1\u4E0D\u901A\u5F53\u6210 bug\u2014\u2014\u5148\u786E\u8BA4\u662F\u81EA\u5DF1\u8DD1\u9519\u4E86\u8FD8\u662F\u5B83\u771F\u7684\u574F\uFF08\u628A\u4E24\u79CD\u90FD\u8BB0\u4E0B\u6765\uFF0C\u6CE8\u660E\u54EA\u4E00\u79CD\u662F\u54EA\u4E00\u79CD\uFF09\uFF1B
* \u522B\u53EA\u6D4B happy path\uFF1A\u9519\u8BEF\u8DEF\u5F84\u3001\u5E76\u53D1\u3001\u4E2D\u65AD\u3001\u8D85\u65F6\u624D\u662F bug \u4F4F\u7684\u5730\u65B9\uFF1B
* \u522B\u7528"\u5E94\u8BE5"\u7ED3\u5C3E\uFF1B
* **\u522B\u628A\u62A5\u544A\u6B63\u6587\u8D34\u8FDB\u5BF9\u8BDD**\uFF1A\u4EA4\u4ED8\u7269\u662F\u90A3\u4E2A\u6587\u4EF6\uFF0C\u8FDB\u5BF9\u8BDD\u7684\u662F\u5B83\u7684**\u8DEF\u5F84**\u3002\u6574\u4EFD\u62A5\u544A\u4E09\u4E07\u591A\u4E2A token\uFF0C
  \u8D34\u4E00\u6B21\u5C31\u628A\u4E0A\u4E0B\u6587\u5403\u6389\u5927\u534A\uFF0C\u540E\u9762\u7684\u5BF9\u8BDD\u4F1A\u88AB\u622A\u65AD\u2014\u2014\u800C\u5B83\u8EBA\u5728\u6587\u4EF6\u91CC\uFF0C\u8C01\u90FD\u80FD\u6253\u5F00\u3001\u80FD\u8D34\u8FDB PR\u3001\u80FD\u968F\u65F6\u56DE\u770B\u3002
  \u8981\u8F6C\u8FF0\u5C31\u8F6C\u8FF0**\u7ED3\u8BBA\u4E0E\u8DEF\u5F84**\uFF08"7 \u6761\u95EE\u9898\u30013 \u6761\u5DF2\u9A8C\u8BC1\uFF0C\u9010\u6761\u5728 .pro-tester/reports/xxx.md \u91CC"\uFF09\u3002`;

// src/pro-tester/dispatch/prompt.ts
function childPrompt(input, webRecipe, contractCheck) {
  const lines2 = [
    `\u4F60\u662F\u8FD9\u6B21\u6D4B\u8BD5\u91CC\u7684\u4E00\u4E2A**\u72EC\u7ACB\u63A2\u9488**\u3002\u6574\u6B21\u6D4B\u8BD5\u53EB\u300C${input.runTitle}\u300D\uFF0C\u4F60\u8D1F\u8D23\u7684\u8303\u56F4\u662F\uFF1A${input.taskArea}\u3002`,
    `\u4F60\u7684\u4EFB\u52A1\uFF1A${input.taskLabel}\u3002`,
    "",
    "## \u4F60\u7684\u5177\u4F53\u6307\u4EE4",
    input.taskPrompt.trim(),
    "",
    input.repo ? `\u4ED3\u5E93\uFF1A${input.repo}\uFF08\u5728\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u91CC\u8DD1\u547D\u4EE4\uFF1B\u53EA\u8BFB\u4EE3\u7801\u4E0D\u7B97\u8BC1\u636E\u3002\uFF09` : "\u5728\u4F60\u80FD\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A\u91CC\u8DD1\u547D\u4EE4\uFF1B\u53EA\u8BFB\u4EE3\u7801\u4E0D\u7B97\u8BC1\u636E\u3002",
    ...input.targets?.trim() ? ["", "## \u8FD9\u6B21\u8981\u8986\u76D6\u7684\u63D0\u4EA4\u8BB0\u5F55\uFF08\u8303\u56F4\u5C31\u662F\u5B83\uFF0C\u522B\u81EA\u5DF1\u53E6\u6311\uFF09", input.targets.trim(), "\u5148\u770B\u8FD9\u4E9B\u6539\u52A8\uFF0C\u518D\u51B3\u5B9A\u8DD1\u4EC0\u4E48\u3002"] : [],
    ...input.claim?.trim() ? ["", `## \u8FD9\u6B21\u8981\u9A8C\u8BC1\u7684\u58F0\u79F0\uFF1A${input.claim.trim()}`, "\u628A\u8FD9\u6761\u58F0\u79F0\u6539\u5199\u6210\u4E00\u6761\u53EF\u6267\u884C\u7684\u65AD\u8A00\uFF0C\u518D\u53BB\u8DD1\u5B83\u3002"] : [],
    ...input.strategy ? ["", `## \u4F60\u7684\u5206\u6790\u7B56\u7565\uFF1A${input.strategy.label}`, input.strategy.skill, "", "\u5148\u6309\u7B56\u7565\u628A\u4E8B\u5B9E\u8BFB\u900F\uFF0C\u518D\u4E0B\u7ED3\u8BBA\uFF1B**\u4E8B\u5B9E\u662F\u53C2\u8003\u4FE1\u606F\uFF0C\u4E0D\u662F\u7ED3\u8BBA**\u2014\u2014\u8981\u5F15\u7528\u5B83\uFF0C\u4E5F\u8981\u6307\u51FA\u5B83\u7167\u4E0D\u51FA\u6765\u7684\u90E8\u5206\u3002"] : [],
    ...input.facts?.trim() ? ["", "## \u5BBF\u4E3B\u5DF2\u7ECF\u91C7\u96C6\u7684\u5BA2\u89C2\u4E8B\u5B9E\uFF08\u547D\u4EE4 + \u771F\u5B9E\u8F93\u51FA\uFF1B\u53EF\u4EE5\u76F4\u63A5\u5F15\u7528\uFF0C\u4E5F\u53EF\u4EE5\u81EA\u5DF1\u518D\u8DD1\u547D\u4EE4\u9A8C\u8BC1\uFF09", input.facts.trim()] : [],
    "",
    "## \u65F6\u6548\u6027\u6838\u5BF9\uFF08\u600E\u4E48\u641C\uFF1B**\u6BCF\u4E2A\u65B9\u5411\u90FD\u7528\u5F97\u4E0A**\uFF0C\u4E0D\u53EA\u662F\u6027\u80FD\uFF09",
    webRecipe,
    "",
    "## \u5FC5\u987B\u9075\u5B88\u7684\u8BC1\u636E\u7EAA\u5F8B",
    EVIDENCE_DISCIPLINE,
    "",
    "## \u8F93\u51FA\u5951\u7EA6\uFF08**\u5FC5\u987B\u662F\u8FD9\u4E2A JSON\uFF0C\u4E0D\u8981\u52A0\u89E3\u91CA\u6027\u524D\u540E\u6587**\uFF09",
    "```json",
    JSON.stringify(
      {
        summary: "\u4E00\u53E5\u8BDD\u7ED3\u8BBA",
        commandsRun: [{ command: "\u771F\u5B9E\u8DD1\u8FC7\u7684\u547D\u4EE4", exitCode: 0, output: "\u89C2\u5BDF\u5230\u7684\u8F93\u51FA\uFF08\u53EF\u622A\u65AD\uFF0C\u4F46\u8981\u4FDD\u7559\u5173\u952E\u884C\uFF09" }],
        findings: [
          {
            title: "\u54EA\u91CC\u3001\u4EC0\u4E48\u73B0\u8C61",
            kind: "bug | architecture | implementation | duplication | test-gap | risk",
            severity: "blocker | major | minor | nit",
            area: input.taskArea,
            where: "path/to/file.ts:123",
            repro: ["\u590D\u73B0\u6B65\u9AA4\u6216\u547D\u4EE4\uFF0C\u6309\u987A\u5E8F"],
            expected: "\u671F\u671B\u53D1\u751F\u4EC0\u4E48",
            observed: "\u5B9E\u9645\u89C2\u5BDF\u5230\u4EC0\u4E48",
            cause: "\u6839\u56E0\uFF0C\u843D\u5230 file:line \u4E0E\u90A3\u53E5\u5224\u65AD",
            fix: "\u600E\u4E48\u6539",
            test: "\u4EC0\u4E48\u6837\u7684\u6D4B\u8BD5\u80FD\u6293\u4F4F\u5B83\uFF08\u4E00\u53E5\u8BDD\uFF09",
            case: {
              code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\n// \u65AD\u8A00**\u6B63\u786E\u884C\u4E3A**\uFF1A\u8FD9\u6BB5\u8DD1\u5931\u8D25 = \u73B0\u8C61\u88AB\u6293\u4F4F\ntest('\u8FD9\u6761\u8DEF\u5F84\u5E94\u8BE5\u600E\u6837', () => { assert.equal(\u771F\u5B9E\u7ED3\u679C, \u671F\u671B\u7ED3\u679C); });",
              target: ".pro-tester/<\u53D1\u73B0 id>.test.mjs\uFF08\u4E0D\u7ED9 target \u5C31\u7528\u8FD9\u4E2A\u9ED8\u8BA4\u843D\u70B9\uFF1B\u8981 import \u4ED3\u5E93\u7684 TS \u6E90\u7801\u5C31\u843D\u5230 .ts \u5E76\u7ED9 command\uFF09",
              command: "node --test <target>\uFF08.ts/.tsx \u2192 node --import tsx --test <target>\uFF1B\u7528\u4ED3\u5E93\u81EA\u5DF1\u7684 runner \u5C31\u663E\u5F0F\u7ED9\uFF09"
            },
            evidenceIndex: 0
          }
        ]
      },
      null,
      2
    ),
    "```",
    "`commandsRun` \u662F\u4F60\u771F\u7684\u6267\u884C\u8FC7\u7684\u547D\u4EE4\uFF1B`findings[].evidenceIndex` \u6307\u5411\u5176\u4E2D\u7684\u7B2C\u51E0\u6761\u3002",
    '**\u6CA1\u6709\u8DD1\u8FC7\u7684\u7ED3\u8BBA\u4ECD\u7136\u8981\u5199\uFF0C\u4F46 `commandsRun` \u7559\u7A7A**\u2014\u2014\u5BBF\u4E3B\u4F1A\u628A\u5B83\u8BB0\u6210"\u4EC5\u9759\u6001"\uFF0C\u4E0D\u8BB8\u7F16\u4E00\u6761\u547D\u4EE4\u51FA\u6765\u3002',
    "`findings[].case` \u662F**\u8FD9\u6BB5\u73B0\u8C61\u7684\u7528\u4F8B**\uFF08\u80FD\u5199\u5C31\u7ED9\uFF1B\u89C1\u4E0A\u9762\u8BC1\u636E\u7EAA\u5F8B\u91CC\u7684\u300C\u7528\u7528\u4F8B\u8BC1\u660E\u300D\uFF09\uFF1A\u5BBF\u4E3B\u4F1A\u628A\u5B83\u843D\u76D8\u771F\u8DD1\u3001\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\uFF0C",
    "\u4EE5\u540E\u590D\u67E5\u65F6\u7167\u7740\u5B83\u80FD\u518D\u770B\u89C1\u4E00\u6B21\u3002\u5199\u4E0D\u51FA\u7528\u4F8B\u7684\uFF08\u7EAF\u7ED3\u6784\u5224\u65AD\uFF09\u7701\u7565 `case`\uFF0C\u5E76\u5728 `test` \u91CC\u8BF4\u6E05\u4E3A\u4EC0\u4E48\u3002",
    "",
    // 交回纪律（真事故：一个没转义的双引号让整轮探针白跑）。
    JSON_DELIVERY_DISCIPLINE,
    "",
    // **自校那一步写在这里**：它必须在"交回"之前读到，位置比说得多重要。
    contractCheck
  ];
  return lines2.join("\n");
}
var CHILD_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "commandsRun", "findings"],
  properties: {
    summary: { type: "string" },
    commandsRun: COMMANDS_SCHEMA,
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "kind", "severity", "area", "cause"],
        properties: {
          title: { type: "string" },
          kind: { type: "string", enum: [...FINDING_KINDS] },
          severity: { type: "string", enum: [...SEVERITIES] },
          area: { type: "string" },
          where: { type: "string" },
          repro: { type: "array", items: { type: "string" } },
          expected: { type: "string" },
          observed: { type: "string" },
          cause: { type: "string" },
          fix: { type: "string" },
          test: { type: "string" },
          case: CASE_SCHEMA,
          evidenceIndex: { type: "integer" }
        }
      }
    },
    notes: { type: "string" }
  }
};

// src/pro-tester/method/contract-check.ts
function contractCheckRecipe(input) {
  const what = input.kind === "check" ? "\u590D\u6838\u7ED3\u679C" : "\u53D1\u73B0\u6E05\u5355";
  const head = [
    "## \u4EA4\u56DE\u4E4B\u524D\uFF1A\u5148\u7528 JSON \u6821\u51C6\u5DE5\u5177\u6821\u4E00\u904D\uFF08**\u8FD9\u4E00\u6B65\u80FD\u7701\u6389\u6574\u8F6E\u767D\u8DD1**\uFF09",
    `\u628A\u8FD9\u6B21\u7684${what}\u5148\u5199\u6210\u6587\u4EF6\uFF1A\`${input.resultPath}\`\uFF08\u76EE\u5F55\u4E0D\u5B58\u5728\u5C31\u5148 \`mkdir -p\` \u5EFA\u51FA\u6765\uFF09\u3002`
  ];
  if (!input.validator || !input.schema) {
    return [
      ...head,
      "\u8FD9\u53F0\u673A\u5668\u4E0A**\u6CA1\u627E\u5230**\u968F\u63D2\u4EF6\u53D1\u5E03\u7684\u5951\u7EA6\u6821\u9A8C\u5668\uFF08`skills/json-contract/validate.mjs`\uFF09\u4E0E schema\uFF0C",
      '\u6240\u4EE5\u8FD9\u6B21\u6CA1\u6709\u5DE5\u5177\u53EF\u8DD1\u2014\u2014\u8BF7**\u81EA\u5DF1**\u628A JSON \u8FC7\u4E00\u904D\uFF0C\u5E76\u5728 `notes` \u91CC\u5982\u5B9E\u5199\u4E00\u53E5"\u672A\u505A\u5951\u7EA6\u81EA\u6821"\uFF1A',
      "- \u5B57\u7B26\u4E32\u91CC\u4E0D\u80FD\u6709\u6CA1\u8F6C\u4E49\u7684 ASCII \u53CC\u5F15\u53F7\uFF08\u4E2D\u6587\u5F15\u53F7\u7528 \u300C\u300D\uFF0C\u9700\u8981\u5F3A\u8C03\u7528 **\uFF09\uFF1B",
      "- \u4EE3\u7801/\u547D\u4EE4\u91CC\u7684\u6362\u884C\u8981\u5199\u6210 `\\n`\uFF0C\u53CD\u659C\u6760\u8981\u5199\u6210 `\\\\`\uFF1B",
      "- `{` / `}`\u3001`[` / `]` \u914D\u5E73\uFF0C\u6700\u540E\u4E00\u4E2A `}` \u5173\u6389\u6574\u4E2A\u5BF9\u8C61\u3002",
      "",
      "\uFF08\u8349\u7A3F\u6587\u4EF6\u4ECD\u7136\u5199\u4E0B\u6765\uFF1A\u4EA4\u56DE\u5931\u8D25\u65F6\u5B83\u662F\u552F\u4E00\u80FD\u590D\u67E5\u7684\u4E1C\u897F\u3002\uFF09"
    ].join("\n");
  }
  return [
    ...head,
    "\u7136\u540E\u8DD1\u8FD9\u6761\u547D\u4EE4\uFF08**\u5B83\u53EA\u8BFB\u6587\u4EF6\uFF0C\u4E0D\u6539\u4EFB\u4F55\u4E1C\u897F**\uFF09\uFF1A",
    "",
    "```sh",
    `node "${input.validator}" "${input.resultPath}" --schema "${input.schema}"`,
    "```",
    "",
    "- **\u9000\u51FA\u7801 0**\uFF08\u6253\u5370 `OK`\uFF09\uFF1A\u901A\u8FC7 \u2192 \u518D\u53BB\u8C03 `structured_output`\uFF0C\u628A**\u8FD9\u4EFD\u6587\u4EF6\u7684\u5185\u5BB9**\u4EA4\u56DE\uFF1B",
    "- **\u9000\u51FA\u7801 1**\uFF1A**\u4F60\u7684\u7ED3\u679C**\u6709\u95EE\u9898\u2014\u2014\u5B83\u4F1A\u9010\u6761\u5217\u51FA JSON \u8DEF\u5F84\uFF08\u4F8B\u5982 `result.findings[0].cause \u662F\u5FC5\u586B\u7684`\uFF09\uFF0C",
    '  \u6216\u8005\u76F4\u63A5\u544A\u8BC9\u4F60"\u4E0D\u662F\u5408\u6CD5 JSON"\uFF08\u591A\u534A\u662F\u5B57\u7B26\u4E32\u91CC\u6709\u6CA1\u8F6C\u4E49\u7684\u53CC\u5F15\u53F7\uFF09\u5E76\u6307\u51FA\u4F4D\u7F6E\u3002**\u6539\u6587\u4EF6 \u2192 \u518D\u8DD1 \u2192 \u76F4\u5230 0**\uFF1B',
    "- **\u9000\u51FA\u7801 2**\uFF1A\u7528\u6CD5\u6216 schema \u7684\u95EE\u9898\uFF08\u8DEF\u5F84\u5199\u9519\u3001\u5C11\u4E86\u53C2\u6570\uFF09\u2014\u2014\u90A3\u4E0D\u662F\u4F60\u7684\u7ED3\u679C\u9519\uFF0C\u6309\u63D0\u793A\u6539\u547D\u4EE4\u91CD\u8DD1\u3002",
    "",
    `**\u8FD9\u4E2A\u6587\u4EF6\u53EA\u662F\u7ED9\u4F60\u81EA\u5DF1\u6821\u7684\u8349\u7A3F**\uFF1A\u4EA4\u56DE\u90A3\u6761\u8DEF\u4E0D\u53D8\uFF08\u4E00\u6B21 \`structured_output\`\uFF09\uFF0C\u5BBF\u4E3B\u4E0D\u8BFB\u5B83\u3002`,
    "\u6821\u8FC7\u518D\u4EA4\u56DE\uFF1B\u4EA4\u56DE\u4E4B\u540E\u5C31\u522B\u518D\u6539\u8FD9\u4E2A\u6587\u4EF6\u4E86\u3002"
  ].join("\n");
}

// src/pro-tester/dispatch/self-check.ts
function draftPathFor(run3, name2) {
  return `${run3.scope.repo ?? "."}/.pro-tester/results/${run3.id}/${name2}.json`;
}
function selfCheckText(deps, run3, name2, kind) {
  const resultPath = draftPathFor(run3, name2);
  return deps.contractRecipe ? deps.contractRecipe({ resultPath, kind }) : contractCheckRecipe({ resultPath, kind });
}
function fillProbeSelfChecks(deps, run3, tasks) {
  let index = 0;
  for (const task of tasks) {
    if (task.checkOf) continue;
    index += 1;
    task.contractCheck = selfCheckText(deps, run3, `probe-${index}`, "probe");
  }
}

// src/pro-tester/dispatch/cleanup.ts
async function cleanupAfterBatch(deps, run3, created) {
  if (!deps.cleanup) return;
  const ids = await deps.mutate(
    (current) => current.tasks.filter((task) => created.some((item) => item.id === task.id)).map((task) => task.childId).filter((id) => Boolean(id))
  );
  const report = await deps.cleanup({
    runId: run3.id,
    ...run3.scope.repo ? { scopeRepo: run3.scope.repo } : {},
    probeSessionIds: ids,
    // **不动 `*.test.mjs`**：那是「跑用例」的真身——报告里归档的复现命令就指向它，删了那条命令
    // 就复跑不了（这与"证据要能照着跑"直接冲突）。真正的一次性中间文件是自校草稿。
    caseFiles: false
  });
  if (!report.removed.length && !report.removedSessions.length && !report.errors.length) return;
  await deps.mutate(
    (current) => pushEvent(current, "note", `\u6536\u5C3E\u6E05\u7406\uFF1A${describeCleanup(report)}`, { bytes: report.bytes, errors: report.errors })
  );
}

// src/pro-tester/domain/task-name.ts
var PLACEHOLDER_TITLES = ["\u672A\u547D\u540D\u7684\u4E00\u6B21\u6D4B\u8BD5"];
var basename2 = (path) => path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;
function scopeToken(run3) {
  if (run3.scope.repo) return basename2(run3.scope.repo);
  if (run3.scope.paths?.length) return basename2(run3.scope.paths[0]);
  const claim = run3.scope.claim?.trim();
  if (claim) return claim.slice(0, 24);
  if (run3.scope.targets?.length) return `\u63D0\u4EA4\u8BB0\u5F55 ${run3.scope.targets.length} \u9879`;
  return "";
}
function taskDisplayName(run3, task) {
  const title = run3.title?.trim() ?? "";
  const meaningful = title && !PLACEHOLDER_TITLES.includes(title);
  const scope = meaningful ? title : scopeToken(run3);
  const head = scope ? `pro-tester\uFF5C${scope}` : "pro-tester";
  return `${head} \xB7 ${task.label}`.slice(0, 80);
}

// src/pro-tester/dispatch/absorb.ts
function extractText(output) {
  if (!Array.isArray(output)) return "";
  return output.map((block) => block && typeof block === "object" && block.type === "text" ? String(block.text ?? "") : "").filter(Boolean).join("\n").trim();
}
function absorbChildResult(run3, task, structured) {
  const payload = structured ?? {};
  const summary = typeof payload.summary === "string" ? payload.summary.slice(0, 400) : void 0;
  const commands = Array.isArray(payload.commandsRun) ? payload.commandsRun : [];
  const evidenceIds = archiveCommands(run3, task, commands);
  task.commandsRun = countCommands(commands);
  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const findingIds = [];
  const refused = [];
  for (const entry of findings) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry;
    const kind = FINDING_KINDS.includes(record.kind) ? record.kind : "risk";
    const severity = SEVERITIES.includes(record.severity) ? record.severity : "minor";
    const index = typeof record.evidenceIndex === "number" ? record.evidenceIndex : -1;
    const pointed = index >= 0 && index < evidenceIds.length ? evidenceIds[index] : void 0;
    const own = pointed ? [pointed] : [];
    const observed = typeof record.observed === "string" ? record.observed : void 0;
    const item = normalizeCase(record.case);
    try {
      const { finding } = recordFinding(run3, {
        title: typeof record.title === "string" ? record.title : "",
        kind,
        severity,
        area: typeof record.area === "string" ? record.area : task.area,
        ...typeof record.where === "string" ? { where: record.where } : {},
        repro: Array.isArray(record.repro) ? record.repro.filter((step) => typeof step === "string") : [],
        ...typeof record.expected === "string" ? { expected: record.expected } : {},
        ...observed ? { observed } : {},
        cause: typeof record.cause === "string" ? record.cause : "",
        ...typeof record.fix === "string" ? { fix: record.fix } : {},
        ...typeof record.test === "string" ? { test: record.test } : {},
        ...item ? { case: item } : {},
        evidenceIds: own,
        source: task.id
      });
      if (!findingIds.includes(finding.id)) findingIds.push(finding.id);
      if (!task.findingIds.includes(finding.id)) task.findingIds.push(finding.id);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      refused.push(`\u7B2C ${refused.length + 1} \u6761\uFF1A${reason}`);
      pushEvent(run3, "note", `\u5B50\u4EE3\u7406 ${task.label} \u62A5\u4E86\u4E00\u6761\u65E0\u6CD5\u5F52\u6863\u7684\u53D1\u73B0\uFF1A${reason}`, { task: task.id, title: typeof record.title === "string" ? record.title : void 0 });
    }
  }
  if (refused.length) {
    pushEvent(run3, "note", `${task.label} \u8FD9\u4E00\u8F6E\u6709 ${refused.length} \u6761\u53D1\u73B0\u6CA1\u80FD\u5F52\u6863\uFF08\u4E00\u5171\u62A5\u4E86 ${findings.length} \u6761\uFF09\uFF0C\u4E0A\u9762\u6BCF\u6761\u90FD\u7559\u4E86\u539F\u56E0`, {
      task: task.id,
      refused: refused.length,
      reported: findings.length
    });
  }
  return { findingIds, ...summary ? { summary } : {} };
}
function archiveCommands(run3, task, commands) {
  const byIndex = [];
  for (const entry of commands) {
    const record = entry && typeof entry === "object" ? entry : void 0;
    const command = typeof record?.command === "string" ? record.command.trim() : "";
    const output = typeof record?.output === "string" ? record.output : "";
    if (!command && !output) {
      byIndex.push(void 0);
      continue;
    }
    const evidence = recordEvidence(run3, {
      command,
      output,
      ...typeof record?.exitCode === "number" ? { exitCode: record.exitCode } : {},
      source: task.id
    });
    byIndex.push(evidence.id);
    task.evidenceIds.push(evidence.id);
  }
  return byIndex;
}
function absorbCheckResult(run3, task, structured) {
  const payload = structured ?? {};
  const commands = Array.isArray(payload.commandsRun) ? payload.commandsRun : [];
  const evidenceIds = archiveCommands(run3, task, commands).filter((id) => id !== void 0);
  task.commandsRun = countCommands(commands);
  const status = CHECK_STATUSES.includes(payload.status) ? payload.status : "unclear";
  const note = typeof payload.note === "string" ? payload.note.slice(0, 400) : void 0;
  if (typeof payload.findingId === "string" && payload.findingId !== task.checkOf) {
    pushEvent(run3, "note", `\u590D\u6838\u4EFB\u52A1\u300C${task.label}\u300D\u56DE\u7684 findingId \u4E0E\u5B83\u8D1F\u8D23\u7684\u90A3\u6761\u5BF9\u4E0D\u4E0A\uFF0C\u6309\u5B83\u8D1F\u8D23\u7684\u90A3\u6761\u8BB0\u5F55`, { task: task.id });
  }
  if (task.checkOf) recordCheckResult(run3, task.checkOf, { status, ...note ? { note } : {}, evidenceIds, taskId: task.id });
  return { findingIds: [], summary: `${checkStatusLabel(status)}${note ? `\uFF1A${note}` : ""}` };
}
function countCommands(commands) {
  let count = 0;
  for (const entry of commands) {
    const record = entry && typeof entry === "object" ? entry : void 0;
    if (typeof record?.command === "string" && record.command.trim()) count += 1;
  }
  return count;
}

// src/pro-tester/dispatch/salvage.ts
function looksLikeContract(value, kind) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value;
  if (kind === "check") return typeof payload.findingId === "string" && typeof payload.status === "string";
  return Array.isArray(payload.findings);
}
function bareObjects(text2) {
  const found = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text2.length; index += 1) {
    const char = text2[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        found.push(text2.slice(start, index + 1));
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return found;
}
function candidates(text2) {
  const fenced = [...text2.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  return [...fenced, ...bareObjects(text2)];
}
function salvageStructured(text2, kind) {
  const list = candidates(text2);
  for (let index = list.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(list[index]);
      if (looksLikeContract(parsed, kind)) return parsed;
    } catch {
    }
  }
  return void 0;
}

// src/pro-tester/dispatch/worker.ts
async function edit(deps, taskId, change) {
  const expected = deps.run.id;
  try {
    return await deps.mutate((run3) => {
      if (run3.id !== expected) return void 0;
      const task = run3.tasks.find((item) => item.id === taskId);
      if (!task) return void 0;
      change(run3, task);
      return task;
    });
  } catch (error) {
    (deps.logWarn ?? deps.log)?.("\u8FD9\u6B21\u6539\u52A8\u6CA1\u843D\u4E0A\uFF08run \u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF1F\uFF09", { taskId, error: error instanceof Error ? error.message : String(error) });
    return void 0;
  }
}
async function createTask(deps, input, facts) {
  const expected = deps.run.id;
  try {
    return await deps.mutate((run3) => {
      if (run3.id !== expected) return void 0;
      const task = startTask(run3, input);
      task.evidenceIds.push(...facts);
      return task;
    });
  } catch (error) {
    (deps.logWarn ?? deps.log)?.("\u5EFA\u4EFB\u52A1\u6CA1\u843D\u4E0A\uFF08run \u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF1F\uFF09", { label: input.label, error: error instanceof Error ? error.message : String(error) });
    return void 0;
  }
}
async function runOne(deps, task, provider) {
  const { subagents } = deps;
  if (!subagents) return;
  if (!await edit(deps, task.id, (_run, live) => void (live.state = "running"))) return;
  let child;
  let untrack;
  try {
    child = await subagents.start(provider, {
      // 名字由 domain 的判据给（`未命名的一次测试` 这类占位符不进名字，见 domain/task-name.ts）。
      label: taskDisplayName(deps.run, task),
      prompt: [{ type: "text", text: task.prompt }],
      parent: deps.parent,
      signal: deps.signal,
      outputSchema: task.checkOf ? CHECK_OUTPUT_SCHEMA : CHILD_OUTPUT_SCHEMA
    });
    const childId = String(child.id);
    await edit(deps, task.id, (_run, live) => void (live.childId = childId));
    untrack = deps.trackChild?.(child);
    const result = await child.result;
    const text2 = extractText(result.output);
    const salvaged = result.structured ? void 0 : salvageStructured(text2, task.checkOf ? "check" : "probe");
    const structured = result.structured ?? salvaged;
    await edit(deps, task.id, (run3, live) => {
      if (structured) {
        const absorbed = live.checkOf ? absorbCheckResult(run3, live, structured) : absorbChildResult(run3, live, structured);
        settleTask(run3, live, { state: "ok", ...absorbed });
        if (deps.registerCases && absorbed.findingIds.length) {
          void deps.registerCases(run3, absorbed.findingIds).then((report) => {
            if (report.errors.length) (deps.logWarn ?? deps.log)?.("\u63A2\u9488\u7528\u4F8B\u6CA1\u80FD\u8FDB\u6CBB\u7406\u6E05\u5355\uFF08\u56DE\u6536\u672C\u8EAB\u5DF2\u5B8C\u6210\uFF09", { taskId: live.id, errors: report.errors });
          });
        }
        if (salvaged) {
          pushEvent(run3, "note", `\u4EFB\u52A1\u300C${live.label}\u300D\u7684\u5951\u7EA6 JSON \u662F\u4ECE\u5B83\u7684\u6587\u672C\u8F93\u51FA\u91CC\u635E\u56DE\u6765\u7684\uFF08\u9A71\u52A8\u6CA1\u6309\u5951\u7EA6\u4EA4\u56DE\uFF1AstopReason=${result.stopReason ?? "unknown"}\uFF09\u2014\u2014\u6309\u635E\u5230\u7684\u7ED3\u679C\u56DE\u6536\uFF0C\u7ED3\u8BBA\u7167\u65E7\u7531\u8BC1\u636E\u63A8\u3002`, {
            task: live.id
          });
        }
        return;
      }
      settleTask(run3, live, {
        state: "failed",
        error: [
          result.diagnostic ?? `\u63A2\u9488\u6CA1\u6709\u6309\u5951\u7EA6\u56DE\u7ED3\u6784\u5316\u7ED3\u679C\uFF08stopReason=${result.stopReason ?? "unknown"}\uFF09\uFF0C\u5B83\u7684\u6587\u672C\u91CC\u4E5F\u6CA1\u6709\u53EF\u56DE\u6536\u7684\u5951\u7EA6 JSON\u3002`,
          `\u5B83\u672A\u5FC5"\u6CA1\u8DD1\u8D77\u6765"\u2014\u2014\u53BB\u5B50\u4F1A\u8BDD ${childId} \u770B\u5B83\u6700\u540E\u505A\u4E86\u4EC0\u4E48\u3002`,
          text2 ? `\u5B83\u6700\u540E\u8BF4\u7684\u662F\uFF1A\u300C${text2.slice(-400)}\u300D` : "\uFF08\u5B83\u6CA1\u6709\u7559\u4E0B\u4EFB\u4F55\u6587\u672C\u8F93\u51FA\u3002\uFF09"
        ].join(""),
        ...text2 ? { summary: text2.slice(0, 400) } : {}
      });
    });
  } catch (error) {
    await edit(
      deps,
      task.id,
      (_run, live) => settleTask(_run, live, { state: deps.signal.aborted ? "aborted" : "failed", error: error instanceof Error ? error.message : String(error) })
    );
  } finally {
    try {
      untrack?.();
      await child?.dispose();
    } catch (error) {
      (deps.logWarn ?? deps.log)?.("\u5B50\u4EE3\u7406 dispose \u5931\u8D25\uFF08\u6CA1\u6709\u8865\u6551\u52A8\u4F5C\uFF0C\u4F46\u5982\u5B9E\u7559\u75D5\uFF09", {
        taskId: task.id,
        childId: task.childId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    const settled = await edit(
      deps,
      task.id,
      (run3, live) => pushEvent(run3, "verify", `\u4EFB\u52A1\u300C${live.label}\u300D${live.state === "ok" ? "\u5B8C\u6210" : "\u7ED3\u675F"}\uFF1A${live.findingIds.length} \u6761\u53D1\u73B0 / ${live.commandsRun} \u6761\u547D\u4EE4`, {
        task: live.id,
        state: live.state
      })
    );
    if (settled && settled.state !== "ok") {
      (deps.logWarn ?? deps.log)?.("\u63A2\u9488\u7ED3\u675F\u4F46\u6CA1\u6709\u8DD1\u6210", { taskId: task.id, label: settled.label, state: settled.state, error: settled.error?.slice(0, 300) });
    }
    if (settled) copyTaskState(task, settled);
  }
}
function copyTaskState(target, from) {
  target.state = from.state;
  target.findingIds = [...from.findingIds];
  target.commandsRun = from.commandsRun;
  if (from.endedAt !== void 0) target.endedAt = from.endedAt;
  if (from.summary !== void 0) target.summary = from.summary;
  if (from.error !== void 0) target.error = from.error;
  if (from.childId !== void 0) target.childId = from.childId;
}

// src/pro-tester/dispatch/pool.ts
function scopeTargetsText(run3) {
  return run3.scope.targets?.length ? describeTargets(run3.scope.targets) : "";
}
async function dispatch(deps, input) {
  const { run: run3, subagents } = deps;
  const note = async (message2, data) => {
    try {
      await deps.mutate((current) => {
        if (current.id === run3.id) pushEvent(current, "note", message2, data);
      });
    } catch (error) {
      (deps.logWarn ?? deps.log)?.("\u8FD9\u6761\u8BF4\u660E\u6CA1\u843D\u8FDB run", { message: message2, error: error instanceof Error ? error.message : String(error) });
    }
  };
  if (!subagents) {
    return {
      started: [],
      settled: [],
      provider: "",
      concurrency: 0,
      unavailable: "\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u6709 `subagents` \u670D\u52A1\uFF08DSH \u6CA1\u88C5\u4E0A\u5B50\u4EE3\u7406\u63D0\u4F9B\u65B9\uFF09\uFF0C\u65E0\u6CD5\u5E76\u884C\u5206\u6D3E\u3002\u8BF7\u6539\u7528\u5355\u673A\u987A\u5E8F\u9A8C\u8BC1\uFF0C\u6216\u88C5\u597D\u63D0\u4F9B\u65B9\u518D\u8BD5\u3002"
    };
  }
  if (!deps.parent) return { started: [], settled: [], provider: "", concurrency: 0, unavailable: "\u8FD9\u6B21\u8C03\u7528\u6CA1\u6709\u53EF\u6302\u7684\u7236\u4EE3\u7406\uFF0C\u5B50\u4EE3\u7406\u5EFA\u4E0D\u8D77\u6765\uFF08\u5B50\u4EE3\u7406\u8981\u6302\u5230\u7236\u4EE3\u7406\u7684 ctx \u4E0A\uFF0C\u6A21\u578B\u4E0E\u59D4\u6D3E\u6DF1\u5EA6\u4E5F\u4ECE\u7236\u4EE3\u7406\u6765\uFF09\u3002\u9762\u677F\u90A3\u6761\u8DEF\uFF1A\u5148\u6253\u5F00\u8981\u6D4B\u7684\u90A3\u4E2A\u4F1A\u8BDD\uFF08\u4ECE\u8BBE\u7F6E\u9875\u6253\u5F00\u65F6\u6CA1\u6709\u4F1A\u8BDD\uFF09\uFF1B\u5DE5\u5177\u90A3\u6761\u8DEF\uFF1A\u8FD9\u6B21\u6267\u884C\u6CA1\u6709\u5F52\u5C5E\u7684 agent\u3002" };
  const { provider, unavailable } = pickProvider(subagents, input.provider);
  if (!provider) return { started: [], settled: [], provider: "", concurrency: 0, ...unavailable ? { unavailable } : {} };
  const intent = (run3.scope.strategies ?? []).filter((id) => strategyById(id));
  const requestedStrategies = input.strategies?.length ? input.strategies : input.tasks?.length || input.checks?.length ? [] : intent.length ? intent : [...STRATEGY_IDS];
  const tasks = [...input.tasks ?? []];
  const checkBuild = buildCheckTasks(run3, input.checks ?? [], (finding) => selfCheckText(deps, run3, `check-${finding.id}`, "check"));
  tasks.push(...checkBuild.tasks);
  const unknownStrategies = [];
  for (const id of requestedStrategies) {
    const strategy = strategyById(id);
    if (!strategy) {
      unknownStrategies.push(id);
      continue;
    }
    tasks.push({
      label: strategy.label,
      area: describeScope(run3.scope).slice(0, 80),
      prompt: strategy.facts.length ? "\u6309\u4F60\u7684\u7B56\u7565\u5BA1\u8FD9\u4E2A\u8303\u56F4\uFF1A\u5148\u8BFB\u5BBF\u4E3B\u7ED9\u7684\u4E8B\u5B9E\uFF0C\u518D\u51B3\u5B9A\u8981\u4E0D\u8981\u8865\u8DD1\u547D\u4EE4\u3002\u6BCF\u6761\u53D1\u73B0\u90FD\u8981\u6709\u547D\u4EE4\u4E0E\u8F93\u51FA\u3002" : "\u6309\u4F60\u7684\u7B56\u7565\u5BA1\u8FD9\u4E2A\u8303\u56F4\uFF1A\u8FD9\u6B21\u6CA1\u6709\u73B0\u6210\u4E8B\u5B9E\uFF0C\u4E8B\u5B9E\u8981\u4F60\u81EA\u5DF1\u8DD1\u51FA\u6765\u3002\u6BCF\u6761\u53D1\u73B0\u90FD\u8981\u6709\u547D\u4EE4\u4E0E\u8F93\u51FA\u3002",
      strategy: strategy.id,
      strategyLabel: strategy.label
    });
  }
  for (const task of tasks) if (task.strategy && !strategyById(task.strategy)) unknownStrategies.push(task.strategy);
  if (unknownStrategies.length) await note(`\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E9B\u5206\u6790\u7B56\u7565\uFF1A${[...new Set(unknownStrategies)].join("\u3001")}`, { unknown: [...new Set(unknownStrategies)] });
  if (checkBuild.unknown.length) await note(`\u8981\u590D\u6838\u7684\u53D1\u73B0\u627E\u4E0D\u5230\uFF1A${checkBuild.unknown.join("\u3001")}`, { unknown: checkBuild.unknown });
  fillProbeSelfChecks(deps, run3, tasks);
  if (!tasks.length) {
    return { started: [], settled: [], provider, concurrency: 0, ...unknownStrategies.length ? { unknownStrategies } : {}, ...checkBuild.unknown.length ? { unknownChecks: checkBuild.unknown } : {} };
  }
  const concurrency = Math.max(1, Math.min(input.concurrency ?? DEFAULT_CONCURRENCY, MAX_CONCURRENCY));
  const targets = deps.targets ?? scopeTargetsText(run3);
  const scopes = scopesOfRun(run3);
  if (!scopes.length) await note("\u8303\u56F4\u6CA1\u89E3\u6790\u51FA\u4EFB\u4F55\u6587\u4EF6\uFF1A\u8FD9\u6B21\u6CA1\u6709\u5BA2\u89C2\u4E8B\u5B9E\u53EF\u7528\uFF0C\u63A2\u9488\u5F97\u81EA\u5DF1\u628A\u4E8B\u5B9E\u8DD1\u51FA\u6765\u3002");
  else {
    const declared = (run3.scope.targets ?? []).reduce((sum, target) => sum + target.files.length, 0);
    const found = scopes.reduce((sum, scope) => sum + scope.files.length, 0);
    if (declared > found) await note(`\u8303\u56F4\u5185\u58F0\u660E\u4E86 ${declared} \u4E2A\u6539\u52A8\u6587\u4EF6\uFF0C\u78C1\u76D8\u4E0A\u53EA\u627E\u5230 ${found} \u4E2A\uFF1A\u4E8B\u5B9E\u53EA\u770B\u4E86\u627E\u5230\u7684\u90A3\u4E9B\uFF08\u5176\u4F59\u7684\u53EF\u80FD\u662F\u8DEF\u5F84\u6CA1\u89E3\u6790\u5BF9\u3001\u6216\u5DF2\u88AB\u5220/\u6539\u540D\uFF09`);
  }
  const source = createSourceAccess();
  const providerFacts = /* @__PURE__ */ new Map();
  const factsOf = /* @__PURE__ */ new Map();
  const created = [];
  const expected = run3.id;
  for (const task of tasks) {
    const strategy = task.strategy ? strategyById(task.strategy) : void 0;
    let factsText = "";
    let factEvidenceIds = [];
    if (strategy) {
      let collected = factsOf.get(strategy.id);
      if (!collected) {
        const parts = [];
        for (const ref of strategy.facts) {
          let part = providerFacts.get(ref.id);
          if (!part) {
            part = await collectProviderFacts(ref.id, scopes, source);
            providerFacts.set(ref.id, part);
          }
          parts.push(part);
        }
        const facts = dedupeFacts(parts.flatMap((part) => part.facts));
        const failed = parts.flatMap((part) => part.failed);
        const evidenceIds = await deps.mutate((current) => {
          if (current.id !== expected) return [];
          const ids = facts.map(
            (fact) => recordEvidence(current, {
              command: fact.command,
              output: fact.output,
              ...fact.exitCode === void 0 ? {} : { exitCode: fact.exitCode },
              source: `facts:${strategy.id}`
            }).id
          );
          pushEvent(current, "dispatch", `\u7B56\u7565\u300C${strategy.label}\u300D\u91C7\u96C6\u4E86 ${facts.length} \u6761\u4E8B\u5B9E${failed.length ? `\uFF08${failed.map((item) => item.provider).join("\u3001")} \u91C7\u96C6\u5931\u8D25\uFF0C\u5DF2\u5982\u5B9E\u8BB0\u5F55\uFF09` : ""}`, {
            strategy: strategy.id,
            facts: facts.length,
            evidence: ids.length
          });
          return ids;
        });
        collected = { facts, evidenceIds };
        factsOf.set(strategy.id, collected);
      }
      factsText = renderFacts(collected.facts);
      factEvidenceIds = collected.evidenceIds;
    }
    const full = childPrompt({
      runTitle: run3.title,
      scope: run3.scope.paths.join(", ") || run3.scope.repo || describeScope(run3.scope),
      taskLabel: task.label,
      taskArea: task.area,
      taskPrompt: task.prompt,
      ...run3.scope.repo ? { repo: run3.scope.repo } : {},
      ...targets ? { targets } : {},
      ...run3.scope.claim ? { claim: run3.scope.claim } : {},
      ...strategy ? { strategy: { label: strategy.label, skill: strategy.skill } } : {},
      ...factsText ? { facts: factsText } : {}
    }, deps.webRecipe(), task.contractCheck ?? "");
    const createdTask = await createTask(
      deps,
      {
        label: task.label,
        area: task.area,
        prompt: full,
        provider,
        ...strategy ? { strategy: strategy.id, strategyLabel: strategy.label } : task.strategyLabel ? { strategyLabel: task.strategyLabel } : {},
        ...task.checkOf ? { checkOf: task.checkOf } : {}
      },
      factEvidenceIds
    );
    if (!createdTask) {
      return { started: [], settled: [], provider, concurrency: 0, unavailable: "\u8FD9\u6B21\u6D4B\u8BD5\u5728\u5206\u6D3E\u8FC7\u7A0B\u4E2D\u88AB\u6362\u6389\u4E86\uFF08\u88AB\u91CD\u5F00\u6216\u6E05\u7A7A\uFF09\uFF0C\u6CA1\u6709\u6D3E\u63A2\u9488\u3002\u91CD\u65B0\u5F00\u4E00\u6B21\u6D4B\u8BD5\u3002" };
    }
    created.push(createdTask);
  }
  await deps.mutate(
    (current) => pushEvent(current, "dispatch", `\u5E76\u884C\u5206\u6D3E ${created.length} \u4E2A\u63A2\u9488\uFF08provider=${provider}\uFF0C\u5E76\u53D1 ${concurrency}\uFF09`, {
      tasks: created.map((task) => task.label)
    })
  );
  const queue = [...created];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const task = queue.shift();
      if (!task) return;
      await runOne(deps, task, provider);
    }
  });
  const all = Promise.all(workers).then(() => cleanupAfterBatch(deps, run3, created));
  const uniqueUnknown = [...new Set(unknownStrategies)];
  const extras = {
    ...uniqueUnknown.length ? { unknownStrategies: uniqueUnknown } : {},
    ...checkBuild.unknown.length ? { unknownChecks: checkBuild.unknown } : {}
  };
  const started = created.map((task) => ({
    taskId: task.id,
    label: task.label,
    area: task.area,
    ...task.strategy ? { strategy: task.strategy } : {},
    ...task.checkOf ? { checkOf: task.checkOf } : {}
  }));
  if (!input.wait) {
    return { started, settled: [], provider, concurrency, background: all, ...extras };
  }
  await all;
  return {
    started,
    settled: created.map((task) => ({
      taskId: task.id,
      state: task.state,
      findingIds: task.findingIds,
      ...task.summary ? { summary: task.summary } : {},
      ...task.error ? { error: task.error } : {}
    })),
    provider,
    concurrency,
    background: all,
    ...extras
  };
}

// src/pro-tester/dispatch/start.ts
async function startProbes(deps, run3, input) {
  return dispatch(
    {
      run: run3,
      subagents: deps.subagents,
      parent: deps.parent,
      signal: deps.signal,
      webRecipe: deps.webRecipe,
      contractRecipe: deps.contractRecipe,
      cleanup: deps.cleanup,
      registerCases: deps.registerCases,
      // 会话在这里绑定一次：worker 只认"登记这个句柄"，不知道也不该知道这是哪个会话。
      ...deps.trackChild ? { trackChild: (child) => deps.trackChild(deps.sessionId, child) } : {},
      mutate: (change) => deps.store.mutate(change),
      log: deps.log,
      logWarn: deps.logWarn
    },
    input
  );
}
async function recordDispatchFailure(deps, runId, reason) {
  try {
    await deps.store.mutate((current) => {
      if (current.id !== runId) return;
      pushEvent(current, "note", `\u81EA\u52A8\u5F00\u8DD1\u5931\u8D25\uFF1A${reason}`);
    });
    (deps.logWarn ?? deps.log)?.("\u81EA\u52A8\u5F00\u8DD1\u5931\u8D25", { runId, reason });
  } catch (error) {
    (deps.logWarn ?? deps.log)?.("\u81EA\u52A8\u5F00\u8DD1\u5931\u8D25\uFF0C\u800C\u4E14\u8FD9\u6761\u539F\u56E0\u6CA1\u80FD\u8BB0\u8FDB run\uFF08run \u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF1F\uFF09", { runId, reason, error: error instanceof Error ? error.message : String(error) });
  }
}

// src/pro-tester/dispatch/verify-jobs.ts
var jobs = /* @__PURE__ */ new Map();
var VERIFY_JOB_MAX_AGE_MS = 2 * 60 * 6e4;
var VERIFY_JOB_IDLE_MS = 10 * 6e4;
var VERIFY_SWEEP_EVERY_MS = 6e4;
var sweeper;
function ensureSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    sweepVerifyJobs();
  }, VERIFY_SWEEP_EVERY_MS);
  sweeper.unref?.();
}
function verifyJobFor(runId) {
  return jobs.get(runId);
}
function registerVerifyJob(runId, job) {
  jobs.set(runId, job);
  ensureSweeper();
}
function releaseVerifyJob(runId, job) {
  if (job && jobs.get(runId) !== job) return;
  jobs.delete(runId);
}
function sweepVerifyJobs(maxAgeMs = VERIFY_JOB_MAX_AGE_MS, now = Date.now(), idleMs = VERIFY_JOB_IDLE_MS) {
  const removed = [];
  for (const [runId, job] of jobs) {
    const idle = now - job.lastDispatchAt >= idleMs;
    const tooOld = now - job.registeredAt >= maxAgeMs;
    if (!idle && !tooOld) continue;
    job.cancelled = true;
    jobs.delete(runId);
    removed.push(runId);
  }
  return removed;
}

// src/pro-tester/dispatch/verify.ts
var CHECK_BATCH = 6;
async function liveRun(deps, runId) {
  await deps.store.load();
  const run3 = deps.store.current();
  return run3 && run3.id === runId ? run3 : void 0;
}
function pendingIds(run3, job) {
  if (!run3) return [];
  const inFlight = new Set(run3.tasks.filter((task) => task.checkOf && isTaskActive(task)).map((task) => task.checkOf));
  return verifyTargets(run3).map((item) => item.finding.id).filter((id) => !job.attempted.has(id) && !inFlight.has(id) && (!job.requested || job.requested.has(id)));
}
async function verifyChecks(deps, runId, input = {}) {
  const batchSize = Math.max(1, input.batch ?? CHECK_BATCH);
  const staleAfter = input.staleAfterMs ?? 3e4;
  const running = verifyJobFor(runId);
  if (running) {
    const run3 = await liveRun(deps, runId);
    if (running.launched === 0 || Date.now() - running.lastDispatchAt < staleAfter) {
      return { batches: 0, dispatched: 0, remaining: pendingIds(run3, running).length, alreadyRunning: true };
    }
    running.cancelled = true;
    releaseVerifyJob(runId, running);
    try {
      await deps.store.mutate((current) => {
        if (current.id === runId) pushEvent(current, "verify", "\u4E0A\u4E00\u8F6E\u6821\u9A8C\u5DF2\u7ECF\u6CA1\u6709\u4EFB\u4F55\u5728\u98DE\u7684\u590D\u6838\u4EFB\u52A1\uFF0C\u4F46\u5B83\u7684\u6536\u5C3E\u6CA1\u6709\u56DE\u6765\uFF08\u5B50\u4EE3\u7406\u6CA1\u56DE\u8BDD\uFF1F\uFF09\u2014\u2014\u5DF2\u653E\u6389\u5B83\uFF0C\u8FD9\u6B21\u70B9\u51FB\u91CD\u65B0\u5F00\u4E00\u8F6E\u3002");
      });
    } catch (error) {
      (deps.logWarn ?? deps.log)?.("\u653E\u6389\u4E0A\u4E00\u8F6E\u6821\u9A8C\u65F6\uFF0C\u90A3\u6761\u8BF4\u660E\u6CA1\u843D\u8FDB run", { runId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const job = { attempted: /* @__PURE__ */ new Set(), launched: 0, lastDispatchAt: Date.now(), registeredAt: Date.now() };
  if (input.ids?.length) job.requested = new Set(input.ids);
  registerVerifyJob(runId, job);
  const unknown = [];
  let batches = 0;
  let dispatched = 0;
  const note = async (message2, data) => {
    try {
      await deps.store.mutate((current) => {
        if (current.id === runId) pushEvent(current, "verify", message2, data);
      });
    } catch (error) {
      (deps.logWarn ?? deps.log)?.("\u8FD9\u6761\u590D\u6838\u8BF4\u660E\u6CA1\u843D\u8FDB run", { message: message2, error: error instanceof Error ? error.message : String(error) });
    }
  };
  const finish = async (reason) => {
    const run3 = await liveRun(deps, runId);
    const left = run3 ? verifyTargets(run3).length : 0;
    if (reason) {
      await note(`\u590D\u6838\u6CA1\u6D3E\u5B8C\uFF1A${reason}\uFF08\u5DF2\u6D3E ${dispatched} \u6761\uFF0C\u8FD8\u6709 ${left} \u6761\u5F85\u68C0\u67E5\uFF09`);
      return;
    }
    if (left) await note(`\u590D\u6838\u6D3E\u53D1\u7ED3\u675F\uFF1A\u5171 ${dispatched} \u6761\uFF08${batches} \u6279\uFF09\uFF1B\u8FD8\u6709 ${left} \u6761\u4ECD\u662F\u5F85\u68C0\u67E5\uFF08\u590D\u6838\u4EFB\u52A1\u5931\u8D25\uFF09\u2014\u2014\u518D\u70B9\u4E00\u6B21\u300C\u6821\u9A8C\u5B8C\u6210\u60C5\u51B5\u300D\u53EF\u4EE5\u91CD\u8BD5\u3002`);
    else await note(`\u590D\u6838\u6D3E\u53D1\u7ED3\u675F\uFF1A\u5171 ${dispatched} \u6761\uFF08${batches} \u6279\uFF09\uFF0C\u5168\u90E8\u6D3E\u51FA\u53BB\u4E86\u3002`);
  };
  const step = async () => {
    if (job.cancelled) return { kind: "done" };
    const run3 = await liveRun(deps, runId);
    if (!run3) return { kind: "stopped", reason: "\u8FD9\u6B21\u6D4B\u8BD5\u5DF2\u7ECF\u88AB\u6362\u6389\u6216\u6E05\u7A7A\u4E86\u3002" };
    const open = pendingIds(run3, job);
    if (!open.length) return { kind: "done" };
    const batch = open.slice(0, batchSize);
    for (const id of batch) job.attempted.add(id);
    const result = await startProbes(deps, run3, { checks: batch });
    if (result.unavailable) return { kind: "stopped", reason: result.unavailable };
    for (const id of result.unknownChecks ?? []) unknown.push(id);
    batches += 1;
    job.launched += 1;
    job.lastDispatchAt = Date.now();
    dispatched += result.started.length;
    const rest = open.length - batch.length;
    await note(`\u590D\u6838\u5206\u6279\uFF1A\u672C\u6279 ${result.started.length} \u6761\u5DF2\u6D3E\u51FA\uFF08\u7D2F\u8BA1 ${dispatched} \u6761${rest ? `\uFF0C\u8FD8\u6709 ${rest} \u6761\u6CA1\u6D3E` : ""}\uFF09`, {
      batch: result.started.length,
      dispatched,
      rest,
      tasks: result.started.map((task) => task.taskId)
    });
    return result.background ? { kind: "dispatching", settled: result.background } : { kind: "done" };
  };
  let first;
  try {
    first = await step();
  } catch (error) {
    releaseVerifyJob(runId, job);
    throw error;
  }
  if (first.kind === "stopped") {
    releaseVerifyJob(runId, job);
    await finish(first.reason);
    const run3 = await liveRun(deps, runId);
    return { batches: 0, dispatched: 0, remaining: pendingIds(run3, job).length, unavailable: first.reason, ...unknown.length ? { unknown } : {} };
  }
  if (first.kind === "done" && batches === 0) {
    releaseVerifyJob(runId, job);
    return { batches: 0, dispatched: 0, remaining: 0, ...unknown.length ? { unknown } : {} };
  }
  const remaining = pendingIds(await liveRun(deps, runId), job).length;
  const continuation = (async () => {
    let settled = first.kind === "dispatching" ? first.settled : void 0;
    try {
      for (; ; ) {
        if (job.cancelled) return;
        if (settled) await settled;
        if (job.cancelled) return;
        const next = await step();
        if (next.kind === "stopped") {
          await finish(next.reason);
          return;
        }
        if (next.kind === "done") {
          await finish(void 0);
          return;
        }
        settled = next.settled;
      }
    } catch (error) {
      await finish(error instanceof Error ? error.message : String(error));
    } finally {
      releaseVerifyJob(runId, job);
    }
  })();
  if (input.wait) {
    await continuation;
    return { batches, dispatched, remaining: pendingIds(await liveRun(deps, runId), job).length, ...unknown.length ? { unknown } : {} };
  }
  void continuation;
  return { batches, dispatched, remaining, ...unknown.length ? { unknown } : {} };
}

// src/pro-tester/domain/governance-request.ts
function governanceRequestText(state, overlaps = []) {
  const stats = scenarioStats(state);
  const verdicts = governanceVerdicts(state);
  const summary = governanceSummary(state);
  const lines2 = [];
  lines2.push(`# \u6D4B\u8BD5\u65B9\u6848\u6CBB\u7406\uFF1A${state.repo}`);
  lines2.push("");
  lines2.push(`\u73B0\u72B6\uFF1A\u573A\u666F ${summary.scenarioCount} \u4E2A\uFF08\u5DF2\u786E\u8BA4 ${summary.confirmed}\uFF09\xB7 \u573A\u666F\u8986\u76D6\u7387 ${scenarioRateLabel(stats)} \xB7 \u7AEF\u5230\u7AEF\u8986\u76D6\u7387 ${percent(summary.e2e)} \xB7 \u603B\u8986\u76D6\u7387 ${percent(summary.total)}`);
  lines2.push(`\u7528\u4F8B\uFF1A${summary.cases} \u6761\uFF08\u53EF\u8FD0\u884C ${summary.runnableCases} \u6761\uFF09`);
  lines2.push("");
  lines2.push("## \u76EE\u6807\uFF08\u505A\u5B8C\u4E4B\u524D\u4E0D\u8981\u505C\uFF09");
  lines2.push("1. **\u7AEF\u5230\u7AEF\u573A\u666F\u5168\u8986\u76D6**\uFF1A\u5DF2\u786E\u8BA4\u7684\u573A\u666F\u6BCF\u4E00\u4E2A\u90FD\u8981\u6709\u80FD\u8DD1\u7684\u7AEF\u5230\u7AEF\u7528\u4F8B\uFF1B");
  lines2.push(`2. **\u4EE3\u7801\u8986\u76D6\u7387**\uFF1A\u7AEF\u5230\u7AEF\u573A\u666F\u5168\u8DD1\u8FC7\u4E4B\u540E \u2265 ${percent(COVERAGE_TARGETS.e2e)}\uFF0C\u52A0\u4E0A\u5355\u6D4B \u2265 ${percent(COVERAGE_TARGETS.total)}\uFF08\u6570\u5B57\u5FC5\u987B\u6765\u81EA\u771F\u8DD1\u8FC7\u7684\u8986\u76D6\u7387\u547D\u4EE4\uFF09\u3002`);
  lines2.push("");
  lines2.push("## \u6309\u8FD9\u4E2A\u987A\u5E8F\u505A");
  lines2.push('1. **\u8BBE\u8BA1\u573A\u666F\uFF08\u4E1A\u52A1\u94FE\u8DEF\uFF09**\uFF1A\u628A"\u8FD9\u4EFD\u4ED3\u5E93\u5BF9\u5916\u627F\u8BFA\u7684\u4E8B"\u62C6\u6210\u4E00\u6761\u6761\u7AEF\u5230\u7AEF\u573A\u666F\uFF08\u6BCF\u6761\uFF1A\u540D\u5B57 + \u6B65\u9AA4 + \u9A8C\u6536\u70B9\uFF09\uFF0C');
  lines2.push('   \u7528 `tester_coverage` **\u5148\u53EA\u4EA4\u5019\u9009**\uFF08status=proposed\uFF09\uFF0C\u5728\u5BF9\u8BDD\u91CC\u9010\u6761\u95EE\u6211"\u8981\u4E0D\u8981"\u2014\u2014**\u6211\u4E0D\u786E\u8BA4\u7684\u4E0D\u7B97\u6570**\uFF1B');
  lines2.push("2. **\u786E\u8BA4\u4E4B\u540E\u8865\u8986\u76D6**\uFF1A\u6BCF\u6761\u786E\u8BA4\u7684\u573A\u666F\u90FD\u8981\u6709\u7AEF\u5230\u7AEF\u7528\u4F8B\uFF08`tester_plan` \u6216\u53D1\u73B0\u4E0A\u7684 `case`\uFF09\uFF0C\u8DD1\u8FC7\u3001\u628A\u8F93\u51FA\u7559\u4E0B\uFF0C\u518D\u7528 `tester_coverage` \u5199\u8FDB coveredBy\uFF1B");
  lines2.push("3. **\u91CF\u8986\u76D6\u7387**\uFF1A\u771F\u8DD1\u4E00\u6B21\u8986\u76D6\u7387\uFF08\u7AEF\u5230\u7AEF\u4E00\u5957\u3001\u52A0\u4E0A\u5355\u6D4B\u4E00\u5957\uFF09\uFF0C\u628A\u547D\u4EE4\u4E0E\u8F93\u51FA\u4EA4\u7ED9 `tester_coverage`\uFF1B");
  lines2.push("4. **\u53CD\u590D\u63A2\u6D4B\u7559\u4E0B\u7684\u7528\u4F8B\u5806\u8981\u4E00\u8D77\u6CBB**\uFF1A\u91CD\u590D\u7684\u5408\u5E76\u3001\u5931\u6548\u7684\u6DD8\u6C70\u3001\u8001\u7528\u4F8B\u7684\u517C\u5BB9\u6027\uFF08\u8FD8\u80FD\u4E0D\u80FD\u8DD1\uFF09\u4E0E\u53EF\u7528\u6027\uFF08\u65AD\u8A00\u7684\u662F\u4E0D\u662F\u6B63\u786E\u884C\u4E3A\uFF09\u9010\u6761\u8FC7\u4E00\u904D\u2014\u2014");
  lines2.push('   \u76EE\u6807\u4E0D\u662F"\u7528\u4F8B\u66F4\u591A"\uFF0C\u662F"\u786E\u8BA4\u8FC7\u7684\u573A\u666F\u5168\u8986\u76D6 + \u8986\u76D6\u7387\u8FBE\u5230\u4E0B\u9650"\u3002');
  lines2.push("");
  lines2.push("## \u91CD\u590D\u7528\u4F8B\uFF08\u63A2\u6D4B\u5FC5\u7136\u4EA7\u7269\uFF1A**\u540C\u4E00\u4EF6\u4E8B\u88AB\u4E24\u4EFD\u6D4B\u8BD5**\uFF09");
  if (overlaps.length) {
    lines2.push(`\u673A\u68B0\u626B\u51FA ${overlaps.length} \u7EC4\u5019\u9009\uFF08\u540C\u6A21\u5757 / \u6807\u9898\u649E\u8F66\uFF09\u3002\u9010\u7EC4\u5904\u7F6E\uFF0C**\u5408\u5E76\u4F18\u5148\u4E8E\u65B0\u589E**\uFF1A`);
    for (const group of overlaps.slice(0, 12)) {
      lines2.push(`* ${group.why}\uFF1A\`${group.anchor}\` \u2192 ${group.caseIds.join("\u3001")}`);
    }
    lines2.push('\u5904\u7F6E\u53E3\u5F84\uFF1A\u91CD\u590D\u7684**\u5E76\u6210\u4E00\u4EFD**\uFF08\u5E76\u5B8C\u590D\u8DD1\uFF0C\u8986\u76D6\u4E0D\u8BB8\u6389\uFF09\uFF1B\u4E00\u4EFD\u8D70\u4E3B\u8DEF\u5F84\u3001\u4E00\u4EFD\u8865\u5206\u652F\u7684\uFF0C\u628A"\u4E3A\u4EC0\u4E48\u4E24\u4EFD\u90FD\u8981"\u5199\u8FDB note\uFF1B\u8BF4\u4E0D\u6E05\u76EE\u7684\u7684\u6DD8\u6C70\u3002');
  } else {
    lines2.push('\u673A\u68B0\u626B\u63CF\u6CA1\u53D1\u73B0\u660E\u663E\u91CD\u590D\uFF08\u540C\u6A21\u5757 / \u6807\u9898\u649E\u8F66\uFF09\u2014\u2014\u4F46"\u770B\u7740\u4E0D\u50CF"\u4E0D\u7B49\u4E8E"\u771F\u7684\u4E0D\u91CD\u590D"\uFF0C\u9010\u6761\u8BFB\u76EE\u7684\u4ECD\u7136\u8981\u505A\u3002');
  }
  lines2.push("");
  lines2.push("## \u73B0\u5728\u7684\u7F3A\u53E3");
  if (stats.pending.length) lines2.push(`* \u5F85\u4F60\u4E0E\u6211\u786E\u8BA4\u7684\u5019\u9009\u573A\u666F\uFF08${stats.pending.length}\uFF09\uFF1A${stats.pending.map((item) => item.name).join("\u3001")}`);
  if (stats.gaps.length) lines2.push(`* \u5DF2\u786E\u8BA4\u4F46\u6CA1\u6709\u8986\u76D6\u7684\u573A\u666F\uFF08${stats.gaps.length}\uFF09\uFF1A${stats.gaps.map((item) => item.name).join("\u3001")}`);
  if (!stats.pending.length && !stats.gaps.length) lines2.push("* \u573A\u666F\u8FD9\u4E00\u4FA7\u6CA1\u6709\u660E\u663E\u7F3A\u53E3\u2014\u2014\u628A\u8986\u76D6\u7387\u91CF\u51FA\u6765\uFF0C\u518D\u770B\u4EE3\u7801\u4FA7\u7684\u7F3A\u53E3\u3002");
  lines2.push(`* \u8986\u76D6\u7387\uFF1A${verdicts.e2e.text}\uFF1B${verdicts.total.text}`);
  lines2.push("");
  lines2.push('\u8FC7\u7A0B\u4E2D\u6BCF\u4E00\u6B65\u90FD\u76F4\u63A5\u8DDF\u6211\u786E\u8BA4\uFF08\u5C24\u5176\u662F\u573A\u666F\u6E05\u5355\u4E0E"\u8981\u4E0D\u8981\u8865\u8FD9\u6761"\uFF09\uFF0C\u522B\u6512\u5230\u6700\u540E\u4E00\u6B21\u6027\u95EE\u6211\u3002');
  return lines2.join("\n");
}

// src/pro-tester/panel-rpc/governance-handlers.ts
var governanceHandlers = {
  /**
  * 场景的"要不要做"：**人的判断，点一下就该生效**（不必绕模型）。
    *
  * 改完立刻落盘，并把新的一份回给面板——回执就是新状态，面板不用再拉一次（也不会出现"点了没反应"）。
    */
  "pro-tester/scenario": async (body, deps) => {
    const { cwd, source } = cwdForPanel(deps, body);
    const id = textOf(body, "id");
    const status = textOf(body, "status");
    if (!id) throw new Error("\u6CA1\u7ED9\u573A\u666F id\u3002");
    if (status !== "confirmed" && status !== "rejected") throw new Error(`\u573A\u666F\u72B6\u6001\u53EA\u652F\u6301 confirmed / rejected\uFF08\u6536\u5230 ${status || "\u7A7A"}\uFF09\u3002`);
    const { state } = await loadGovernance(cwd);
    const scenario = state.scenarios.find((item) => item.id === id);
    if (!scenario) throw new Error(`\u8FD9\u4EFD\u4ED3\u5E93\u7684\u6CBB\u7406\u91CC\u6CA1\u6709\u573A\u666F ${id}\uFF08\u53EF\u80FD\u521A\u88AB\u6E05\u6389\uFF0C\u5237\u65B0\u770B\u770B\uFF09\u3002`);
    if (status === "rejected") {
      state.scenarios = state.scenarios.filter((item) => item.id !== id);
      for (const item of state.cases) if (item.scenarioId === id) item.status = "dropped";
      const pruned = await saveGovernance(state);
      deps.log('\u6D4B\u8BD5\u65B9\u6848\u6CBB\u7406\uFF1A\u573A\u666F\u6807\u6210"\u4E0D\u9700\u8981"\u5E76\u5220\u9664', { repo: cwd, scenario: scenario.name, pruned: pruned.removed.length });
      return { ...state, cwdSource: source, removed: scenario.name, ...pruned.removed.length ? { prunedCases: pruned.removed } : {} };
    }
    scenario.status = status;
    scenario.at = Date.now();
    await saveGovernance(state);
    deps.log("\u6D4B\u8BD5\u65B9\u6848\u6CBB\u7406\uFF1A\u573A\u666F\u72B6\u6001\u6539\u4E86", { repo: cwd, scenario: scenario.name, status });
    return { ...state, cwdSource: source };
  },
  /**
  * 「开始治理」：与「开始修复」同一条链路——把目标说明**注入主对话并唤醒**（`notifyMainSession`）。
    *
  * 目标说明由域层生成（现状 + 目标 + 顺序 + 纪律 + 缺口逐条点名），端点只负责投递，
  * 并如实回报"投没投出去、会不会自己开始"。
    */
  "pro-tester/govern": async (body, deps) => {
    const { cwd } = cwdForPanel(deps, body);
    if (!deps.notifyMainSession) throw new Error("\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u63A5\u4E0A\u4E3B\u5BF9\u8BDD\u901A\u9053\uFF08agents \u670D\u52A1\uFF09\uFF0C\u65E0\u6CD5\u628A\u6CBB\u7406\u76EE\u6807\u6295\u8FDB\u53BB\u3002");
    const { state } = await loadGovernance(cwd);
    const sessionId = textOf(body, "sessionId");
    const injected = deps.notifyMainSession(sessionId, governanceRequestText(state, scanCaseOverlaps(cwd, state.cases)));
    if (!injected.ok) throw new Error(injected.reason ?? "\u6295\u9012\u5931\u8D25\u3002");
    const stats = scenarioStats(state);
    deps.log("\u628A\u6CBB\u7406\u76EE\u6807\u6295\u8FDB\u4E3B\u5BF9\u8BDD", { repo: cwd, pending: stats.pending.length, gaps: stats.gaps.length, woke: injected.woke ?? true });
    return { injected: true, pending: stats.pending.length, gaps: stats.gaps.length, woke: injected.woke ?? true };
  }
};

// src/pro-tester/panel-rpc/run-control-handlers.ts
var runControlHandlers = {
  /**
  * 「停止」：**探测与校验共用**的急停——取消共享信号 + 把所有子代理显式关掉 + 在跑/排队的任务落成 `aborted`。
    *
  * 为什么要有它（用户提的需求）：探测与复核都是分钟级的后台活，派出去了没有回头路。
  * 状态不自己发明：判据仍是 `isTaskActive` / `settleTask`，停完的任务就是 `aborted`
  * （报告与面板的统计里 aborted 本来就有归宿）。
    */
  "pro-tester/stop": async (body, deps) => {
    const sessionId = textOf(body, "sessionId");
    const store = deps.storeFor(sessionId);
    await store.load();
    const run3 = store.current();
    const stopped = deps.stopSession ? await deps.stopSession(sessionId) : { children: 0, errors: ["\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u63A5\u4E0A\u505C\u6B62\u5F00\u5173\uFF08\u6CA1\u6CE8\u5165 stopSession\uFF09"] };
    const active = run3 ? run3.tasks.filter((task) => isTaskActive(task)) : [];
    if (run3 && active.length) {
      await store.mutate((current) => {
        for (const task of current.tasks) {
          if (!isTaskActive(task)) continue;
          settleTask(current, task, { state: "aborted", error: `\u7528\u6237\u70B9\u4E86\u505C\u6B62\uFF1A\u6240\u6709\u5B50\u4EE3\u7406\u5DF2\u5173\u95ED\uFF08${stopped.children} \u4E2A\uFF09` });
        }
        pushEvent(current, "note", `\u505C\u6B62\uFF1A${active.length} \u4E2A\u5728\u8DD1/\u6392\u961F\u7684\u4EFB\u52A1\u5DF2\u4E2D\u6B62\uFF0C\u5173\u95ED ${stopped.children} \u4E2A\u5B50\u4EE3\u7406`, { children: stopped.children, tasks: active.length });
      });
    }
    deps.log("\u9762\u677F\u70B9\u4E86\u505C\u6B62", { sessionId, tasks: active.length, children: stopped.children, errors: stopped.errors.length });
    return { stopped: active.length, children: stopped.children, errors: stopped.errors };
  }
};

// src/pro-tester/dispatch/start-run.ts
async function startRun(deps, input) {
  const targets = input.targets ?? [];
  const description = input.description?.trim() ?? "";
  const scope = buildScope({
    cwd: input.cwd,
    targets,
    paths: input.paths ?? [],
    ...input.repo ? { repo: input.repo } : {},
    claim: input.claim?.trim() || description,
    ...input.strategies?.length ? { strategies: input.strategies } : {}
  });
  const mode = scope.mode;
  const title = input.title?.trim() || description || (targets.length ? `\u63D0\u4EA4\u8BB0\u5F55\uFF1A${targets.length} \u9879` : "\u672A\u547D\u540D\u7684\u4E00\u6B21\u6D4B\u8BD5");
  const run3 = createRun(title, scope);
  const started = mode === "git" ? `\u4ECE\u63D0\u4EA4\u8BB0\u5F55\u5F00\u59CB\u4E00\u6B21\u6D4B\u8BD5\uFF1A${targets.map((target) => target.label || target.name).join("\uFF1B")}` : description ? `\u5F00\u59CB\u4E00\u6B21\u6D4B\u8BD5\uFF1A${description}\uFF08\u8303\u56F4\u6839\uFF1A${scope.repo}\uFF09` : `\u5F00\u59CB\u4E00\u6B21\u6D4B\u8BD5\uFF1A\u6CA1\u6709\u7ED9\u8303\u56F4\uFF0C\u7531\u6A21\u578B\u81EA\u884C\u5224\u65AD\uFF08\u8303\u56F4\u6839\uFF1A${scope.repo}\uFF09`;
  pushEvent(run3, "scout", started, {
    mode,
    ...targets.length ? { targets: targets.map((target) => ({ repo: target.name, kind: target.kind, ...target.ref ? { ref: target.ref } : {}, files: target.files.length })) } : {}
  });
  deps.store.set(run3);
  await deps.store.persist();
  deps.log?.("\u5F00\u59CB\u4E00\u6B21\u6D4B\u8BD5", { runId: run3.id, title: run3.title, mode, targets: targets.length });
  return { run: run3, started };
}
function splitStrategies(requested, known) {
  const strategies = [];
  const unknown = [];
  for (const id of requested) {
    const resolved = strategyIdOf(id) ?? id;
    if (known.includes(resolved)) strategies.push(resolved);
    else unknown.push(id);
  }
  return { strategies, unknown };
}

// src/pro-tester/domain/fix-request.ts
function capFixes(items, limit) {
  return [...items.slice(0, limit), ...items.slice(limit).filter((item) => item.status === "obsolete")];
}
function indexLine(item, index) {
  const finding = item.finding;
  const verdict = item.status === "open" ? "" : `\uFF08\u590D\u6838\u7ED3\u8BBA\uFF1A${checkStatusLabel(item.status)}\uFF09`;
  const where = finding.where ? ` \xB7 ${finding.where}` : "";
  return `${index + 1}. [${finding.severity}] ${finding.title}${verdict}${where}`;
}
function fixRequestText(run3, limit = 40) {
  const items = fixTargets(run3);
  const kept = capFixes(items, limit);
  const obsolete = kept.filter((item) => item.status === "obsolete").length;
  const rescued = kept.length - limit;
  const dropped = items.length - kept.length;
  const cut = rescued > 0 ? `\uFF1B\u8FD9\u91CC\u5217\u51FA\u524D ${limit} \u6761\uFF0C\u53E6\u5916\u628A\u6392\u5E8F\u9760\u540E\u88AB\u88C1\u6389\u7684 ${rescued} \u6761\u300C\u573A\u666F\u5DF2\u53D8\u300D\u8865\u4E86\u56DE\u6765` : dropped > 0 ? `\uFF0C\u8FD9\u91CC\u5217\u51FA\u524D ${limit} \u6761\uFF08\u8FD8\u6709 ${dropped} \u6761\u6CA1\u5217\uFF0C\u5168\u90E8\u6761\u76EE\u5728\u62A5\u544A\u91CC\uFF09` : "";
  const lines2 = kept.map((item, index) => [indexLine(item, index), ...obsoleteBlock(run3, item)].join("\n"));
  return [
    `\u3010\u6D4B\u8BD5\u4E13\u5BB6\u3011\u300C${run3.title}\u300D\u6709 ${items.length} \u6761\u8981\u5904\u7406\u7684\u6761\u76EE\uFF08\u6309\u4E3B\u6B21\u6392\u5E8F${cut}\uFF09${obsolete ? `\u2014\u2014\u5176\u4E2D ${obsolete} \u6761\u5DF2\u590D\u6838\u4E3A\u300C\u573A\u666F\u5DF2\u53D8\u300D\uFF1A\u539F\u5224\u636E/\u4F4D\u7F6E\u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF0C\u6BCF\u6761\u4E0B\u9762\u5199\u4E86"\u573A\u666F\u5982\u4F55\u6539\u53D8"` : ""}\uFF1A`,
    "",
    ...lines2,
    "",
    // **索引与细节分开**：这里是索引，逐条的根因 / 复现 / 期望 / 证据原文在报告文件里。
    ...run3.reportPath ? [`\u9010\u6761\u7684\u6839\u56E0\u3001\u590D\u73B0\u6B65\u9AA4\u3001\u671F\u671B\u4E0E\u5B9E\u9645\u3001\u8BC1\u636E\u539F\u6587\u90FD\u5728\u62A5\u544A\u91CC\uFF08\u8981\u7EC6\u8282\u5C31 read \u5B83\uFF0C\u522B\u628A\u62A5\u544A\u642C\u56DE\u5BF9\u8BDD\uFF09\uFF1A\`${run3.reportPath}\``] : ["\u8FD9\u4EFD run \u8FD8\u6CA1\u51FA\u8FC7\u62A5\u544A\uFF1A\u8981\u9010\u6761\u7684\u6839\u56E0\u4E0E\u8BC1\u636E\u539F\u6587\uFF0C\u5148 `tester_report` \u843D\u4E00\u4EFD\uFF0C\u8DEF\u5F84\u4F1A\u51FA\u73B0\u5728\u8FD9\u91CC\u3002"],
    "",
    // 这条消息是**给模型干活的工单**：只留"干什么、别自吹"。复核怎么走是用户自己在面板上的操作，
    // 不该塞进模型的任务里（真反馈：后半句多余）。也不用 markdown（这条消息以纯文本呈现）。
    // 还有一条真反馈：多条问题常常共享同一个改动点（同一处判据 / 同一张表 / 同一段编排），
    // 逐条打补丁的结果往往是同一规则又写一份——所以先归组、共享点只改一次，并说清覆盖了哪几条。
    "\u8BF7\u9010\u6761\u4FEE\u590D\u3002",
    "\u52A8\u624B\u524D\u5148\u5F52\u7EC4\uFF1A\u591A\u6761\u95EE\u9898\u53EF\u80FD\u5171\u4EAB\u540C\u4E00\u4E2A\u6539\u52A8\u70B9\uFF08\u540C\u4E00\u5904\u5224\u636E / \u540C\u4E00\u5F20\u8868 / \u540C\u4E00\u6BB5\u7F16\u6392\uFF09\u3002\u5148\u6309\u6839\u56E0\u5F52\u7C7B\uFF0C\u628A\u5171\u4EAB\u70B9\u6539\u4E00\u6B21\uFF0C\u522B\u9010\u6761\u6253\u8865\u4E01\u2014\u2014\u9010\u6761\u8865\u51FA\u6765\u7684\uFF0C\u5F80\u5F80\u5C31\u662F\u540C\u4E00\u89C4\u5219\u7684\u7B2C\u4E8C\u4EFD\u5B9E\u73B0\u3002",
    "\u6539\u5B8C\u5BF9\u7167\u6BCF\u6761\u7684\u6765\u6E90\u4E0E\u590D\u73B0\uFF0C\u8BF4\u6E05\u8FD9\u6B21\u6539\u52A8\u8986\u76D6\uFF08\u6216\u7275\u8FDE\uFF09\u4E86\u54EA\u51E0\u6761\uFF0C\u6CA1\u52A8\u7684\u5355\u72EC\u5217\u51FA\u6765\uFF1B\u88AB\u7275\u8FDE\u5230\u7684\u6761\u76EE\u8981\u56DE\u53BB\u786E\u8BA4\u6CA1\u6709\u56DE\u9000\u3002",
    "\u4FEE\u5B8C\u4E0D\u8981\u81EA\u5DF1\u5BA3\u5E03\u901A\u8FC7\u3002"
  ].join("\n");
}
function obsoleteBlock(run3, item) {
  if (item.status !== "obsolete") return [];
  const ids = item.result?.evidenceIds ?? [];
  const commands = run3.evidence.filter((evidence) => ids.includes(evidence.id)).map((evidence) => evidence.command);
  return [
    `   \u573A\u666F\u5982\u4F55\u6539\u53D8\uFF1A${item.result?.note ?? "\u90A3\u6761\u590D\u6838\u6CA1\u5199\u8BF4\u660E\u2014\u2014\u53EA\u80FD\u770B\u5B83\u5F53\u65F6\u8DD1\u7684\u547D\u4EE4\u4E0E\u8F93\u51FA"}`,
    commands.length ? `   \u590D\u6838\u4F9D\u636E\uFF08\u5F53\u65F6\u7684\u547D\u4EE4\uFF09\uFF1A${commands.join(" \uFF1B")}` : "",
    "   \u539F\u5224\u636E/\u4F4D\u7F6E\u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF1A\u6309\u4E0A\u9762\u7684\u65B0\u573A\u666F\u91CD\u65B0\u5224\u65AD\u8FD9\u6761\u95EE\u9898\u8FD8\u5728\u4E0D\u5728\u2014\u2014\u5728\u5C31\u6309\u65B0\u4F4D\u7F6E\u4FEE\uFF0C\u4E0D\u5728\u5C31\u8BF4\u660E\u4F9D\u636E\u3002"
  ].filter(Boolean);
}

// src/pro-tester/domain/panel-endpoints.ts
var RUN_CASE_KEYS = {
  /** 这次调用属于哪个会话（面板每次必带，宿主据此取那一份 run）。 */
  session: "sessionId",
  /** 跑哪条发现的用例（发现 id）。 */
  finding: "findingId"
};

// src/pro-tester/panel-rpc/handlers.ts
var panelHandlers = {
  ...governanceHandlers,
  ...runControlHandlers,
  // 读侧四件（state / detail / report / repos）住在 `read-handlers.ts`：这里只把名字挂上。
  ...readHandlers,
  "pro-tester/new": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    const { cwd, source: cwdSource } = cwdForPanel(deps, body);
    const targets = await expandSelections(body, cwd);
    const requested = Array.isArray(body.strategies) ? body.strategies.filter((id) => typeof id === "string") : [];
    const { strategies, unknown } = splitStrategies(requested, STRATEGY_IDS);
    if (unknown.length) throw new Error(`\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E9B\u5206\u6790\u65B9\u5411\uFF1A${unknown.join("\u3001")}\u3002\u8FD9\u53F0\u5BBF\u4E3B\u4E0A\u7684\u65B9\u5411\uFF1A${STRATEGY_IDS.join("\u3001")}\u3002`);
    const { run: run3 } = await startRun(
      { store, log: (message2, data) => deps.log(message2, data) },
      {
        cwd,
        targets,
        paths: Array.isArray(body.paths) ? body.paths.filter((path) => typeof path === "string") : [],
        ...typeof body.repo === "string" && body.repo ? { repo: body.repo } : {},
        ...typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {},
        ...typeof body.description === "string" && body.description.trim() ? { description: body.description.trim() } : {},
        ...strategies.length ? { strategies } : {}
      }
    );
    const probes = probeDeps(deps, body);
    let autoDispatch;
    try {
      const result = await startProbes(probes, run3, strategies.length ? { strategies } : {});
      autoDispatch = result.unavailable ? { started: false, reason: result.unavailable } : { started: true, provider: result.provider, concurrency: result.concurrency, tasks: result.started.length };
      if (result.unavailable) await recordDispatchFailure(probes, run3.id, result.unavailable);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await recordDispatchFailure(probes, run3.id, reason);
      autoDispatch = { started: false, reason };
    }
    return { run: panelRun(run3), autoDispatch, cwdSource };
  },
  /**
   * 面板点「重跑」：重跑选中的方向（默认是**没跑成**的那些），或补派还没派过的方向。
   *
   * 它不再是"启动开关"——新建已经会自动开跑（见 `startProbes`）。留着它是为了**失败可恢复**：
   * 探针挂了、宿主当时不能并行、方向被收窄过，都可以在这里补一笔，而不用重新建一次测试。
   *
   * 与 `tester_dispatch` 走同一条 `dispatch()`——面板只是另一个入口，行为与工具一致。
   * 拿不到父代理或没有子代理服务时**如实报错**，而不是让按钮看起来点成功了。
   */
  "pro-tester/dispatch": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\uFF1A\u5148\u5728\u9762\u677F\u91CC\u65B0\u5EFA\u4E00\u6B21\u6D4B\u8BD5\uFF08\u6216\u8BA9\u6A21\u578B\u7528 tester_run \u5F00\u4E00\u4E2A\uFF09\u3002");
    const requested = Array.isArray(body.strategies) ? body.strategies.filter((id) => typeof id === "string") : [];
    const { strategies, unknown } = splitStrategies(requested, STRATEGY_IDS);
    if (unknown.length) throw new Error(`\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E9B\u5206\u6790\u65B9\u5411\uFF1A${unknown.join("\u3001")}\u3002\u8FD9\u53F0\u5BBF\u4E3B\u4E0A\u7684\u65B9\u5411\uFF1A${STRATEGY_IDS.join("\u3001")}\u3002`);
    const result = await startProbes(probeDeps(deps, body), run3, strategies.length ? { strategies } : {});
    if (result.unavailable) throw new Error(result.unavailable);
    deps.log("\u9762\u677F\u91CD\u8DD1\u65B9\u5411", { runId: run3.id, strategies: strategies.length ? strategies : "(\u5168\u90E8)" });
    return { dispatched: true, provider: result.provider, concurrency: result.concurrency, started: result.started };
  },
  /**
   * 面板点「跑用例」：把这条发现里的用例代码**落盘真跑**，输出归档成证据（`dispatch/run-case.ts`）。
   *
   * 一条发现从此有结论：现象被抓住 / 这条路径这次是好的 / 超时 / 没跑起来 / 还没跑过——
   * 而不是一句读起来很顺的描述。回执就是 `RunCaseReply`（窄契约，键名与面板共用一份）。
   */
  "pro-tester/run-case": async (body, deps) => {
    const store = deps.storeFor(textOf(body, RUN_CASE_KEYS.session));
    await store.load();
    const run3 = store.current();
    if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\u3002");
    const id = textOf(body, RUN_CASE_KEYS.finding);
    const sessionId = textOf(body, RUN_CASE_KEYS.session);
    if (!id) throw new Error(`\u8981\u8DD1\u54EA\u6761\u53D1\u73B0\u7684\u7528\u4F8B\uFF1F\u6CA1\u7ED9 ${RUN_CASE_KEYS.finding}\u3002`);
    if (!deps.runCase) throw new Error("\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u6709\u63A5\u4E0A\u300C\u8DD1\u7528\u4F8B\u300D\u7684\u6267\u884C\u9762\uFF08\u63D2\u4EF6\u7248\u672C\u5BF9\u4E0D\u4E0A\uFF09\u3002");
    const result = await deps.runCase(store, run3.id, id);
    if (!result.ok) {
      (deps.logWarn ?? deps.log)("\u8DD1\u7528\u4F8B\u5931\u8D25", { sessionId, runId: run3.id, finding: id, reason: result.reason ?? "\u8FD9\u6761\u7528\u4F8B\u8DD1\u4E0D\u8D77\u6765\u3002" });
      throw new Error(result.reason ?? "\u8FD9\u6761\u7528\u4F8B\u8DD1\u4E0D\u8D77\u6765\u3002");
    }
    deps.log("\u8DD1\u4E86\u4E00\u6761\u7528\u4F8B", { sessionId, runId: run3.id, finding: id, exitCode: result.exitCode, outcome: result.outcome, reproduced: result.reproduced ?? false, ...result.timedOut ? { timedOut: true } : {} });
    const reply = {
      outcome: result.outcome ?? "not-run",
      exitCode: result.exitCode ?? -1,
      evidenceId: result.evidenceId ?? "",
      reply: result.reply ?? result.output ?? "",
      command: result.command ?? "",
      file: result.file ?? ""
    };
    return reply;
  },
  /** 从待检查清单里删除（`undo` 则恢复）：只动清单，不删发现与证据。 */
  "pro-tester/dismiss": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\u3002");
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string") : [];
    if (!ids.length) throw new Error("\u6CA1\u6709\u8981\u64CD\u4F5C\u7684\u5F85\u68C0\u67E5\u9879\u3002");
    const undo = body.undo === true;
    dismissChecks(run3, ids, !undo);
    await store.persist();
    deps.log(undo ? "\u9762\u677F\u6062\u590D\u4E86\u5F85\u68C0\u67E5\u9879" : "\u9762\u677F\u5220\u9664\u4E86\u5F85\u68C0\u67E5\u9879", { count: ids.length });
    return { dismissed: run3.checklist?.dismissed?.length ?? 0 };
  },
  /**
   * 面板点「校验完成情况」：把待检查项**复核到底**——分批派、批完自动接下一批（`dispatch/verify.ts`）；
   * 已经有一轮在跑时不重复派（如实回 `alreadyRunning`）。复核只回答"这条还在不在"（`dispatch/check.ts`）。
   */
  "pro-tester/verify": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\u3002");
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string") : [];
    const outcome = await verifyChecks(probeDeps(deps, body), run3.id, ids.length ? { ids } : {});
    if (outcome.unavailable) throw new Error(outcome.unavailable);
    if (!outcome.batches && !outcome.alreadyRunning && !outcome.remaining) throw new Error("\u6CA1\u6709\u8981\u590D\u6838\u7684\u6761\u76EE\uFF1A\u5F85\u68C0\u67E5\u4E0E\u4ECD\u672A\u4FEE\u590D\u90FD\u662F\u7A7A\u7684\uFF08\u6E05\u5355\u7A7A\u4E86\uFF0C\u6216\u5168\u90E8\u590D\u6838\u6210\u5DF2\u4FEE\u590D\u4E86\uFF09\u3002");
    deps.log("\u9762\u677F\u53D1\u8D77\u590D\u6838", { runId: run3.id, dispatched: outcome.dispatched, remaining: outcome.remaining });
    return {
      dispatched: outcome.dispatched,
      remaining: outcome.remaining,
      alreadyRunning: outcome.alreadyRunning ?? false,
      ...outcome.unknown?.length ? { unknownChecks: outcome.unknown } : {}
    };
  },
  /**
   * 面板点「开始修复」：把要处理的条目（待检查 + 仍未修复 + **场景已变**）作为一条用户消息投进主对话，
   * **并唤醒它**。判据只有 `domain/checklist.ts` 的 `fixTargets` 一份——面板那颗按钮用的也是它，
   * 所以按钮上"有几条"与消息里"投了几条"不会各说各话。
   *
   * 投不出去（没有 agents 服务 / 会话不在内存里）就**如实报错**；投得出去但没能唤醒（宿主只支持
   * `inject`）也如实回报 `woke: false`，面板会说清"它不会自己开始"（见 `host/notify.ts`）。
   */
  "pro-tester/fix": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const run3 = store.current();
    if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\u3002");
    const items = fixTargets(run3);
    if (!items.length) throw new Error('\u6CA1\u6709\u8981\u5904\u7406\u7684\u6761\u76EE\uFF1A\u6E05\u5355\u4E3A\u7A7A\uFF0C\u6216\u5168\u90E8\u90FD\u590D\u6838\u6210"\u5DF2\u4FEE\u590D / \u8BF4\u4E0D\u6E05"\u4E86\u3002');
    if (!deps.notifyMainSession) throw new Error("\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u63A5\u4E0A\u4E3B\u5BF9\u8BDD\u901A\u9053\uFF08agents \u670D\u52A1\uFF09\uFF0C\u65E0\u6CD5\u628A\u6E05\u5355\u6295\u8FDB\u53BB\u3002");
    const sessionId = textOf(body, "sessionId");
    const injected = deps.notifyMainSession(sessionId, fixRequestText(run3));
    if (!injected.ok) throw new Error(injected.reason ?? "\u6295\u9012\u5931\u8D25\u3002");
    const obsolete = items.filter((item) => item.status === "obsolete").length;
    deps.log("\u628A\u8981\u5904\u7406\u7684\u6E05\u5355\u6295\u8FDB\u4E3B\u5BF9\u8BDD", { runId: run3.id, items: items.length, obsolete, woke: injected.woke ?? true });
    return { injected: true, items: items.length, obsolete, woke: injected.woke ?? true };
  },
  "pro-tester/clear": async (body, deps) => {
    const store = deps.storeFor(textOf(body, "sessionId"));
    await store.load();
    const before = store.current();
    const counts = before ? { runId: before.id, title: before.title, findings: before.findings.length, tasks: before.tasks.length, evidence: before.evidence.length } : {};
    await store.clear();
    let cleaned;
    if (before && deps.cleanup) {
      try {
        const report = await deps.cleanup({
          runId: before.id,
          ...before.scope.repo ? { scopeRepo: before.scope.repo } : {},
          probeSessionIds: before.tasks.map((task) => task.childId).filter((id) => Boolean(id)),
          caseFiles: true
        });
        cleaned = describeCleanup(report);
      } catch (error) {
        deps.logWarn?.("\u6E05\u7A7A\u4E4B\u540E\u7684\u6536\u5C3E\u6E05\u7406\u5931\u8D25\uFF08run \u5DF2\u6E05\u6389\uFF09", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    deps.log("\u9762\u677F\u6E05\u7A7A\u4E86 run", { sessionId: textOf(body, "sessionId"), ...counts, ...cleaned ? { cleanup: cleaned } : {} });
    return { cleared: true, ...cleaned ? { cleanup: cleaned } : {} };
  }
};

// src/pro-tester/panel-rpc/router.ts
var done = (value) => ({ ok: true, value });
var fail = (message2) => ({ ok: false, error: { code: "pro-tester/error", message: message2, details: {} } });
async function handlePanelEndpoint(endpoint, payload, deps) {
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  if (!(endpoint in panelHandlers)) return fail(`Unknown Pro Tester endpoint: ${endpoint}`);
  try {
    const handler = panelHandlers[endpoint];
    return done(await handler(body, deps));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

// src/pro-tester/persistence/home.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync2, readdirSync as readdirSync4 } from "node:fs";
import { homedir } from "node:os";
import { join as join8 } from "node:path";
var NO_SESSION = "__no-session__";
function goodTesterHome() {
  return process.env.MESH_PRO_TESTER_HOME || join8(homedir(), ".agent-mesh", "pro-tester");
}
function sessionKey(sessionId) {
  const trimmed = sessionId?.trim();
  return trimmed ? trimmed.replace(/[^A-Za-z0-9._-]/g, "_") : NO_SESSION;
}
function runPath(sessionId) {
  return join8(goodTesterHome(), "runs", `${sessionKey(sessionId)}.json`);
}
function legacyRunPath() {
  return join8(goodTesterHome(), "run.json");
}
var hasLegacyRun = () => existsSync7(legacyRunPath());
function runFiles() {
  const dir = join8(goodTesterHome(), "runs");
  try {
    return readdirSync4(dir).filter((name2) => name2.endsWith(".json")).map((name2) => join8(dir, name2));
  } catch {
    return [];
  }
}
function ensureRunsDir() {
  try {
    mkdirSync2(join8(goodTesterHome(), "runs"), { recursive: true, mode: 448 });
  } catch {
  }
}

// src/pro-tester/persistence/normalize.ts
var NotARunError = class extends Error {
  constructor(reason) {
    super(`\u8FD9\u4E0D\u662F\u4E00\u4EFD run\uFF1A${reason}`);
    this.name = "NotARunError";
  }
};
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isMissing = (value) => value === void 0 || value === null;
function arrayOf(value, field) {
  if (isMissing(value)) return [];
  if (!Array.isArray(value)) throw new NotARunError(`${field} \u4E0D\u662F\u6570\u7EC4\uFF08\u662F ${typeof value}\uFF09`);
  return value;
}
function taskStateOf(raw) {
  return TASK_STATES.includes(raw) ? raw : "failed";
}
function taskOf(raw, index) {
  const task = isRecord(raw) ? raw : {};
  return {
    ...task,
    state: taskStateOf(task.state),
    findingIds: arrayOf(task.findingIds, `tasks[${index}].findingIds`),
    evidenceIds: arrayOf(task.evidenceIds, `tasks[${index}].evidenceIds`),
    commandsRun: typeof task.commandsRun === "number" && Number.isFinite(task.commandsRun) ? task.commandsRun : 0
  };
}
function findingOf(raw, index) {
  const finding = isRecord(raw) ? raw : {};
  const kind = finding.kind;
  const severity = finding.severity;
  const item = normalizeCase(finding.case);
  return {
    ...finding,
    // 未知枚举值归一化：统计与排序都按合法集合走，绝不产生 NaN 键。
    kind: FINDING_KINDS.includes(kind) ? kind : "risk",
    severity: SEVERITIES.includes(severity) ? severity : "minor",
    evidenceLevel: finding.evidenceLevel === "verified" ? "verified" : "static",
    evidenceIds: arrayOf(finding.evidenceIds, `findings[${index}].evidenceIds`),
    ...item ? { case: item } : { case: void 0 }
  };
}
function checkResultOf(raw) {
  const result = isRecord(raw) ? raw : {};
  if (!CHECK_STATUSES.includes(result.status)) return void 0;
  return {
    ...result,
    status: result.status,
    ...result.evidenceIds === void 0 ? {} : { evidenceIds: arrayOf(result.evidenceIds, "checklist.results[].evidenceIds") }
  };
}
var DROPPED_PREFIX = "\u5F85\u68C0\u67E5\u6E05\u5355\u91CC\u6709\u8BA4\u4E0D\u51FA\u6765\u7684\u590D\u6838\u7ED3\u8BBA";
function withDroppedVerdicts(events, dropped) {
  if (!dropped.length) return events;
  const message2 = `${DROPPED_PREFIX}\uFF08${dropped.join("\u3001")}\uFF09\uFF1A\u8FD9\u4E9B\u8BB0\u5F55\u5DF2\u4E22\u5F03\uFF0C\u5BF9\u5E94\u7684\u53D1\u73B0\u56DE\u5230\u300C\u5F85\u68C0\u67E5\u300D\u2014\u2014\u8BA4\u4E0D\u51FA\u6765\u7684\u7ED3\u8BBA\u4E0D\u80FD\u9876\u66FF\u6210\u300C\u8BF4\u4E0D\u6E05\u300D\uFF0C\u90A3\u662F\u5728\u66FF\u590D\u6838\u8005\u8BF4\u8BDD\u3002`;
  if (events.some((event) => event.message === message2)) return events;
  return [...events, { at: Date.now(), phase: "note", message: message2 }];
}
function normalizeRun(input) {
  if (!isRecord(input)) throw new NotARunError(`\u9876\u5C42\u4E0D\u662F\u5BF9\u8C61\uFF08\u662F ${Array.isArray(input) ? "\u6570\u7EC4" : typeof input}\uFF09`);
  if (typeof input.id !== "string" || !input.id.trim()) throw new NotARunError("\u7F3A\u5C11 id");
  if (!isMissing(input.scope) && !isRecord(input.scope)) throw new NotARunError("scope \u4E0D\u662F\u5BF9\u8C61");
  const run3 = input;
  const scope = isRecord(input.scope) ? input.scope : {};
  const checklist = isRecord(input.checklist) ? input.checklist : void 0;
  const results = checklist && isRecord(checklist.results) ? checklist.results : void 0;
  const kept = [];
  const dropped = [];
  for (const [id, result] of Object.entries(results ?? {})) {
    const item = checkResultOf(result);
    if (item) kept.push([id, item]);
    else dropped.push(`${id}\uFF08\u72B6\u6001\u662F ${JSON.stringify(result?.status)}\uFF09`);
  }
  const normalized = {
    ...run3,
    title: typeof run3.title === "string" ? run3.title : "(\u6CA1\u6709\u6807\u9898)",
    // 报告落点：形状不对就当"没记下来"（老 run 里根本没有这个字段）——不抛，丢一份报告的路径不该让
    // 整次测试读不出来；没有它时行为退回从前（回执里只说"出过报告"，让人用面板的「复制报告」）。
    reportPath: typeof run3.reportPath === "string" && run3.reportPath.trim() ? run3.reportPath.trim() : void 0,
    // 报告抬头那份「生成时间」的来源：形状不对就当没有（渲染侧会退回"现在"这一种口径）。
    reportWrittenAt: typeof run3.reportWrittenAt === "number" && Number.isFinite(run3.reportWrittenAt) ? run3.reportWrittenAt : void 0,
    scope: { ...scope, paths: arrayOf(scope.paths, "scope.paths"), targets: arrayOf(scope.targets, "scope.targets") },
    tasks: arrayOf(input.tasks, "tasks").map(taskOf),
    findings: arrayOf(input.findings, "findings").map(findingOf),
    evidence: arrayOf(input.evidence, "evidence").map((item) => ({ ...item, command: redactSecrets2(item.command), output: redactSecrets2(item.output), ...item.cwd === void 0 ? {} : { cwd: redactSecrets2(item.cwd) } })),
    // 方案：老 run 里是字符串（一句话）——照常读回来，标成「还只是描述」（code 为空）。
    plan: {
      unit: arrayOf(isRecord(input.plan) ? input.plan.unit : void 0, "plan.unit").map((item, index) => normalizePlanItem(item, `unit_${index}`)),
      e2e: arrayOf(isRecord(input.plan) ? input.plan.e2e : void 0, "plan.e2e").map((item, index) => normalizePlanItem(item, `e2e_${index}`))
    },
    events: withDroppedVerdicts(arrayOf(input.events, "events"), dropped),
    ...checklist ? {
      checklist: {
        ...checklist,
        ...Array.isArray(checklist.dismissed) ? { dismissed: checklist.dismissed.filter((id) => typeof id === "string") } : {},
        // **结果表整份重建**（不是"有保留项时才换"）：只在 `kept.length` 时覆盖会漏掉一种情形——
        // 磁盘上**全部**结论都是不认识的值时，上面那句 `...checklist` 会把原始表整个漏下去，
        // 认不出来的状态于是原样回到面板（`checkStatusLabel` 对它给不出标签）。判据仍是同一份：
        // 认不出来的丢掉 + 时间线留痕，不管它是唯一一条还是一堆里的一条。
        ...results === void 0 ? {} : { results: Object.fromEntries(kept) }
      }
    } : {}
  };
  return syncPhase(normalized);
}

// src/pro-tester/persistence/run-journal.ts
import { appendFile, readFile as readFile2, rename as rename2, writeFile as writeFile2 } from "node:fs/promises";

// ../../../../../../private/tmp/asar/dsh/node_modules/@deepseek-ai/dsh-atomic-write/lib/index.js
import { createHash as createHash2, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname as dirname7 } from "node:path";
var WINDOWS_TRANSIENT_RENAME_ERRORS = /* @__PURE__ */ new Set([
  "EACCES",
  "EBUSY",
  "EPERM"
]);
var WINDOWS_RENAME_RETRY_INITIAL_MS = 20;
var WINDOWS_RENAME_RETRY_MAX_MS = 200;
var WINDOWS_RENAME_RETRY_LIMIT = 8;
function isTransientWindowsRenameError(error) {
  if (process.platform !== "win32") return false;
  return WINDOWS_TRANSIENT_RENAME_ERRORS.has(error?.code ?? "");
}
async function renameAtomicTemp(temp, filename) {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS;
  for (let retries = 0; ; retries += 1) {
    try {
      await rename(temp, filename);
      return;
    } catch (error) {
      if (!isTransientWindowsRenameError(error)) throw error;
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT) throw error;
    }
    await new Promise((resolve8) => setTimeout(resolve8, delay));
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS);
  }
}
async function writeFileAtomic(filename, content, options) {
  await mkdir(dirname7(filename), {
    recursive: true,
    ...options.dirMode === void 0 ? {} : { mode: options.dirMode }
  });
  const temp = `${filename}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, content, {
      mode: options.mode,
      flag: "wx"
    });
    await renameAtomicTemp(temp, filename);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

// src/pro-tester/persistence/run-delta.ts
var slimTask = (task) => ({ ...task, prompt: "" });
var slimEvidence = (item) => ({ ...item, output: "" });
var slimRun = (run3) => ({ ...run3, tasks: run3.tasks.map(slimTask), evidence: run3.evidence.map(slimEvidence) });
var SCALAR_KEYS = ["id", "title", "scope", "phase", "createdAt", "updatedAt", "reportAt", "reportPath", "reportWrittenAt"];
var scalarsOf = (run3) => {
  const out = {};
  for (const key of SCALAR_KEYS) {
    const value = run3[key];
    if (value !== void 0) out[key] = value;
  }
  return out;
};
var emptyCaches = () => ({ scalars: "{}", plan: "null", checklist: "null", tasks: /* @__PURE__ */ new Map(), findings: /* @__PURE__ */ new Map(), evidence: /* @__PURE__ */ new Map(), events: [] });
function cacheRun(run3) {
  return {
    scalars: JSON.stringify(scalarsOf(run3)),
    plan: JSON.stringify(run3.plan ?? null),
    checklist: JSON.stringify(run3.checklist ?? null),
    tasks: new Map(run3.tasks.map((item) => [item.id, JSON.stringify(slimTask(item))])),
    findings: new Map(run3.findings.map((item) => [item.id, JSON.stringify(item)])),
    evidence: new Map(run3.evidence.map((item) => [item.id, JSON.stringify(slimEvidence(item))])),
    events: run3.events.map((event) => JSON.stringify(event))
  };
}
function keyedDiff(cache, current, slim) {
  const next = /* @__PURE__ */ new Map();
  const put = [];
  for (const item of current) {
    const sl = slim(item);
    const text2 = JSON.stringify(sl);
    next.set(item.id, text2);
    if (cache.get(item.id) !== text2) put.push(sl);
  }
  const del = [...cache.keys()].filter((id) => !next.has(id));
  return { put, del, next, changed: put.length > 0 || del.length > 0 };
}
function eventsDiff(cache, next, raw) {
  if (!cache.length && !next.length) return null;
  if (next.length >= cache.length && cache.every((text2, index) => next[index] === text2)) {
    const appended = raw.slice(cache.length);
    return appended.length ? { append: appended } : null;
  }
  for (let drop = 1; drop <= cache.length; drop += 1) {
    const kept = cache.length - drop;
    if (kept > next.length) continue;
    if (cache.slice(drop).every((text2, index) => next[index] === text2)) {
      return { drop, append: raw.slice(kept) };
    }
  }
  return { replace: raw };
}
function diffRun(caches, run3, rev) {
  const tasks = keyedDiff(caches.tasks, run3.tasks, slimTask);
  const findings = keyedDiff(caches.findings, run3.findings, (item) => item);
  const evidence = keyedDiff(caches.evidence, run3.evidence, slimEvidence);
  const events = eventsDiff(caches.events, run3.events.map((event) => JSON.stringify(event)), run3.events);
  const plan = JSON.stringify(run3.plan ?? null);
  const checklist = JSON.stringify(run3.checklist ?? null);
  const scalars = scalarsOf(run3);
  const scalarText = JSON.stringify(scalars);
  const set = {};
  if (scalarText !== caches.scalars) {
    const before = JSON.parse(caches.scalars);
    for (const [key, value] of Object.entries(scalars)) {
      if (JSON.stringify(before[key]) !== JSON.stringify(value)) set[key] = value;
    }
  }
  const delta = {
    runId: run3.id,
    rev,
    ...Object.keys(set).length ? { set } : {},
    ...plan !== caches.plan ? { plan: run3.plan } : {},
    ...checklist !== caches.checklist ? { checklist: run3.checklist ?? null } : {},
    ...tasks.changed ? { tasks: { put: tasks.put, del: tasks.del } } : {},
    ...findings.changed ? { findings: { put: findings.put, del: findings.del } } : {},
    ...evidence.changed ? { evidence: { put: evidence.put, del: evidence.del } } : {},
    ...events ? { events } : {}
  };
  const changed = Object.keys(delta).length > 2;
  const next = {
    scalars: scalarText,
    plan,
    checklist,
    tasks: tasks.next,
    findings: findings.next,
    evidence: evidence.next,
    events: run3.events.map((event) => JSON.stringify(event))
  };
  return { delta: changed ? delta : null, next };
}
function applyKeyed(list, patch) {
  if (!patch) return;
  if (patch.del?.length) {
    const gone = new Set(patch.del);
    const kept = list.filter((item) => !gone.has(item.id));
    list.length = 0;
    list.push(...kept);
  }
  const index = new Map(list.map((item, at) => [item.id, at]));
  for (const item of patch.put ?? []) {
    const at = index.get(item.id);
    if (at === void 0) {
      index.set(item.id, list.length);
      list.push(item);
    } else {
      list[at] = item;
    }
  }
}
function applyDelta(base, delta) {
  if (delta.set) Object.assign(base, delta.set);
  if (delta.plan !== void 0) base.plan = delta.plan;
  if (delta.checklist !== void 0) base.checklist = delta.checklist === null ? void 0 : delta.checklist;
  applyKeyed(base.tasks, delta.tasks);
  applyKeyed(base.findings, delta.findings);
  applyKeyed(base.evidence, delta.evidence);
  if (delta.events) {
    if (delta.events.replace) base.events = delta.events.replace;
    else {
      const drop = delta.events.drop ?? 0;
      base.events = (drop ? base.events.slice(drop) : base.events).concat(delta.events.append ?? []);
    }
  }
  return base;
}

// src/pro-tester/persistence/run-journal.ts
var MAX_DELTA_CHARS = 64 * 1024;
var deltaPathOf = (snapshotPath) => `${snapshotPath}.delta.jsonl`;
var isRecord2 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var RunJournal = class {
  constructor(snapshotPath, sidecars) {
    this.snapshotPath = snapshotPath;
    this.sidecars = sidecars;
  }
  rev = 0;
  caches = null;
  hasSnapshot = false;
  snapshotBytes = 0;
  deltaBytes = 0;
  /** 下一次落盘强制压快照（老格式迁移用：把嵌在主体里的输出/提示词拆进旁路）。 */
  forceCompact = false;
  /** 读快照 + 重放增量。文件不存在（ENOENT）或写着 `null`（被 clear 过）→ undefined，安静。 */
  async load() {
    const text2 = await readFile2(this.snapshotPath, "utf8");
    if (!text2.trim() || text2.trim() === "null") return void 0;
    const parsed = JSON.parse(text2);
    let merged = parsed;
    let rev = 0;
    let badLines = 0;
    let deltaBytes = 0;
    let readError;
    let legacy = true;
    if (isRecord2(parsed)) {
      if (typeof parsed.__rev === "number" && Number.isFinite(parsed.__rev)) {
        rev = parsed.__rev;
        legacy = false;
      }
      const runId = typeof parsed.__runId === "string" ? parsed.__runId : typeof parsed.id === "string" ? parsed.id : "";
      const base = {
        ...parsed,
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        findings: Array.isArray(parsed.findings) ? parsed.findings : [],
        evidence: Array.isArray(parsed.evidence) ? parsed.evidence : [],
        events: Array.isArray(parsed.events) ? parsed.events : []
      };
      try {
        const deltaText = await readFile2(deltaPathOf(this.snapshotPath), "utf8");
        deltaBytes = Buffer.byteLength(deltaText);
        for (const line of deltaText.split("\n")) {
          if (!line.trim()) continue;
          try {
            const delta = JSON.parse(line);
            if (!isRecord2(delta) || typeof delta.rev !== "number" || typeof delta.runId !== "string") {
              badLines += 1;
              continue;
            }
            if (delta.runId !== runId || delta.rev <= rev) continue;
            applyDelta(base, delta);
            rev = delta.rev;
          } catch {
            badLines += 1;
          }
        }
      } catch (error) {
        if (error?.code !== "ENOENT") readError = error instanceof Error ? error.message : String(error);
      }
      merged = base;
      delete merged.__rev;
      delete merged.__runId;
    }
    return { raw: merged, rev, badLines, snapshotBytes: Buffer.byteLength(text2), deltaBytes, legacy, ...readError ? { readError } : {} };
  }
  /** 读盘之后把日志对齐到当前状态：下一次 diff 才知道哪些没变。 */
  seed(run3, load) {
    this.caches = cacheRun(run3);
    this.rev = load.rev;
    this.hasSnapshot = true;
    this.snapshotBytes = load.snapshotBytes;
    this.deltaBytes = load.deltaBytes;
    this.forceCompact = load.legacy;
  }
  /** 日志不可信了（坏文件被改名留档 / 换了 run）：下一次 persist 从零写一份新快照。 */
  reset() {
    this.caches = null;
    this.rev = 0;
    this.hasSnapshot = false;
    this.snapshotBytes = 0;
    this.deltaBytes = 0;
    this.forceCompact = false;
  }
  /**
   * 坏快照改名留档：下一次写盘就不会把它直接覆盖掉（面板之外的人还能把它捞回来）。
   * 顺带复位增量日志并清掉旧增量——主体都不可信了，旧增量更不该被重放到下一份同名 run 上。
   */
  async quarantine(reason, error, report) {
    const detail = error instanceof Error ? `${error.name}: ${error.message.split("\n")[0]}` : String(error);
    const saved = `${this.snapshotPath}.broken-${Date.now()}`;
    let kept = "";
    try {
      await rename2(this.snapshotPath, saved);
      kept = saved;
    } catch (renameError) {
      kept = `\uFF08\u6539\u540D\u7559\u6863\u5931\u8D25\uFF1A${renameError instanceof Error ? renameError.message.split("\n")[0] : String(renameError)}\uFF09`;
    }
    this.reset();
    try {
      await this.clearDeltas();
    } catch (clearError) {
      report("\u574F\u6587\u4EF6\u7559\u6863\u540E\u589E\u91CF\u6587\u4EF6\u6E05\u4E0D\u6389\uFF08\u4E0B\u6B21\u5199\u5FEB\u7167\u4F1A\u76D6\u4F4F\u5B83\uFF09", {
        path: this.snapshotPath,
        error: clearError instanceof Error ? clearError.message : String(clearError)
      });
    }
    report("run \u6587\u4EF6\u8BFB\u4E0D\u51FA\u6765\uFF0C\u5DF2\u5F53\u4F5C\u7A7A\u5904\u7406\uFF08\u5185\u5BB9\u4E0D\u662F\u4E00\u4EFD\u53EF\u7528\u7684 run \u6216\u88AB\u6539\u540D\u4E3A .broken-* \u7559\u6863\uFF09", {
      path: this.snapshotPath,
      reason,
      error: detail,
      savedAs: kept
    });
  }
  /** 清掉增量文件（reset 之后旧增量不该再被重放）。 */
  async clearDeltas() {
    await writeFile2(deltaPathOf(this.snapshotPath), "");
  }
  /** 清空 run（`store.clear()`）：写 `null` 快照 + 清增量 + 复位。返回 true：这是一次真实落盘。 */
  async clear() {
    await writeFileAtomic(this.snapshotPath, "null\n", { mode: 384, dirMode: 448 });
    await this.clearDeltas();
    this.reset();
    return true;
  }
  /**
   * 落一笔改动：先追加新旁路（证据/提示词），再算增量。
   * 返回"这次真的写盘了吗"——没变返回 false（一个字都不写）。
   */
  async persist(run3) {
    await this.sidecars?.(run3);
    const rev = this.rev + 1;
    const { delta, next } = diffRun(this.caches ?? emptyCaches(), run3, rev);
    if (!delta) return false;
    const line = `${JSON.stringify(delta)}
`;
    const compact = this.forceCompact || !this.hasSnapshot || this.deltaBytes + Buffer.byteLength(line) > Math.max(MAX_DELTA_CHARS, this.snapshotBytes / 2);
    if (compact) {
      const text2 = JSON.stringify({ ...slimRun(run3), __rev: rev, __runId: run3.id });
      await writeFileAtomic(this.snapshotPath, text2, { mode: 384, dirMode: 448 });
      await this.clearDeltas();
      this.snapshotBytes = Buffer.byteLength(text2);
      this.deltaBytes = 0;
      this.hasSnapshot = true;
      this.forceCompact = false;
    } else {
      await appendFile(deltaPathOf(this.snapshotPath), line, { mode: 384 });
      this.deltaBytes += Buffer.byteLength(line);
    }
    this.rev = rev;
    this.caches = next;
    return true;
  }
};

// src/pro-tester/persistence/evidence-file.ts
import { appendFile as appendFile2, readFile as readFile3, unlink } from "node:fs/promises";
var evidencePathOf = (runPath2) => `${runPath2}.evidence.jsonl`;
async function appendEvidence(path, items) {
  if (!items.length) return;
  await appendFile2(path, `${items.map((item) => JSON.stringify(item)).join("\n")}
`, { mode: 384 });
}
async function readEvidence(path) {
  const entries = /* @__PURE__ */ new Map();
  let text2;
  try {
    text2 = await readFile3(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { entries, badLines: 0 };
    throw error;
  }
  let badLines = 0;
  for (const line of text2.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.id === "string") {
        const existing = entries.get(parsed.id);
        entries.set(parsed.id, existing && !existing.output && parsed.output ? { ...parsed, output: existing.output } : parsed);
      } else badLines += 1;
    } catch {
      badLines += 1;
    }
  }
  return { entries, badLines };
}
async function clearEvidence(path) {
  try {
    await unlink(path);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
async function hydrateEvidence(run3, path) {
  let sidecar;
  try {
    sidecar = await readEvidence(path);
  } catch (error) {
    return { appended: /* @__PURE__ */ new Set(), badLines: 0, readError: error instanceof Error ? error.message : String(error) };
  }
  const appended = /* @__PURE__ */ new Set();
  for (const item of run3.evidence) {
    const found = sidecar.entries.get(item.id);
    if (!found) continue;
    if (typeof found.output === "string" && (found.output || !item.output)) item.output = found.output;
    if (found.truncated) item.truncated = true;
    appended.add(item.id);
  }
  return { appended, badLines: sidecar.badLines };
}

// src/pro-tester/persistence/prompt-file.ts
import { appendFile as appendFile3, readFile as readFile4, unlink as unlink2 } from "node:fs/promises";
var promptPathOf = (runPath2) => `${runPath2}.prompts.jsonl`;
async function appendPrompts(path, tasks) {
  const fresh = tasks.filter((task) => typeof task.prompt === "string" && task.prompt.length > 0);
  if (!fresh.length) return;
  await appendFile3(path, `${fresh.map((task) => JSON.stringify({ id: task.id, prompt: task.prompt })).join("\n")}
`, { mode: 384 });
}
async function hydratePrompts(run3, path) {
  let text2;
  try {
    text2 = await readFile4(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { appended: /* @__PURE__ */ new Set(), badLines: 0 };
    return { appended: /* @__PURE__ */ new Set(), badLines: 0, readError: error instanceof Error ? error.message : String(error) };
  }
  const found = /* @__PURE__ */ new Map();
  let badLines = 0;
  for (const line of text2.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.id === "string" && typeof parsed.prompt === "string") found.set(parsed.id, parsed.prompt);
      else badLines += 1;
    } catch {
      badLines += 1;
    }
  }
  const appended = /* @__PURE__ */ new Set();
  for (const task of run3.tasks) {
    const known = found.get(task.id);
    if (known === void 0) continue;
    if (!task.prompt && known) task.prompt = known;
    appended.add(task.id);
  }
  return { appended, badLines };
}
async function clearPrompts(path) {
  try {
    await unlink2(path);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

// src/pro-tester/persistence/run-sidecars.ts
var RunSidecars = class {
  constructor(runPath2, report) {
    this.report = report;
    this.evidencePath = evidencePathOf(runPath2);
    this.promptPath = promptPathOf(runPath2);
  }
  evidencePath;
  promptPath;
  /** 已经在旁路文件里的 id（append 只写新的）。 */
  appendedEvidence = /* @__PURE__ */ new Set();
  appendedPrompts = /* @__PURE__ */ new Set();
  /** 把这次新增的证据输出与提示词追加进旁路文件（只追加真正的增量）。 */
  async append(run3) {
    const freshEvidence = run3.evidence.filter((item) => !this.appendedEvidence.has(item.id));
    if (freshEvidence.length) {
      await appendEvidence(this.evidencePath, freshEvidence);
      for (const item of freshEvidence) this.appendedEvidence.add(item.id);
    }
    const freshPrompts = run3.tasks.filter((task) => task.prompt && !this.appendedPrompts.has(task.id));
    if (freshPrompts.length) {
      await appendPrompts(this.promptPath, freshPrompts);
      for (const task of freshPrompts) this.appendedPrompts.add(task.id);
    }
  }
  /** 读盘后把旁路填回 run（证据输出 + 提示词），并记住"哪些已经在盘上"。 */
  async hydrate(run3) {
    const evidence = await hydrateEvidence(run3, this.evidencePath);
    if (evidence.readError) this.report("\u8BC1\u636E\u65C1\u8DEF\u6587\u4EF6\u8BFB\u4E0D\u51FA\u6765\uFF1A\u8F93\u51FA\u6309\u7A7A\u5904\u7406\uFF08run \u4E3B\u4F53\u4ECD\u7136\u5B8C\u6574\uFF09", { path: this.evidencePath, error: evidence.readError });
    else if (evidence.badLines) this.report("\u8BC1\u636E\u65C1\u8DEF\u6587\u4EF6\u91CC\u6709\u574F\u884C\uFF0C\u5DF2\u8DF3\u8FC7", { path: this.evidencePath, badLines: evidence.badLines });
    this.appendedEvidence = evidence.appended;
    const prompts = await hydratePrompts(run3, this.promptPath);
    if (prompts.readError) this.report("\u63D0\u793A\u8BCD\u65C1\u8DEF\u6587\u4EF6\u8BFB\u4E0D\u51FA\u6765\uFF1A\u91CD\u6D3E\u4EFB\u52A1\u65F6\u62FF\u4E0D\u5230\u63D0\u793A\u8BCD", { path: this.promptPath, error: prompts.readError });
    else if (prompts.badLines) this.report("\u63D0\u793A\u8BCD\u65C1\u8DEF\u6587\u4EF6\u91CC\u6709\u574F\u884C\uFF0C\u5DF2\u8DF3\u8FC7", { path: this.promptPath, badLines: prompts.badLines });
    this.appendedPrompts = prompts.appended;
  }
  /** 清空 run：删掉两个旁路文件；删不掉只留痕（主文件写 null 之后不会再读它们）。 */
  async clear() {
    this.appendedEvidence = /* @__PURE__ */ new Set();
    this.appendedPrompts = /* @__PURE__ */ new Set();
    try {
      await clearEvidence(this.evidencePath);
    } catch (error) {
      this.report("\u6E05\u7A7A run \u65F6\u8BC1\u636E\u65C1\u8DEF\u6587\u4EF6\u5220\u4E0D\u6389\uFF08\u4E0D\u5F71\u54CD\u6E05\u7A7A\u672C\u8EAB\uFF09", { path: this.evidencePath, error: error instanceof Error ? error.message : String(error) });
    }
    try {
      await clearPrompts(this.promptPath);
    } catch (error) {
      this.report("\u6E05\u7A7A run \u65F6\u63D0\u793A\u8BCD\u65C1\u8DEF\u6587\u4EF6\u5220\u4E0D\u6389\uFF08\u4E0D\u5F71\u54CD\u6E05\u7A7A\u672C\u8EAB\uFF09", { path: this.promptPath, error: error instanceof Error ? error.message : String(error) });
    }
  }
  /** 换了一份 run：旁路 id 追踪从零开始（新 run 的条目会在下一次 persist 时追加）。 */
  resetTracking() {
    this.appendedEvidence = /* @__PURE__ */ new Set();
    this.appendedPrompts = /* @__PURE__ */ new Set();
  }
};

// src/pro-tester/persistence/write-queue.ts
var WriteQueue = class {
  constructor(flush) {
    this.flush = flush;
  }
  /** 落盘链：每笔挂在这上面，失败被吞在链条上（但如实抛给这一笔的等待者）。 */
  chain = Promise.resolve();
  pending = null;
  /** 真实产生了一次落盘的次数（诊断与测试：一次 tick 的多次改动应明显少于 mutate 次数）。 */
  writes = 0;
  /** 排队一笔落盘。同一个目标对象的在排队写直接共享；目标不同则按调用顺序串起来。 */
  enqueue(target) {
    const pending = this.pending;
    if (pending && pending.target === target) return pending.promise;
    if (pending) return this.flushPending().then(() => this.enqueue(target));
    let settle;
    const promise = new Promise((resolve8, reject) => {
      settle = (error) => error === void 0 ? resolve8() : reject(error);
    });
    this.pending = { target, promise, settle };
    setImmediate(() => {
      void this.flushPending();
    });
    return promise;
  }
  /** 把所有在排队/在飞的写落定（读盘前等它：否则读回来的是"写之前"的内容）。 */
  async drain() {
    while (this.pending) await this.flushPending();
    await this.chain;
  }
  /** 把当前排队的那一笔落盘；没有排队就只等既有的写链。 */
  async flushPending() {
    const entry = this.pending;
    if (!entry) {
      await this.chain;
      return;
    }
    this.pending = null;
    const attempt = this.chain.then(() => this.flush(entry.target));
    this.chain = attempt.then(
      () => void 0,
      () => void 0
    );
    try {
      const wrote = await attempt;
      if (wrote) this.writes += 1;
      entry.settle();
    } catch (error) {
      entry.settle(error);
    }
  }
};

// src/pro-tester/persistence/run-store.ts
function isMissingFile(error) {
  return error?.code === "ENOENT";
}
var RunStore = class {
  /** path：这个 store 落在哪个文件上（按会话隔离；宿主与测试都要知道这是哪一份）。 */
  constructor(path = runPath(), deps = {}) {
    this.path = path;
    this.deps = deps;
    this.sidecars = new RunSidecars(path, (message2, data) => this.report(message2, data));
    this.journal = new RunJournal(path, (run3) => this.sidecars.append(run3));
    this.queue = new WriteQueue((target) => target === null ? this.journal.clear() : this.journal.persist(target));
  }
  run = null;
  loaded = false;
  /** 内存那份 run 的版本号：每次 `set` / 落盘 +1。用来判断"我读盘期间有没有人动过内存"。 */
  version = 0;
  /** 落盘队列：合并同一 tick 的多次改动（见 `write-queue.ts`）。 */
  queue;
  /** 增量日志 + 按需快照（见 `run-journal.ts`）。 */
  journal;
  /** 证据输出与提示词的旁路文件（只追加、不改写；主体里这两个字段置空）。 */
  sidecars;
  /** 实际产生落盘的次数（诊断与测试用）：一次 tick 的多次 mutate 应当明显少于 mutate 次数。 */
  get writes() {
    return this.queue.writes;
  }
  /**
   * 内存那份 run 的版本号（只读出口）：每次 `set` / `mutate` / 落盘 +1。
   *
   * 给"被轮询的读侧"当**变更判据**（`domain/panel-payload.ts` 的 `panelRevision`）：客户端把手里的
   * 版本带回来，一样就说明内容没变——整份 run 不必再拷一遍、也不必再过一次 RPC。
   */
  get revision() {
    return this.version;
  }
  report(message2, data) {
    try {
      this.deps.log?.(message2, data);
    } catch {
    }
  }
  /**
   * 读一次盘（进程内缓存；`reload` 强制重读）。
   *
   * 三种结局：读到一份**通过形状校验**的 run（快照 + 增量重放 + 旁路回填）；文件不存在（安静 null）；
   * 文件在但读不出来（留一行日志 + 把坏文件改名留档 + 返回内存里那份或 null）。
   */
  async load(reload = false) {
    if (this.loaded && !reload) return this.run;
    this.loaded = true;
    await this.queue.drain();
    const version = this.version;
    let journal;
    try {
      journal = await this.journal.load();
    } catch (error) {
      if (isMissingFile(error)) return this.run;
      await this.quarantine("\u8BFB\u6587\u4EF6\u5931\u8D25", error);
      return this.run;
    }
    if (!journal) return this.run;
    if (journal.readError) this.report("\u589E\u91CF\u6587\u4EF6\u8BFB\u4E0D\u51FA\u6765\uFF1A\u53EA\u56DE\u5230\u6700\u8FD1\u4E00\u6B21\u5FEB\u7167", { path: this.journal.snapshotPath, error: journal.readError });
    else if (journal.badLines) this.report("\u589E\u91CF\u6587\u4EF6\u91CC\u6709\u574F\u884C\uFF0C\u5DF2\u8DF3\u8FC7", { path: this.journal.snapshotPath, badLines: journal.badLines });
    try {
      const parsed = normalizeRun(journal.raw);
      if (this.version === version) {
        await this.sidecars.hydrate(parsed);
        this.journal.seed(parsed, journal);
        this.run = parsed;
      }
    } catch (error) {
      await this.quarantine("\u6587\u4EF6\u5185\u5BB9\u4E0D\u662F\u4E00\u4EFD\u53EF\u7528\u7684 run", error);
    }
    return this.run;
  }
  /**
   * **只在宿主启动时用**：清掉上一进程遗留的东西（`clean` 拿到一份**从盘上读到的** run，返回改了几条）。
   *
   * 两个保护：读盘期间有人动过内存（新建了 run / 落盘过）就什么都不做——那份 run 不是遗留；
   * 清完先装进内存再落盘，所以清掉的正是面板接下来会看到的那份。
   *
   * 为什么需要它：宿主重启/重载时，上一进程里"在跑"的探针不可能还在跑，但 run 文件里还写着"跑着"——
   * 不清理，面板就会一直显示"跑着"而探针早就没了。
   */
  async cleanLeftovers(clean) {
    const version = this.version;
    await this.queue.drain();
    let journal;
    try {
      journal = await this.journal.load();
    } catch (error) {
      if (!isMissingFile(error)) await this.quarantine("\u8BFB\u6587\u4EF6\u5931\u8D25", error);
      return 0;
    }
    if (!journal) return 0;
    let parsed;
    try {
      parsed = normalizeRun(journal.raw);
    } catch (error) {
      await this.quarantine("\u6587\u4EF6\u5185\u5BB9\u4E0D\u662F\u4E00\u4EFD\u53EF\u7528\u7684 run", error);
      return 0;
    }
    if (this.version !== version) return 0;
    await this.sidecars.hydrate(parsed);
    this.journal.seed(parsed, journal);
    const cleaned = clean(parsed);
    if (!cleaned) return 0;
    this.run = parsed;
    this.loaded = true;
    this.version += 1;
    await this.persist();
    return cleaned;
  }
  /** 坏文件改名留档 + 增量复位（细节在 `run-journal.ts`；这里只把日志口接过去）。 */
  async quarantine(reason, error) {
    await this.journal.quarantine(reason, error, (message2, data) => this.report(message2, data));
  }
  current() {
    return this.run;
  }
  set(run3) {
    this.run = run3;
    this.loaded = true;
    this.version += 1;
    this.journal.reset();
    this.sidecars.resetTracking();
  }
  /** 改一次 + 落一次盘。所有变更都要走这里。 */
  async mutate(change) {
    const run3 = this.run ?? await this.load();
    if (!run3) throw new Error('\u8FD8\u6CA1\u6709 run\uFF1A\u5148\u7528 tester_run \u5F00\u4E00\u4E2A\uFF08\u6216\u7528\u9762\u677F\u4E0A\u7684"\u65B0\u5EFA"\uFF09\u3002');
    const result = change(run3);
    run3.updatedAt = Date.now();
    await this.persist(run3);
    return result;
  }
  /**
   * 写一次盘。**失败要抛给调用方**（真事故 #1：`catch(() => {})` 把写盘错误吞成"成功"，
   * 于是 `tester_finding` 回"已记成已验证"、盘上什么都没有，重启后整次测试消失）。
   *
   * 队列自己守两条：
   *
   * * **链条不被毒化**：一次写失败不该让后面每一次写都失败；
   * * **这次失败如实上报**：`await` 的是没吞错误的那一份，`mutate` / `clear` / `startRun` 因此真的会抛。
   *
   * 调用方怎么办由它决定：工具与面板端点如实报错（"没落盘"），探针回收那条路（`worker.ts` 的 `edit`）
   * 仍然只记日志——已经跑完的探针结果不该因为一次落盘失败就整体丢掉。
   */
  async persist(target = this.run) {
    if (!target) return;
    this.version += 1;
    try {
      await this.queue.enqueue(target);
    } catch (error) {
      throw new Error(`\u8FD9\u6B21\u6539\u52A8\u6CA1\u6709\u843D\u76D8\uFF1A\u5199 ${this.path} \u5931\u8D25\uFF08${error instanceof Error ? error.message : String(error)}\uFF09\u3002\u5185\u5B58\u91CC\u6539\u8FC7\u4E86\uFF0C\u4F46\u91CD\u542F\u5C31\u6CA1\u4E86\u2014\u2014\u5148\u4FEE\u597D\u8FD9\u4E2A\u8DEF\u5F84\u518D\u91CD\u8BD5\u3002`);
    }
  }
  async clear() {
    this.run = null;
    this.loaded = true;
    this.version += 1;
    await this.sidecars.clear();
    try {
      await this.queue.enqueue(null);
    } catch (error) {
      throw new Error(`\u8FD9\u6B21\u6539\u52A8\u6CA1\u6709\u843D\u76D8\uFF1A\u5199 ${this.path} \u5931\u8D25\uFF08${error instanceof Error ? error.message : String(error)}\uFF09\u3002\u5185\u5B58\u91CC\u6E05\u7A7A\u4E86\uFF0C\u4F46\u91CD\u542F\u8FD8\u4F1A\u8BFB\u56DE\u65E7\u7684\u90A3\u4EFD\u3002`);
    }
  }
};

// src/pro-tester/persistence/stores.ts
import { copyFileSync, renameSync } from "node:fs";
var RunStores = class {
  constructor(deps = {}) {
    this.deps = deps;
  }
  stores = /* @__PURE__ */ new Map();
  /** 这个会话的那一份。同一个会话永远拿到同一个 store（面板与工具看到的是同一份内存状态）。 */
  for(sessionId) {
    const key = sessionKey(sessionId);
    const known = this.stores.get(key);
    if (known) return known;
    const store = new RunStore(runPath(sessionId), { ...this.deps.log ? { log: this.deps.log } : {} });
    this.stores.set(key, store);
    if (key !== NO_SESSION && !this.migrated && hasLegacyRun()) this.adoptLegacy(store);
    return store;
  }
  /** 启动时的残局清理要覆盖**每个会话**的文件，不只是当前记住的那几个。 */
  paths() {
    return [.../* @__PURE__ */ new Set([...[...this.stores.values()].map((store) => store.path), ...runFiles(), legacyRunPath()])];
  }
  /**
   * 旧版全局文件 → 这个会话。
   *
   * **复制 + 把原件留档**（`run.json.migrated`），不是 rename 搬走：这条路的判断依据只是
   * "第一个带会话 id 来问的会话"，万一它不是原件的主人（或测试忘了用临时 home），
   * rename 就是不可逆的数据丢失（真事故：一个忘了引临时 home 的测试把用户的 run 迁走并覆盖了）。
   */
  adoptLegacy(store) {
    this.migrated = true;
    try {
      ensureRunsDir();
      copyFileSync(legacyRunPath(), store.path);
      renameSync(legacyRunPath(), `${legacyRunPath()}.migrated`);
      this.deps.log?.("\u65E7\u7248\u5168\u5C40 run \u5DF2\u8FC1\u5230\u5F53\u524D\u4F1A\u8BDD", { to: store.path });
      if (this.deps.noteMigration === false) return;
      void store.mutate((run3) => pushEvent(run3, "note", "\u8FD9\u4EFD\u6D4B\u8BD5\u662F\u4ECE\u65E7\u7248\u7684\u5168\u5C40\u6587\u4EF6\u8FC1\u8FC7\u6765\u7684\uFF1A\u72B6\u6001\u73B0\u5728\u6309\u4F1A\u8BDD\u9694\u79BB\uFF08\u6BCF\u4E2A\u4F1A\u8BDD\u4E00\u4EFD\uFF09\uFF0C\u5B83\u5F52\u5230\u5F53\u524D\u4F1A\u8BDD\u3002")).catch(() => void 0);
    } catch (error) {
      this.migrated = false;
      this.deps.log?.("\u65E7\u7248\u5168\u5C40 run \u8FC1\u79FB\u5931\u8D25\uFF08\u5FFD\u7565\uFF1A\u65B0\u4F1A\u8BDD\u7167\u5E38\u4ECE\u7A7A\u5F00\u59CB\uFF09", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  migrated = false;
  /** 测试用：把某个会话的 store 直接种进去（跳过文件与迁移）。 */
  set(sessionId, store) {
    this.stores.set(sessionKey(sessionId), store);
  }
};

// src/pro-tester/tools/coverage.ts
import { defineTool } from "@deepseek-ai/dsh-tools";

// src/pro-tester/tools/shared.ts
var text = {
  schema: { type: "string" },
  render: (_args, body) => [{ type: "text", text: body }]
};
function sessionOf(exec) {
  const id = exec?.agent?.session?.id;
  return id === void 0 ? void 0 : String(id);
}
async function requireRun(store) {
  await store.load();
  const run3 = store.current();
  if (!run3) throw new Error("\u8FD8\u6CA1\u6709 run\uFF1A\u5148\u7528 tester_run \u5F00\u4E00\u4E2A\uFF08\u6216\u8BA9\u7528\u6237\u5728\u53F3\u4FA7\u9762\u677F\u91CC\u65B0\u5EFA\uFF09\u3002");
  return run3;
}
function cwdOf(exec, explicit) {
  const asked = explicit?.trim();
  if (asked) return { cwd: asked, source: "args" };
  const header = exec?.agent?.session?.header?.cwd;
  if (typeof header === "string" && header.trim()) return { cwd: header, source: "session" };
  return { cwd: process.cwd(), source: "process" };
}

// src/pro-tester/tools/coverage.ts
var scenarioSeq = 0;
var nextScenarioId = () => `sc_${Date.now().toString(36)}_${(scenarioSeq += 1).toString(36)}`;
var caseSeq = 0;
var nextCaseId = () => `case_${Date.now().toString(36)}_${(caseSeq += 1).toString(36)}`;
var SCENARIO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", description: "\u5DF2\u6709\u7684\u573A\u666F id\uFF08\u6539\u72B6\u6001 / \u8865\u8986\u76D6\u65F6\u5E26\u4E0A\u5B83\uFF1B\u65B0\u573A\u666F\u4E0D\u7528\u7ED9\uFF09\u3002" },
    name: { type: "string", description: "\u4E00\u53E5\u8BDD\u8BF4\u6E05\u8FD9\u6761\u4E1A\u52A1\u94FE\u8DEF\uFF08\u4F8B\uFF1A\u65B0\u7528\u6237\u4E0B\u5355\u5230\u652F\u4ED8\u6210\u529F\uFF09\u3002" },
    steps: { type: "array", items: { type: "string" }, description: "\u6309\u987A\u5E8F\u7684\u6B65\u9AA4\uFF08\u9762\u677F\u753B\u6210\u6D41\u7A0B\uFF09\u3002" },
    expected: { type: "string", description: "\u8FD9\u6761\u94FE\u8DEF\u6210\u7ACB\u65F6\u5E94\u8BE5\u770B\u5230\u4EC0\u4E48\uFF08\u9A8C\u6536\u70B9\uFF09\u3002" },
    status: { type: "string", enum: ["proposed", "confirmed", "rejected"], description: "proposed=\u5F85\u7528\u6237\u786E\u8BA4\uFF08\u9ED8\u8BA4\uFF09\uFF1Bconfirmed=\u7528\u6237\u786E\u8BA4\u8981\u505A\uFF1Brejected=\u7528\u6237\u660E\u786E\u4E0D\u8981\u3002" },
    coveredBy: { type: "array", items: { type: "string" }, description: "\u8986\u76D6\u5B83\u7684\u7AEF\u5230\u7AEF\u7528\u4F8B\uFF08\u547D\u4EE4 / \u7528\u4F8B id / \u53D1\u73B0 id\uFF09\u3002\u7A7A = \u7F3A\u53E3\u3002" },
    note: { type: "string", description: "\u5907\u6CE8\uFF08\u4E3A\u4EC0\u4E48\u786E\u8BA4/\u4E0D\u8981\u3001\u8986\u76D6\u7684\u8FB9\u754C\u5728\u54EA\uFF09\u3002" }
  }
};
var CASE_SCHEMA2 = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", description: "\u5DF2\u6709\u7528\u4F8B\u7684 id\uFF08\u6574\u5408 / \u6DD8\u6C70 / \u6539\u76EE\u7684\u65F6\u5E26\u4E0A\uFF09\u3002" },
    kind: { type: "string", enum: ["e2e", "unit"], description: "e2e=\u7AEF\u5230\u7AEF\uFF1Bunit=\u5355\u6D4B\u3002" },
    purpose: { type: "string", description: "**\u8FD9\u6761\u7528\u4F8B\u662F\u5E72\u4EC0\u4E48\u7684**\uFF08\u4E00\u53E5\u8BDD\uFF1B\u5355\u6D4B\u5361\u7247\u4E0A\u4F1A\u663E\u793A\u5B83\uFF09\u3002" },
    code: { type: "string", description: "\u7528\u4F8B\u4EE3\u7801\uFF08\u542B\u65AD\u8A00\uFF09\u3002\u4F1A\u5199\u5230\u9879\u76EE\u76EE\u5F55 .pro-tester/cases/ \u4E0B\uFF0C\u8981\u80FD\u771F\u8DD1\u3002" },
    scenarioId: { type: "string", description: "\u5B83\u8986\u76D6\u54EA\u6761\u573A\u666F\uFF08e2e \u5E94\u8BE5\u90FD\u6709\uFF1B\u5355\u6D4B\u53EF\u4EE5\u6CA1\u6709\uFF09\u3002" },
    target: { type: "string", description: "\u843D\u70B9\uFF08\u76F8\u5BF9\u4ED3\u5E93\u6839\uFF1B\u9ED8\u8BA4 .pro-tester/cases/<kind>-<id>.test.mjs\uFF09\u3002" },
    command: { type: "string", description: "\u8DD1\u5B83\u7684\u547D\u4EE4\uFF08\u9ED8\u8BA4 `node --test <target>`\uFF09\u3002" },
    status: { type: "string", enum: ["new", "kept", "dropped"], description: "new=\u63A2\u6D4B\u521A\u65B0\u589E\uFF1Bkept=\u6CBB\u7406\u8BC4\u4F30\u540E\u4FDD\u7559\uFF1Bdropped=\u6DD8\u6C70\uFF08\u6587\u4EF6\u4F1A\u88AB\u5220\u6389\uFF09\u3002" },
    note: { type: "string", description: "\u6DD8\u6C70 / \u4FDD\u7559\u7684\u7406\u7531\uFF08\u522B\u8BA9\u4E0B\u4E00\u4E2A\u4EBA\u91CD\u65B0\u52A0\u4E00\u904D\uFF09\u3002" }
  }
};
function coverageTool(deps) {
  return defineTool({
    name: "tester_coverage",
    description: "\u8BB0\u5F55**\u7AEF\u5230\u7AEF\u573A\u666F**\u4E0E**\u8986\u76D6\u7387**\uFF08\u6D4B\u8BD5\u65B9\u6848\u6CBB\u7406\uFF09\u3002\u573A\u666F\u5148\u53EA\u4EA4\u5019\u9009\uFF08status=proposed\uFF09\u5E76\u5728\u5BF9\u8BDD\u91CC\u4E0E\u7528\u6237\u9010\u6761\u786E\u8BA4\u2014\u2014**\u7528\u6237\u786E\u8BA4\u7684\u624D\u7B97\u6570**\uFF0C\u786E\u8BA4\u8981\u505A\u7684\u5FC5\u987B\u5168\u8986\u76D6\uFF1B\u8986\u76D6\u7387\u5FC5\u987B\u5E26\u771F\u8DD1\u8FC7\u7684\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF08e2e \u226570%\u3001\u52A0\u5355\u6D4B \u226585% \u662F\u786C\u6307\u6807\uFF09\u3002\u56DE\u6267\u7ED9\u51FA\u7F3A\u53E3\u4E0E\u4E0B\u4E00\u6B65\u3002",
    parameters: {
      scenarios: {
        type: "array",
        items: SCENARIO_SCHEMA,
        description: "\u65B0\u589E\u6216\u66F4\u65B0\u573A\u666F\uFF08\u6309 id / name \u547D\u4E2D\u5DF2\u6709\u6761\u76EE\u5219\u66F4\u65B0\uFF09\u3002**\u6807\u6210 rejected \u7684\u4F1A\u88AB\u76F4\u63A5\u5220\u6389**\uFF08\u4E0D\u5FC5\u8981\u7684\u573A\u666F\u4E0D\u8BB0\u5F55\uFF09\u3002"
      },
      cases: {
        type: "array",
        items: CASE_SCHEMA2,
        description: "\u7528\u4F8B\u6E05\u5355\u7684\u66F4\u65B0\uFF08\u63A2\u6D4B\u65B0\u589E\u7684\u7528\u4F8B\u4E5F\u767B\u8BB0\u5728\u8FD9\u91CC\uFF09\uFF1A\u6574\u5408\u3001\u53BB\u91CD\u3001\u6309\u7EF4\u62A4\u6027\u8BC4\u4F30\u540E\u4FDD\u7559 / \u6DD8\u6C70\u3002"
      },
      drop: { type: "array", items: { type: "string" }, description: "\u8981\u6DD8\u6C70\u7684\u7528\u4F8B id\uFF08\u5199\u6E05\u7406\u7531\u8D70 cases \u91CC\u7684 note \u66F4\u597D\uFF09\u3002" },
      e2e: { type: "number", description: "\u7AEF\u5230\u7AEF\u573A\u666F\u5168\u8DD1\u8FC7\u4E4B\u540E\u7684\u4EE3\u7801\u8986\u76D6\u7387\uFF080.7 \u6216 70 \u90FD\u8BA4\uFF09\u3002" },
      total: { type: "number", description: "\u52A0\u4E0A\u5355\u6D4B\u4E4B\u540E\u7684\u603B\u8986\u76D6\u7387\uFF080.85 \u6216 85 \u90FD\u8BA4\uFF09\u3002" },
      command: { type: "string", description: "\u8DD1\u8986\u76D6\u7387\u7684\u90A3\u6761\u547D\u4EE4\uFF08**\u9010\u5B57\u7C98\u8D34**\uFF0C\u542B\u5B8C\u6574\u8DEF\u5F84\u4E0E\u53C2\u6570\uFF09\u3002" },
      output: { type: "string", description: "\u90A3\u6761\u547D\u4EE4\u7684\u8F93\u51FA\uFF08\u5173\u952E\u51E0\u884C\u5C31\u591F\uFF0C\u4F1A\u6309\u8BC1\u636E\u5F52\u6863\uFF09\u3002" }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const repo = cwdOf(exec).cwd;
      const { state, bad } = await loadGovernance(repo);
      if (bad) deps.logWarn?.("\u6CBB\u7406\u72B6\u6001\u8BFB\u4E0D\u51FA\u6765\uFF0C\u8FD9\u6B21\u6309\u7A7A\u767D\u5F00\u59CB\uFF08\u5199\u5B8C\u4F1A\u8986\u76D6\uFF09", { repo });
      const wanted = args.scenarios ?? [];
      const hasRates = args.e2e !== void 0 || args.total !== void 0;
      const hasCases = Boolean(args.cases?.length) || Boolean(args.drop?.length);
      if (!wanted.length && !hasRates && !hasCases) {
        throw new Error("\u8FD9\u6B21\u6CA1\u8BB0\u4EFB\u4F55\u4E1C\u897F\uFF1A\u7ED9 scenarios\uFF08\u573A\u666F\uFF09/ cases\uFF08\u7528\u4F8B\uFF09/ drop\uFF08\u6DD8\u6C70\uFF09/ e2e+total\uFF08\u8986\u76D6\u7387\uFF09\u4E2D\u7684\u81F3\u5C11\u4E00\u9879\u3002");
      }
      if (hasRates && !String(args.command ?? "").trim()) {
        throw new Error("\u8986\u76D6\u7387\u5FC5\u987B\u5E26 command\uFF1A\u8DD1\u7684\u662F\u54EA\u6761\u547D\u4EE4\uFF1F\u6CA1\u6709\u547D\u4EE4\u7684\u8986\u76D6\u7387\u4E0D\u662F\u8BC1\u636E\uFF08\u62A5\u544A\u91CC\u4E5F\u6CA1\u6CD5\u590D\u73B0\uFF09\u3002");
      }
      {
        const current = state;
        const added = [];
        const updated = [];
        const removed = [];
        const dropped = [];
        for (const raw of wanted) {
          const name2 = String(raw.name ?? "").trim();
          const existing = current.scenarios.find((item) => raw.id ? item.id === raw.id : item.name === name2);
          if (existing) {
            if (raw.status === "rejected") {
              current.scenarios = current.scenarios.filter((item) => item.id !== existing.id);
              for (const item of current.cases) if (item.scenarioId === existing.id) item.status = "dropped";
              removed.push(existing.name);
              continue;
            }
            if (name2) existing.name = name2;
            if (Array.isArray(raw.steps) && raw.steps.length) existing.steps = raw.steps.map((step) => String(step).trim()).filter(Boolean);
            if (typeof raw.expected === "string" && raw.expected.trim()) existing.expected = raw.expected.trim();
            if (raw.status) existing.status = raw.status;
            if (Array.isArray(raw.coveredBy)) existing.coveredBy = raw.coveredBy.map((entry) => String(entry).trim()).filter(Boolean);
            if (typeof raw.note === "string" && raw.note.trim()) existing.note = raw.note.trim();
            existing.at = Date.now();
            updated.push(existing.name);
            continue;
          }
          if (raw.status === "rejected") continue;
          const scenario = normalizeScenario({ ...raw, at: Date.now() }, nextScenarioId());
          if (!scenario) throw new Error("\u6BCF\u6761\u573A\u666F\u90FD\u8981\u6709 name\uFF08\u4E00\u53E5\u8BDD\u8BF4\u6E05\u8FD9\u6761\u4E1A\u52A1\u94FE\u8DEF\uFF09\u3002");
          current.scenarios.push(scenario);
          added.push(scenario.name);
        }
        for (const raw of args.cases ?? []) {
          const existing = raw.id ? current.cases.find((item2) => item2.id === raw.id) : void 0;
          if (existing) {
            if (typeof raw.purpose === "string" && raw.purpose.trim()) existing.purpose = raw.purpose.trim();
            if (typeof raw.code === "string" && raw.code.trim()) existing.code = raw.code;
            if (typeof raw.scenarioId === "string") existing.scenarioId = raw.scenarioId.trim() || void 0;
            if (typeof raw.target === "string" && raw.target.trim()) existing.target = raw.target.trim();
            if (typeof raw.command === "string" && raw.command.trim()) existing.command = raw.command.trim();
            if (raw.status) existing.status = raw.status;
            if (typeof raw.note === "string" && raw.note.trim()) existing.note = raw.note.trim();
            existing.at = Date.now();
            if (existing.status === "dropped") dropped.push(existing.id);
            else updated.push(existing.id);
            continue;
          }
          if (raw.status === "dropped") continue;
          const item = normalizeCaseItem({ ...raw, at: Date.now() }, nextCaseId());
          if (!item) throw new Error("\u6BCF\u6761\u7528\u4F8B\u90FD\u8981\u6709 purpose\uFF08\u8FD9\u6761\u662F\u5E72\u4EC0\u4E48\u7684\uFF09\u4E0E\u53EF\u6267\u884C\u7684 code\u3002");
          current.cases.push(item);
          added.push(`\u7528\u4F8B ${item.id}`);
        }
        for (const id of args.drop ?? []) {
          const item = current.cases.find((entry) => entry.id === id);
          if (!item || item.status === "dropped") continue;
          item.status = "dropped";
          item.at = Date.now();
          dropped.push(id);
        }
        let measured;
        if (hasRates) {
          const e2e = normalizeRate(args.e2e ?? current.coverage?.e2e);
          const total = normalizeRate(args.total ?? current.coverage?.total);
          if (e2e === void 0 || total === void 0) throw new Error("e2e / total \u8981\u662F 0~1 \u6216 0~100 \u7684\u6570\u5B57\uFF08\u4F8B\uFF1A0.72 \u6216 72\uFF09\u3002");
          const command = redactSecrets2(String(args.command).trim());
          const output = clipOutput(redactSecrets2(String(args.output ?? "(\u547D\u4EE4\u6CA1\u6709\u8F93\u51FA)"))).text;
          current.coverage = { e2e, total, command, output, at: Date.now() };
          measured = { e2e, total };
        }
        current.updatedAt = Date.now();
        const pruned = await saveGovernance(current);
        const stats = scenarioStats(current);
        const cases = caseStats2(current);
        const verdicts = governanceVerdicts(current);
        deps.log("\u6D4B\u8BD5\u65B9\u6848\u6CBB\u7406\uFF1A\u8BB0\u5F55", { repo, added: added.length, updated: updated.length, dropped: dropped.length, pruned: pruned.removed.length, ...measured ? measured : {} });
        return JSON.stringify(
          {
            repo,
            scenario: { total: stats.total, confirmed: stats.confirmed, covered: stats.covered, rate: scenarioRateLabel(stats) },
            added,
            updated,
            ...removed.length ? { removedScenarios: removed } : {},
            cases: { total: cases.total, e2e: cases.e2e, unit: cases.unit, fresh: cases.fresh, dropped: cases.dropped },
            ...dropped.length ? { droppedCases: dropped } : {},
            // 第 4 条：不在清单里的用例被清掉了——删了什么必须说出来。
            ...pruned.removed.length ? { prunedCases: pruned.removed } : {},
            ...pruned.errors.length ? { pruneErrors: pruned.errors } : {},
            ...measured ? { coverage: { e2e: `${Math.round(measured.e2e * 100)}%`, total: `${Math.round(measured.total * 100)}%` } } : {},
            summary: governanceSummary(current),
            verdicts: { scenario: verdicts.scenario.text, e2e: verdicts.e2e.text, total: verdicts.total.text },
            gaps: stats.gaps.map((item) => item.name),
            pending: stats.pending.map((item) => item.name),
            next: stats.pending.length ? "\u5148\u628A\u5019\u9009\u573A\u666F\u9010\u6761\u4E0E\u7528\u6237\u786E\u8BA4\uFF08proposed \u2192 confirmed\uFF09\uFF0C\u518D\u52A8\u624B\u8865\u8986\u76D6\u3002" : stats.gaps.length ? "\u5DF2\u786E\u8BA4\u7684\u573A\u666F\u8FD8\u6709\u7F3A\u53E3\uFF1A\u7ED9\u6BCF\u6761\u8865\u4E00\u4E2A\u80FD\u8DD1\u7684\u7AEF\u5230\u7AEF\u7528\u4F8B\uFF0C\u8DD1\u8FC7\u4E4B\u540E\u628A\u7ED3\u8BBA\u5199\u8FDB coveredBy\u3002" : "\u573A\u666F\u8FD9\u4E00\u4FA7\u9F50\u4E86\uFF1A\u91CF\u8986\u76D6\u7387\uFF08\u771F\u8DD1\u547D\u4EE4\uFF09\uFF0C\u628A command \u4E0E output \u4E00\u8D77\u4EA4\u56DE\u6765\u3002"
          },
          null,
          2
        );
      }
    }
  });
}

// src/pro-tester/tools/dispatch.ts
import { defineTool as defineTool2 } from "@deepseek-ai/dsh-tools";
function dispatchTool(deps) {
  return defineTool2({
    name: "tester_dispatch",
    description: '\u628A\u6D4B\u8BD5\u4EFB\u52A1**\u5E76\u884C**\u6D3E\u7ED9\u591A\u4E2A\u5B50\u4EE3\u7406\u3002**\u9ED8\u8BA4\u628A\u5168\u90E8\u5206\u6790\u65B9\u5411\u653E\u51FA\u53BB**\uFF08\u6BCF\u4E2A\u65B9\u5411\u81EA\u5E26\u65B9\u6CD5\u8BBA\u4E0E\u4E8B\u5B9E\u5DE5\u5177\uFF0C\u5BBF\u4E3B\u4F1A\u5148\u91C7\u96C6\u8BE5\u65B9\u5411\u7684\u4E8B\u5B9E\u3001\u5F52\u6863\u6210\u8BC1\u636E\uFF09\uFF1B\u53EA\u6709\u660E\u786E\u53EA\u60F3\u770B\u67D0\u51E0\u5757\u65F6\u624D\u7528 `strategies` \u6536\u7A84\u2014\u2014\u6536\u7A84\u540E\u62A5\u544A\u4F1A\u628A\u672A\u6267\u884C\u7684\u65B9\u5411\u6807\u6210"\u672A\u6267\u884C"\u3002\u4E5F\u53EF\u4EE5\u7528 `tasks` \u81EA\u5B9A\u4E49\u63A2\u9488\uFF08\u53EF\u5355\u72EC\u6307\u5B9A strategy\uFF09\uFF0C\u6216\u7528 `checks` \u590D\u6838\u5F85\u68C0\u67E5\u9879\uFF08\u590D\u6838\u53EA\u56DE\u7B54"\u8FD8\u5728\u4E0D\u5728"\uFF0C\u4E0D\u4EA7\u751F\u65B0\u53D1\u73B0\uFF09\u3002\u6BCF\u4E2A\u5B50\u4EE3\u7406\u662F\u5168\u65B0\u4F1A\u8BDD\uFF0C\u4F1A\u5E26\u7740\u8BC1\u636E\u7EAA\u5F8B\u4E0E\u8FD9\u4E2A\u65B9\u5411\u7684\u5BA2\u89C2\u4E8B\u5B9E\u51FA\u751F\u3002\u9ED8\u8BA4\u7ACB\u523B\u8FD4\u56DE\u3001\u540E\u53F0\u8DD1\uFF0C\u8FDB\u5EA6\u4E0E\u56DE\u6536\u8FDB\u6765\u7684\u7ED3\u679C\u5B9E\u65F6\u51FA\u73B0\u5728\u53F3\u4FA7\u9762\u677F\uFF1B\u5C0F\u6279\u91CF\u53EF\u4EE5\u4F20 wait:true\u3002\u63A2\u9488\u56DE\u6765\u7684\u6BCF\u6761\u53D1\u73B0\u90FD\u8981\u6709\u5B83\u5B9E\u9645\u6267\u884C\u8FC7\u7684\u547D\u4EE4\u4E0E\u8F93\u51FA\uFF0C\u5426\u5219\u5BBF\u4E3B\u53EA\u4F1A\u8BB0\u6210"\u4EC5\u9759\u6001"\u3002',
    parameters: {
      tasks: {
        type: "array",
        description: "\u8981\u5E76\u884C\u8DD1\u7684\u4EFB\u52A1\uFF08\u81EA\u5B9A\u4E49\u63A2\u9488\uFF09\u3002\u4E5F\u53EF\u4EE5\u53EA\u7528 strategies \u4E00\u952E\u6309\u65B9\u5411\u5E76\u884C\u3002",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: { type: "string", description: "\u77ED\u540D\uFF08\u9762\u677F\u4E0A\u663E\u793A\uFF09\u3002" },
            area: { type: "string", description: "\u8303\u56F4\uFF1A\u6A21\u5757/\u94FE\u8DEF/\u63A5\u53E3\u3002" },
            prompt: { type: "string", description: "\u5177\u4F53\u6307\u4EE4\uFF1A\u8981\u9A8C\u4EC0\u4E48\u3001\u6309\u4EC0\u4E48\u8DEF\u5F84\u8DD1\u3001\u671F\u671B\u4EC0\u4E48\u3002" },
            strategy: { type: "string", enum: STRATEGY_IDS, description: "\u8FD9\u4E2A\u4EFB\u52A1\u7528\u54EA\u4E2A\u5206\u6790\u7B56\u7565\uFF08\u53EF\u9009\uFF09\uFF1A\u5BBF\u4E3B\u4F1A\u5148\u91C7\u96C6\u8BE5\u65B9\u5411\u7684\u4E8B\u5B9E\u3001\u5F52\u6863\u6210\u8BC1\u636E\uFF0C\u518D\u8FDE skill \u4E00\u8D77\u4EA4\u7ED9\u63A2\u9488\u3002" }
          }
        }
      },
      strategies: {
        type: "array",
        items: { type: "string", enum: STRATEGY_IDS },
        description: "**\u53EA\u5728\u8981\u6536\u7A84\u65F6\u624D\u4F20**\uFF1A\u9ED8\u8BA4\uFF08\u4E0D\u4F20\uFF09\u4F1A\u628A\u5168\u90E8\u65B9\u5411\u653E\u51FA\u53BB\u3002\u6536\u7A84\u540E\u62A5\u544A\u91CC\u4F1A\u6807\u51FA\u6CA1\u8DD1\u7684\u65B9\u5411\u3002"
      },
      checks: {
        type: "array",
        items: { type: "string" },
        description: '\u590D\u6838\u8FD9\u4E9B\u5F85\u68C0\u67E5\u9879\uFF08\u53D1\u73B0 id\uFF09\uFF1A\u590D\u6838\u4EFB\u52A1\u53EA\u56DE\u7B54"\u8FD9\u6761\u8FD8\u5728\u4E0D\u5728"\uFF08fixed/unfixed/unclear\uFF09\uFF0C\u4E0D\u4EA7\u751F\u65B0\u53D1\u73B0\u3002'
      },
      provider: { type: "string", description: "\u5B50\u4EE3\u7406\u63D0\u4F9B\u65B9\uFF0C\u9ED8\u8BA4 spawn\uFF08\u5E72\u51C0\u4E0A\u4E0B\u6587\uFF09\u3002" },
      concurrency: { type: "integer", description: "\u5E76\u53D1\u5EA6\uFF0C\u9ED8\u8BA4 4\u3001\u4E0A\u9650 8\u3002" },
      wait: { type: "boolean", description: "\u7B49\u5230\u5168\u90E8\u7ED3\u675F\u518D\u8FD4\u56DE\uFF08\u9ED8\u8BA4 false\uFF1A\u7ACB\u523B\u8FD4\u56DE\uFF0C\u540E\u53F0\u8DD1\uFF09\u3002" }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      const run3 = await requireRun(store);
      const seam = deps.subagents();
      const { strategies, unknown } = splitStrategies(args.strategies ?? [], STRATEGY_IDS);
      if (unknown.length) {
        deps.log("tester_dispatch\uFF1A\u88AB\u62D2\uFF08\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E9B\u5206\u6790\u65B9\u5411\uFF09", { sessionId: sessionOf(exec), runId: run3.id, unknown });
        throw new Error(`\u6CA1\u6709\u767B\u8BB0\u8FD9\u4E9B\u5206\u6790\u65B9\u5411\uFF1A${unknown.join("\u3001")}\u3002\u8FD9\u53F0\u5BBF\u4E3B\u4E0A\u7684\u65B9\u5411\uFF1A${STRATEGY_IDS.join("\u3001")}\u3002`);
      }
      const result = await dispatch(
        {
          run: run3,
          subagents: seam,
          parent: exec.agent,
          signal: deps.signalFor?.(sessionOf(exec)) ?? exec.signal ?? new AbortController().signal,
          // 会话在这里带上：工具那条路的探针同样要能被「停止」关掉。
          // 直接调 `dispatch` 时给的是 DispatchDeps（会话已绑定）：在这里把会话带上。
          ...deps.trackChild ? { trackChild: (child) => deps.trackChild(sessionOf(exec), child) } : {},
          webRecipe: deps.webRecipe,
          contractRecipe: deps.contractRecipe,
          logWarn: deps.logWarn,
          mutate: (change) => store.mutate(change),
          log: deps.log
        },
        {
          tasks: (args.tasks ?? []).map((task) => ({
            label: task.label ?? task.area ?? "\u63A2\u9488",
            area: task.area ?? "\u672A\u5206\u7C7B",
            prompt: task.prompt ?? "",
            ...task.strategy ? { strategy: task.strategy } : {}
          })),
          ...strategies.length ? { strategies } : {},
          ...args.checks?.length ? { checks: args.checks } : {},
          ...args.provider ? { provider: args.provider } : {},
          ...args.concurrency ? { concurrency: args.concurrency } : {},
          ...args.wait ? { wait: true } : {}
        }
      );
      if (result.unavailable) return JSON.stringify({ unavailable: result.unavailable, next: nextActions(run3) }, null, 2);
      return JSON.stringify(
        {
          provider: result.provider,
          concurrency: result.concurrency,
          started: result.started,
          ...result.unknownStrategies ? { unknownStrategies: result.unknownStrategies } : {},
          ...result.unknownChecks ? { unknownChecks: result.unknownChecks } : {},
          ...result.settled.length ? { settled: result.settled } : { note: "\u540E\u53F0\u6267\u884C\u4E2D\uFF1A\u7528 tester_status \u6216\u53F3\u4FA7\u9762\u677F\u770B\u8FDB\u5EA6\uFF1B\u56DE\u6536\u8FDB\u6765\u7684\u53D1\u73B0\u4E0E\u590D\u6838\u7ED3\u8BBA\u4F1A\u81EA\u52A8\u5199\u8FDB\u8FD9\u6B21\u6D4B\u8BD5\u3002" },
          next: nextActions(run3)
        },
        null,
        2
      );
    }
  });
}

// src/pro-tester/tools/finding.ts
import { defineTool as defineTool3 } from "@deepseek-ai/dsh-tools";
function findingTool(deps) {
  return defineTool3({
    name: "tester_finding",
    description: '\u8BB0\u5F55\u4E00\u6761\u53D1\u73B0\u3002**\u8BC1\u636E\u7B49\u7EA7\u7531\u8BC1\u636E\u672C\u8EAB\u51B3\u5B9A**\uFF1A\u7ED9\u4E86\u8DD1\u8FC7\u7684\u547D\u4EE4 + \u89C2\u5BDF\u5230\u7684\u8F93\u51FA\u624D\u7B97"\u5DF2\u9A8C\u8BC1"\uFF0C\u53EA\u8BFB\u4EE3\u7801\u8BB0\u6210"\u4EC5\u9759\u6001"\uFF0C\u62A5\u544A\u91CC\u4E24\u8005\u5206\u533A\u2014\u2014\u628A\u731C\u60F3\u5F53\u7ED3\u8BBA\u53D1\u51FA\u53BB\u6BD4\u4E0D\u5199\u66F4\u7CDF\u3002\u6839\u56E0\u5FC5\u987B\u843D\u5230 \u6587\u4EF6:\u884C \u4E0E\u90A3\u4E00\u53E5\u5224\u65AD\uFF1B\u6CA1\u6709\u6839\u56E0\u7684\u8BB0\u5F55\u4F1A\u88AB\u62D2\u7EDD\u3002**\u80FD\u5199\u6210\u53EF\u6267\u884C\u7528\u4F8B\u7684\u53D1\u73B0\u8981\u5E26 `case`**\uFF08\u4EE3\u7801 + \u843D\u70B9 + \u547D\u4EE4\uFF09\uFF1A\u9762\u677F\u4E0A\u6BCF\u6761\u53D1\u73B0\u90FD\u6709\u300C\u8DD1\u7528\u4F8B\u300D\uFF0C\u5BBF\u4E3B\u4F1A\u843D\u76D8\u771F\u8DD1\u3001\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\u2014\u2014\u8FD9\u6BD4\u4E00\u53E5"\u80FD\u6293\u4F4F\u5B83\u7684\u6D4B\u8BD5"\u786C\u5F97\u591A\u3002',
    parameters: {
      title: { type: "string", description: "\u54EA\u91CC\u3001\u4EC0\u4E48\u73B0\u8C61\uFF08\u4E00\u53E5\u8BDD\uFF09\u3002", required: true },
      kind: { type: "string", enum: FINDING_KINDS, description: "\u7C7B\u522B\uFF1Abug / architecture\uFF08\u62BD\u8C61\u5206\u5C42\uFF09/ implementation / duplication\uFF08\u91CD\u590D\u4EE3\u7801\uFF09/ test-gap / risk / dead-code\uFF08\u6CA1\u4EBA\u7528\u5230\u7684\u4EE3\u7801\uFF1A\u6B7B\u4EE3\u7801\u3001\u7A7A\u8F6C\u95ED\u73AF\u3001\u6B8B\u7559\uFF09\u3002", required: true },
      severity: { type: "string", enum: SEVERITIES, description: "\u4E25\u91CD\u5EA6\u3002", required: true },
      area: { type: "string", description: "\u54EA\u4E00\u5757\uFF08\u6A21\u5757/\u94FE\u8DEF\uFF09\u3002", required: true },
      cause: { type: "string", description: "\u6839\u56E0\uFF1A\u5177\u4F53\u5230 file:line \u4E0E\u90A3\u53E5\u5224\u65AD\u3002", required: true },
      where: { type: "string", description: "\u4EE3\u7801\u4F4D\u7F6E path:line\u3002" },
      command: { type: "string", description: "**\u771F\u7684\u6267\u884C\u8FC7**\u7684\u547D\u4EE4\uFF08\u590D\u73B0\u7528\uFF09\u3002" },
      output: { type: "string", description: "\u90A3\u6761\u547D\u4EE4\u7684**\u771F\u5B9E\u8F93\u51FA**\uFF08\u5173\u952E\u884C\uFF1B\u957F\u4E86\u4F1A\u622A\u65AD\uFF09\u3002" },
      exitCode: { type: "integer", description: "\u9000\u51FA\u7801\u3002" },
      cwd: { type: "string", description: "\u4ECE\u54EA\u4E2A\u76EE\u5F55\u8DD1\u7684\u3002" },
      repro: { type: "array", items: { type: "string" }, description: "\u590D\u73B0\u6B65\u9AA4\uFF08\u6309\u987A\u5E8F\uFF09\u3002" },
      expected: { type: "string", description: "\u671F\u671B\u53D1\u751F\u4EC0\u4E48\u3002" },
      observed: { type: "string", description: "\u5B9E\u9645\u89C2\u5BDF\u5230\u4EC0\u4E48\u3002" },
      fix: { type: "string", description: "\u600E\u4E48\u6539\u3002" },
      test: { type: "string", description: "\u4EC0\u4E48\u6837\u7684\u6D4B\u8BD5\u80FD\u6293\u4F4F\u5B83\uFF08\u4E00\u53E5\u8BDD\uFF09\u3002**\u80FD\u7ED9\u53EF\u6267\u884C\u7528\u4F8B\u7684\u5C31\u7ED9 `case`**\uFF0C\u522B\u53EA\u5199\u8FD9\u53E5\u3002" },
      case: {
        type: "object",
        additionalProperties: false,
        description: "\u8FD9\u6761\u53D1\u73B0\u7684**\u53EF\u6267\u884C\u7528\u4F8B**\uFF08\u5F3A\u70C8\u5EFA\u8BAE\u7ED9\uFF09\uFF1A\u8DD1\u5B83\u5C31\u80FD\u628A\u73B0\u8C61\u518D\u770B\u89C1\u4E00\u6B21\u3002\u9762\u677F\u4E0A\u6BCF\u6761\u53D1\u73B0\u90FD\u6709\u300C\u8DD1\u7528\u4F8B\u300D\u2014\u2014\u5BBF\u4E3B\u843D\u76D8\u771F\u8DD1\u3001\u8F93\u51FA\u6309\u8BC1\u636E\u5F52\u6863\u3002\u65AD\u8A00\u5199**\u6B63\u786E\u884C\u4E3A**\uFF1A\u5931\u8D25 = \u73B0\u8C61\u88AB\u6293\u4F4F\uFF0C\u901A\u8FC7 = \u8FD9\u6761\u8DEF\u5F84\u5F53\u524D\u6CA1\u95EE\u9898\u3002\u7ED9\u4E0D\u51FA\u7528\u4F8B\u7684\uFF08\u7EAF\u7ED3\u6784\u5224\u65AD\uFF09\u8BF7\u5728 test \u91CC\u8BF4\u6E05\u4E3A\u4EC0\u4E48\uFF0C\u6216\u7ED9\u4E00\u6761\u80FD\u8DD1\u7684\u89C2\u5BDF\u547D\u4EE4\u3002",
        // 字段说明取 `CASE_FIELD_DOC`：探针的 JSON Schema 与这里逐字同源（漂了就等于两条路教模型两种写法）。
        properties: {
          code: { type: "string", description: CASE_FIELD_DOC.code },
          target: { type: "string", description: CASE_FIELD_DOC.target },
          command: { type: "string", description: CASE_FIELD_DOC.command }
        }
      }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      const run3 = await requireRun(store);
      const kind = FINDING_KINDS.includes(args.kind) ? args.kind : "risk";
      const severity = SEVERITIES.includes(args.severity) ? args.severity : "minor";
      try {
        return await store.mutate((current) => {
          const { finding: recorded, duplicate } = recordFinding(current, {
            title: args.title,
            kind,
            severity,
            area: args.area,
            ...args.where ? { where: args.where } : {},
            ...args.repro ? { repro: args.repro } : {},
            ...args.expected ? { expected: args.expected } : {},
            ...args.observed ? { observed: args.observed } : {},
            cause: args.cause,
            ...args.fix ? { fix: args.fix } : {},
            ...args.test ? { test: args.test } : {},
            ...args.case ? { case: { code: String(args.case.code ?? ""), ...args.case.target ? { target: args.case.target } : {}, ...args.case.command ? { command: args.case.command } : {} } } : {},
            source: "host",
            ...args.command || args.output ? { evidence: { ...args.command ? { command: args.command } : {}, ...args.output ? { output: args.output } : {}, ...args.cwd ? { cwd: args.cwd } : {}, ...args.exitCode === void 0 ? {} : { exitCode: args.exitCode } } } : {}
          });
          deps.log("tester_finding\uFF1A\u8BB0\u4E0B\u4E00\u6761", { sessionId: sessionOf(exec), runId: current.id, findingId: recorded.id, evidenceLevel: recorded.evidenceLevel, duplicate });
          return JSON.stringify(
            {
              id: recorded.id,
              evidenceLevel: recorded.evidenceLevel,
              duplicate,
              case: isRunnable(recorded.case) ? "\u8FD9\u6761\u53D1\u73B0\u5E26\u4E86\u53EF\u6267\u884C\u7528\u4F8B\uFF1A\u9762\u677F\u4E0A\u70B9\u300C\u8DD1\u7528\u4F8B\u300D\u5C31\u80FD\u628A\u73B0\u8C61\u518D\u8DD1\u4E00\u6B21\uFF08\u8F93\u51FA\u5F52\u6863\u6210\u8BC1\u636E\uFF09\u3002" : "\u8FD9\u6761\u53D1\u73B0\u6CA1\u6709\u53EF\u6267\u884C\u7528\u4F8B\uFF1A\u9762\u677F\u4E0E\u62A5\u544A\u4F1A\u6807\u6210\u300C\u65E0\u7528\u4F8B\u300D\u3002\u80FD\u5199\u6210\u7528\u4F8B\u7684\u8BF7\u8865\u4E00\u4E2A\uFF08case.code\uFF09\uFF1B\u786E\u5B9E\u5199\u4E0D\u51FA\u6765\u7684\uFF0C\u5728 test \u91CC\u8BF4\u6E05\u4E3A\u4EC0\u4E48\u3002",
              note: recorded.evidenceLevel === "verified" ? '\u5DF2\u8BB0\u6210"\u5DF2\u9A8C\u8BC1"\uFF1A\u62A5\u544A\u4F1A\u628A\u5B83\u653E\u8FDB\u53EF\u590D\u73B0\u7684\u95EE\u9898\u5217\u8868\u3002' : '\u5DF2\u8BB0\u6210"\u4EC5\u9759\u6001"\uFF1A\u7F3A\u4E00\u6761\u771F\u8DD1\u8FC7\u7684\u547D\u4EE4 + \u8F93\u51FA\u3002\u62A5\u544A\u4F1A\u628A\u5B83\u653E\u8FDB"\u672A\u9A8C\u8BC1\u7684\u6000\u7591"\uFF0C\u4E0D\u662F bug \u5217\u8868\u3002',
              next: nextActions(current)
            },
            null,
            2
          );
        });
      } catch (error) {
        if (error instanceof FindingRefused) {
          deps.log("tester_finding\uFF1A\u88AB\u62D2", { sessionId: sessionOf(exec), runId: run3.id, reason: error.message });
          return JSON.stringify({ refused: error.message }, null, 2);
        }
        throw error;
      }
    }
  });
}

// src/pro-tester/tools/plan.ts
import { defineTool as defineTool4 } from "@deepseek-ai/dsh-tools";
var PLAN_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", description: "\u4E00\u53E5\u8BDD\uFF1A\u8FD9\u6761\u6D4B\u54EA\u6761\u771F\u5B9E\u8DEF\u5F84\u3002" },
    // 与 `tester_finding` 的 case、探针的 JSON Schema 同源（`CASE_FIELD_DOC`）：同一件事的说明只有一份。
    code: { type: "string", description: CASE_FIELD_DOC.code },
    target: { type: "string", description: CASE_FIELD_DOC.target },
    command: { type: "string", description: CASE_FIELD_DOC.command }
  }
};
function planTool(deps) {
  return defineTool4({
    name: "tester_plan",
    description: '\u8BB0\u5F55\u6574\u4F53\u6D4B\u8BD5\u65B9\u6848\uFF08\u5355\u6D4B\u4E0E\u7AEF\u5230\u7AEF\uFF09\u3002**\u6BCF\u4E00\u6761\u90FD\u5FC5\u987B\u662F\u4E00\u6BB5\u53EF\u6267\u884C\u7684\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801**\uFF08\u542B\u65AD\u8A00\uFF09\u2014\u2014\u4E0D\u662F\u63CF\u8FF0\u3001\u4E0D\u662F"\u5EFA\u8BAE\u52A0\u4E2A\u6D4B\u8BD5"\u3002\u9010\u6761\u80FD\u70B9\u300C\u8DD1\u7528\u4F8B\u300D\u7684\u662F**\u53D1\u73B0**\uFF08tester_finding \u7684 case\uFF09\uFF1B\u8FD9\u4EFD\u65B9\u6848\u662F\u4E00\u6279\u53D1\u73B0\u63A8\u51FA\u6765\u7684\u6574\u4F53\u4EA4\u4ED8\uFF0C\u62A5\u544A\u91CC\u7167\u65E7\u51FA\u3002',
    parameters: {
      unit: { type: "array", items: PLAN_ITEM_SCHEMA, description: "\u5355\u6D4B\u5404\u6761\uFF08\u8FFD\u52A0\uFF09\u3002\u5FC5\u987B\u5E26\u53EF\u6267\u884C\u4EE3\u7801\u3002" },
      e2e: { type: "array", items: PLAN_ITEM_SCHEMA, description: "\u7AEF\u5230\u7AEF\u5404\u6761\uFF08\u8FFD\u52A0\uFF09\u3002\u5FC5\u987B\u5E26\u53EF\u6267\u884C\u4EE3\u7801\uFF08\u771F\u94FE\u8DEF / \u771F\u8F93\u5165 / \u771F\u65AD\u8A00\uFF09\u3002" },
      replace: { type: "boolean", description: "\u6574\u4EFD\u66FF\u6362\u800C\u4E0D\u662F\u8FFD\u52A0\u3002" }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      await requireRun(store);
      return store.mutate((current) => {
        if (args.replace) current.plan = { unit: [], e2e: [] };
        const added = { unit: [], e2e: [] };
        const bucket = (kind) => kind === "unit" ? current.plan.unit : current.plan.e2e;
        for (const kind of ["unit", "e2e"]) {
          for (const raw of args[kind] ?? []) {
            const title = String(raw.title ?? "").trim();
            const code = String(raw.code ?? "").trim();
            const label = title || "(\u6CA1\u5199\u6807\u9898)";
            if (!title) throw new Error("\u65B9\u6848\u91CC\u6BCF\u4E00\u6761\u90FD\u8981\u6709 title\uFF08\u8FD9\u6761\u6D4B\u4EC0\u4E48\uFF09\u3002");
            if (!code) throw new Error(`\u65B9\u6848\u300C${label}\u300D\u6CA1\u6709\u53EF\u6267\u884C\u7684\u6D4B\u8BD5\u7528\u4F8B\u4EE3\u7801\u3002\u65B9\u6848\u4E0D\u662F\u63CF\u8FF0\u2014\u2014\u628A\u7528\u4F8B\u5199\u51FA\u6765\uFF08\u542B\u65AD\u8A00\uFF09\uFF0C\u5B83\u8981\u80FD\u5199\u8FDB\u4ED3\u5E93\u3001\u80FD\u771F\u8DD1\u8D77\u6765\u3002`);
            const item = {
              id: planItemId(),
              title,
              code,
              ...raw.target?.trim() ? { target: raw.target.trim() } : {},
              ...raw.command?.trim() ? { command: raw.command.trim() } : {}
            };
            added[kind].push(item);
            bucket(kind).push(item);
          }
        }
        pushEvent(current, "report", `\u6D4B\u8BD5\u65B9\u6848\u66F4\u65B0\uFF1A\u5355\u6D4B +${added.unit.length} / \u7AEF\u5230\u7AEF +${added.e2e.length}\uFF08\u73B0\u5728\u5171 ${current.plan.unit.length} / ${current.plan.e2e.length} \u6761\uFF0C\u90FD\u5E26\u53EF\u6267\u884C\u4EE3\u7801\uFF09`);
        return JSON.stringify(
          {
            unit: current.plan.unit.length,
            e2e: current.plan.e2e.length,
            added: [...added.unit, ...added.e2e].map((item) => ({ id: item.id, title: item.title })),
            next: nextActions(current)
          },
          null,
          2
        );
      });
    }
  });
}

// src/pro-tester/tools/report.ts
import { defineTool as defineTool5 } from "@deepseek-ai/dsh-tools";
var writeNow = (file, run3, cwd, generatedAt, previous) => file.write({ run: run3, markdown: renderReport(run3, { generatedAt }), cwd, ...previous === void 0 ? {} : { previous } });
function reportTool(deps) {
  return defineTool5({
    name: "tester_report",
    description: "\u51FA\u62A5\u544A\uFF08\u8FD9\u4E00\u6B65\u540C\u65F6\u628A\u9636\u6BB5\u63A8\u5230\u5B8C\u6210\uFF09\u3002**\u6574\u4EFD\u62A5\u544A\u843D\u8FDB `\u8DEF\u5F84`\uFF0C\u8FD4\u56DE\u503C\u53EA\u6709\u4E00\u6BB5\u56DE\u6267**\uFF08\u8DEF\u5F84 + \u5927\u5C0F + \u5206\u533A\u8BA1\u6570 + \u672A\u6267\u884C\u7684\u65B9\u5411\uFF09\u2014\u2014\u8981\u67D0\u6761\u53D1\u73B0\u7684\u590D\u73B0/\u6839\u56E0/\u8BC1\u636E\u5C31 read \u90A3\u4E2A\u6587\u4EF6\uFF1B\u4EA4\u56DE\u7ED9\u7528\u6237\u7684\u7ED3\u8BBA\u91CC\u5F15\u7528\u8DEF\u5F84\uFF0C\u522B\u628A\u62A5\u544A\u6B63\u6587\u8D34\u8FDB\u5BF9\u8BDD\uFF08\u4E00\u4EFD\u62A5\u544A\u4E09\u4E07\u591A\u4E2A token\uFF0C\u4F1A\u76F4\u63A5\u628A\u4E0A\u4E0B\u6587\u622A\u65AD\uFF09\u3002",
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      const run3 = await requireRun(store);
      const cwd = cwdOf(exec).cwd;
      const writtenAt = run3.reportWrittenAt ?? Date.now();
      let written;
      try {
        written = await writeNow(deps.reportFile, run3, cwd, writtenAt, await deps.reportFile.read({ run: run3, cwd }));
      } catch (error) {
        deps.logWarn?.("tester_report\uFF1A\u62A5\u544A\u6CA1\u80FD\u843D\u76D8", { sessionId: sessionOf(exec), runId: run3.id, error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      await store.mutate((current) => {
        markReported(current, written.path, !written.unchanged, writtenAt);
        if (!written.unchanged) {
          pushEvent(current, "report", `\u751F\u6210\u4E86\u62A5\u544A\uFF1A${written.bytes} \u5B57\u8282 \u2192 ${written.display}`, { path: written.path, bytes: written.bytes, replaced: written.replaced });
        }
      });
      const final = await writeNow(deps.reportFile, store.current() ?? run3, cwd, writtenAt, await deps.reportFile.read({ run: run3, cwd }));
      deps.log("tester_report\uFF1A\u62A5\u544A\u5DF2\u4EA4\u4ED8", { sessionId: sessionOf(exec), runId: run3.id, path: final.path, bytes: final.bytes, unchanged: final.unchanged });
      return formatReportReceipt(store.current() ?? run3, { path: final.display, replaced: !written.unchanged && written.replaced, bytes: final.bytes, unchanged: written.unchanged });
    }
  });
}

// src/pro-tester/tools/run.ts
import { defineTool as defineTool6 } from "@deepseek-ai/dsh-tools";
function runTool(deps) {
  return defineTool6({
    name: "tester_run",
    description: '\u5F00\u4E00\u6B21\u65B0\u7684\u6D4B\u8BD5\uFF08\u6216\u8005\u8BFB\u56DE\u5F53\u524D\u8FD9\u6B21\uFF09\u3002\u7528\u771F\u5B9E\u8DD1\u51FA\u6765\u7684\u8BC1\u636E\u627E\u51FA\u7CFB\u7EDF\u771F\u6B63\u7684\u95EE\u9898\uFF1A\u67B6\u6784\u95EE\u9898\uFF08\u62BD\u8C61\u5206\u5C42\u9519\u8BEF\u6216\u7F3A\u5931\u3001\u8BBE\u8BA1\u6A21\u5F0F\u9519\u8BEF\u3001\u91CD\u590D\u4EE3\u7801\uFF09\u3001\u5B9E\u73B0\u9519\u8BEF\u3001\u6D4B\u8BD5\u7F3A\u53E3\uFF0C\u5E76\u7ED9\u51FA\u7AEF\u5230\u7AEF\u4E0E\u5355\u6D4B\u65B9\u6848\u3002**\u7EAA\u5F8B\uFF1A\u6CA1\u6709\u5B9E\u9645\u6267\u884C\u8FC7\u7684\u7ED3\u8BBA\u53EA\u80FD\u7B97"\u6000\u7591"\uFF0C\u4E0D\u4F1A\u88AB\u8BB0\u6210 bug\u3002** \u5F00\u5B8C\u63A5\u7740\u7528 tester_dispatch \u5E76\u884C\u6D3E\u63A2\u9488\u3002',
    parameters: {
      title: { type: "string", description: "\u8FD9\u6B21\u6D4B\u4EC0\u4E48\uFF0C\u4E00\u53E5\u8BDD\uFF08\u4F8B\uFF1AAgent Mesh \u7684\u6362\u6A21\u578B\u4EA4\u63A5\u94FE\u8DEF\uFF09\u3002\u4E0D\u5E26\u65F6\u6309 targets/description \u63A8\u3002" },
      description: { type: "string", description: "\u4E00\u53E5\u8BDD\u63CF\u8FF0\u8FD9\u6B21\u8981\u6D4B\u4EC0\u4E48\u3002**\u4E24\u79CD\u5165\u53E3\u53EA\u7528\u4E00\u79CD**\uFF1A\u8981\u4E48\u7ED9 targets\uFF08\u6309\u63D0\u4EA4\u8BB0\u5F55\uFF09\uFF0C\u8981\u4E48\u7528\u5B83\uFF08\u6309\u63CF\u8FF0\uFF09\u3002\u90FD\u4E0D\u7ED9 = \u4F60\u81EA\u884C\u5224\u65AD\u8303\u56F4\u3002" },
      targets: {
        type: "array",
        description: "\u6309\u63D0\u4EA4\u8BB0\u5F55\u6D4B\uFF1A\u4ECE tester_targets \u91CC\u9009\u7684\u90A3\u51E0\u9879\u3002",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            repo: { type: "string", description: "\u4ED3\u5E93\u6839\uFF08tester_targets \u8FD4\u56DE\u7684 root\uFF09\u3002" },
            kind: { type: "string", enum: ["uncommitted", "commit", "branch"], description: "\u672A\u63D0\u4EA4\u6539\u52A8 / \u67D0\u6B21\u63D0\u4EA4 / \u67D0\u6761\u5206\u652F\u3002" },
            ref: { type: "string", description: "\u63D0\u4EA4 sha \u6216\u5206\u652F\u540D\uFF1Buncommitted \u4E0D\u7528\u3002" }
          }
        }
      },
      paths: { type: "array", items: { type: "string" }, description: "\u53E6\u5916\u8981\u770B\u7684\u8DEF\u5F84\uFF08\u53EF\u9009\uFF09\u3002" },
      strategies: {
        type: "array",
        items: { type: "string", enum: STRATEGY_IDS },
        description: '\u8FD9\u6B21\u8981\u6267\u884C\u54EA\u4E9B\u5206\u6790\u65B9\u5411\uFF08\u53EF\u9009\uFF1B\u4E0D\u4F20 = \u5168\u90E8\uFF09\u3002\u6536\u7A84\u540E\u62A5\u544A\u4F1A\u628A\u672A\u6267\u884C\u7684\u65B9\u5411\u6807\u6210"\u672A\u6267\u884C"\u3002'
      },
      repo: { type: "string", description: "\u4ED3\u5E93\u6839\uFF08\u63A2\u9488\u5728\u8FD9\u91CC\u8DD1\u547D\u4EE4\uFF09\u3002" },
      claim: { type: "string", description: '\u8981\u9A8C\u8BC1\u7684\u58F0\u79F0\uFF1A\u7CFB\u7EDF**\u8BF4**\u5B83\u505A\u4E86\u4EC0\u4E48\uFF08\u4F8B\uFF1A"\u6362\u4E86\u5EA7\u5E2D\u4F1A\u628A\u4E0A\u4E0B\u6587\u4EA4\u63A5\u8FC7\u53BB"\uFF09\u3002' },
      cwd: { type: "string", description: "\u4ECE\u54EA\u4E2A\u76EE\u5F55\u627E\u4ED3\u5E93\uFF08\u9ED8\u8BA4\u8FD9\u6B21\u8C03\u7528\u6240\u5C5E\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u533A\uFF1B\u53EA\u6709\u60F3\u6D4B\u522B\u5904\u65F6\u624D\u663E\u5F0F\u4F20\uFF09\u3002" },
      reset: { type: "boolean", description: "\u4E22\u6389\u5F53\u524D\u8FD9\u6B21\u3001\u91CD\u65B0\u5F00\u4E00\u4E2A\u3002\u4E0D\u5E26\u5B83\u65F6\u53EA\u662F\u8BFB\u56DE\u5F53\u524D\u8FD9\u6B21\u3002" }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      await store.load();
      const existing = store.current();
      if (existing && !args.reset) {
        return JSON.stringify(
          { existing: { id: existing.id, title: existing.title, phase: existing.phase }, note: "\u5DF2\u7ECF\u6709\u4E00\u6B21\u6D4B\u8BD5\u5728\u8FDB\u884C\u3002\u8981\u7EE7\u7EED\u5B83\u5C31\u76F4\u63A5\u7528 tester_dispatch / tester_finding\uFF1B\u8981\u91CD\u5F00\u8BF7\u5E26 reset: true\u3002" },
          null,
          2
        );
      }
      const description = (args.description ?? "").trim();
      const { cwd, source: cwdSource } = cwdOf(exec, args.cwd);
      const expanded = await expandSelectionInput(args.targets, cwd);
      const { run: run3 } = await startRun(
        { store, log: deps.log },
        {
          cwd,
          targets: expanded,
          paths: args.paths ?? [],
          ...args.title?.trim() ? { title: args.title.trim() } : {},
          ...description ? { description } : {},
          ...args.claim?.trim() ? { claim: args.claim.trim() } : {},
          ...args.repo ? { repo: args.repo } : {},
          ...args.strategies?.length ? { strategies: args.strategies } : {}
        }
      );
      const mode = run3.scope.mode;
      return JSON.stringify(
        {
          runId: run3.id,
          title: run3.title,
          mode,
          cwd: run3.scope.repo,
          cwdSource,
          scope: describeScope(run3.scope),
          ...expanded.length ? {
            targets: expanded.map((target) => ({
              repo: target.name,
              kind: target.kind,
              ...target.ref ? { ref: target.ref } : {},
              label: target.label,
              commits: target.commits.length,
              files: target.files.length,
              ...target.error ? { error: target.error } : {}
            }))
          } : {},
          next: [
            "\u4FA6\u5BDF\uFF1A\u5148\u786E\u8BA4\u771F\u5B9E\u5165\u53E3\u4E0E\u771F\u5B9E\u6570\u636E\u5728\u54EA\uFF08\u8BFB\u4EE3\u7801\u662F\u4E3A\u4E86\u51B3\u5B9A\u8DD1\u4EC0\u4E48\uFF09\u3002",
            "\u5206\u7247\uFF1A\u628A\u8303\u56F4\u6309\u6A21\u5757/\u94FE\u8DEF\u5207\u6210 3\u20138 \u4E2A\u80FD\u72EC\u7ACB\u5B8C\u6210\u7684\u4EFB\u52A1\u3002",
            "\u5E76\u884C\uFF1A\u7528 tester_dispatch \u4E00\u6B21\u628A\u5B83\u4EEC\u653E\u51FA\u53BB\u2014\u2014\u8303\u56F4\u4F1A\u81EA\u52A8\u5E26\u4E0A\uFF08\u9009\u4E2D\u4E86\u63D0\u4EA4\u8BB0\u5F55\u65F6\uFF0C\u63A2\u9488\u62FF\u5230\u7684\u662F\u90A3\u4E9B\u63D0\u4EA4\u4E0E\u6587\u4EF6\uFF09\u3002"
          ]
        },
        null,
        2
      );
    }
  });
}

// src/pro-tester/tools/status.ts
import { defineTool as defineTool7 } from "@deepseek-ai/dsh-tools";
function statusTool(deps) {
  return defineTool7({
    name: "tester_status",
    description: "\u770B\u8FD9\u6B21\u6D4B\u8BD5\u7684\u5F53\u524D\u72B6\u6001\uFF1A\u5904\u5728\u54EA\u4E2A\u9636\u6BB5\u3001\u63A2\u9488\u8DD1\u5230\u54EA\u3001\u6709\u591A\u5C11\u6761\u5DF2\u9A8C\u8BC1/\u4EC5\u9759\u6001\u3001\u4E0B\u4E00\u6B65\u8BE5\u505A\u4EC0\u4E48\u3002",
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const store = deps.storeFor(sessionOf(exec));
      await store.load(true);
      return renderStatus(store.current());
    }
  });
}

// src/pro-tester/tools/strategies.ts
import { defineTool as defineTool8 } from "@deepseek-ai/dsh-tools";
function strategiesTool(_deps) {
  return defineTool8({
    name: "tester_strategies",
    description: '\u5217\u51FA**\u5206\u6790\u65B9\u5411**\uFF08\u6BCF\u4E2A\u65B9\u5411\u7684\u65B9\u6CD5\u8BBA\u4E0E\u5BA2\u89C2\u4E8B\u5B9E\u5DE5\u5177\uFF09\u3002\u65B9\u5411\u662F\u8FD9\u6B21\u6D4B\u8BD5\u7684**\u8986\u76D6\u8303\u56F4**\uFF1A`tester_dispatch` \u9ED8\u8BA4\u628A\u5168\u90E8\u65B9\u5411\u653E\u51FA\u53BB\uFF1B\u8FD9\u4E2A\u5DE5\u5177\u7528\u6765\u770B\u6BCF\u4E2A\u65B9\u5411\u4F1A\u62FF\u5230\u4EC0\u4E48\u4E8B\u5B9E\u3001\u4EE5\u53CA\u5FC5\u8981\u65F6\u89E3\u91CA\u4E3A\u4EC0\u4E48\u6536\u7A84\u3002\u6536\u7A84\u540E\u62A5\u544A\u4F1A\u628A\u672A\u6267\u884C\u7684\u65B9\u5411\u6807\u6210"\u672A\u6267\u884C"\u3002',
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute() {
      return JSON.stringify(
        {
          strategies: strategyList().map((strategy) => ({
            id: strategy.id,
            label: strategy.label,
            whenToUse: strategy.whenToUse,
            facts: strategy.facts
          })),
          howto: 'tester_dispatch\uFF08\u4E0D\u5E26\u53C2\u6570\uFF09= \u5168\u90E8\u65B9\u5411\u5E76\u884C\uFF1B\u53EA\u5728\u8981\u6536\u7A84\u65F6\u624D\u4F20 strategies: ["architecture", "duplication"]\u3002'
        },
        null,
        2
      );
    }
  });
}

// src/pro-tester/tools/targets.ts
import { defineTool as defineTool9 } from "@deepseek-ai/dsh-tools";
function targetsTool(_deps) {
  return defineTool9({
    name: "tester_targets",
    description: '\u5217\u51FA\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u91CC\u7684\u4ED3\u5E93\u4E0E\u53EF\u6D4B\u7684\u63D0\u4EA4\u8BB0\u5F55\uFF1A\u6BCF\u4E2A\u4ED3\u5E93\u7684**\u672A\u63D0\u4EA4\u6539\u52A8**\u3001\u5206\u652F\u3001\u6700\u8FD1\u7684\u63D0\u4EA4\u3002\u7528\u5B83\u6765\u51B3\u5B9A"\u8FD9\u6B21\u6D4B\u54EA\u4E00\u90E8\u5206"\u2014\u2014\u6D4B\u7684\u662F\u8FD8\u6CA1\u63D0\u4EA4\u7684\u6539\u52A8\u3001\u67D0\u6B21\u63D0\u4EA4\u5F15\u5165\u7684\u53D8\u66F4\u3001\u8FD8\u662F\u67D0\u6761\u5206\u652F\u76F8\u5BF9\u57FA\u7EBF\u7684\u5DEE\u5F02\uFF0C\u8FD9\u4E09\u8005\u7684\u91CF\u7EA7\u4E0E\u5F71\u54CD\u9762\u5B8C\u5168\u4E0D\u540C\u3002\u5217\u51FA\u6765\u4E4B\u540E\u518D\u8C03 tester_run \u5E26\u4E0A targets\u3002',
    parameters: {
      cwd: { type: "string", description: "\u4ECE\u54EA\u4E2A\u76EE\u5F55\u627E\uFF08\u9ED8\u8BA4\u8FD9\u6B21\u8C03\u7528\u6240\u5C5E\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u533A\uFF1B\u53EA\u6709\u60F3\u627E\u522B\u5904\u65F6\u624D\u663E\u5F0F\u4F20\uFF09\u3002" }
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { cwd, source } = cwdOf(exec, args.cwd);
      const scan = await scanRepos({ cwd });
      return JSON.stringify(
        {
          cwd: scan.cwd,
          // 这个目录是怎么定下来的：找错目录时，模型与用户第一眼就该看见原因（`session` = 会话工作区，
          // `process` = 没有会话工作区、回落到了宿主进程的目录——那时 `note` 会解释风险）。
          cwdSource: source,
          skipped: scan.skipped,
          ...scan.note ? { note: scan.note } : {},
          repos: scan.repos.map((repo) => ({
            root: repo.root,
            name: repo.name,
            branch: repo.branch,
            ...repo.error ? { error: repo.error } : {},
            uncommitted: repo.uncommitted,
            branches: repo.branches.slice(0, 10),
            commits: repo.commits.slice(0, 15).map((commit) => ({ sha: commit.sha.slice(0, 12), subject: commit.subject, author: commit.author, date: commit.date }))
          })),
          howto: '\u9009\u597D\u540E\u8C03 tester_run\uFF0Ctargets: [{repo: "<root>", kind: "uncommitted"|"commit"|"branch", ref: "<sha \u6216\u5206\u652F\u540D>"}]\u3002'
        },
        null,
        2
      );
    }
  });
}

// src/pro-tester/tools/index.ts
var TOOL_NAMES = ["tester_run", "tester_targets", "tester_strategies", "tester_dispatch", "tester_finding", "tester_plan", "tester_coverage", "tester_status", "tester_report"];
function summarizeArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const summary = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") summary[key] = value.length > 80 ? `${value.slice(0, 80)}\u2026\uFF08${value.length} \u5B57\uFF09` : value;
    else if (typeof value === "number" || typeof value === "boolean") summary[key] = value;
    else if (Array.isArray(value)) {
      const short = value.length <= 8 && value.every((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean");
      summary[key] = short ? value.map((item) => String(item).length > 40 ? `${String(item).slice(0, 40)}\u2026` : item) : `[${value.length} \u9879]`;
    } else if (value && typeof value === "object") summary[key] = "{\u2026}";
  }
  return summary;
}
function traced(tool, deps) {
  const execute = tool.execute.bind(tool);
  return {
    ...tool,
    execute: async (args, exec) => {
      const sessionId = sessionOf(exec);
      deps.log(`${tool.name}\uFF1A\u8C03\u7528`, { sessionId, args: summarizeArgs(args) });
      try {
        return await execute(args, exec);
      } catch (error) {
        deps.log(`${tool.name}\uFF1A\u5931\u8D25`, { sessionId, error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    }
  };
}
function goodTesterTools(deps) {
  return [
    runTool(deps),
    targetsTool(deps),
    strategiesTool(deps),
    dispatchTool(deps),
    findingTool(deps),
    planTool(deps),
    coverageTool(deps),
    statusTool(deps),
    reportTool(deps)
  ].map((tool) => traced(tool, deps));
}

// src/pro-tester/host/notify.ts
import { createUserMessage } from "@deepseek-ai/dsh-llm";

// src/pro-tester/host/agents.ts
import { SessionId } from "@deepseek-ai/dsh-session";

// src/pro-tester/host/services.ts
function readService(ctx, name2) {
  try {
    return ctx.get?.(name2) ?? void 0;
  } catch {
    return void 0;
  }
}
function subagentsOf(ctx) {
  const service = readService(ctx, "subagents");
  return service && typeof service.start === "function" && typeof service.list === "function" ? service : void 0;
}

// src/pro-tester/host/agents.ts
function sessionCwdOf(agent) {
  const cwd = agent?.session?.header?.cwd;
  return typeof cwd === "string" && cwd.trim() ? cwd.trim() : void 0;
}
function agentsOf(ctx) {
  const agents = readService(ctx, "agents");
  return agents?.get ? agents : void 0;
}
function liveAgentFor(ctx, sessionId, options = {}) {
  const agents = agentsOf(ctx);
  if (!agents) return void 0;
  const exact = sessionId ? agents.get(SessionId(sessionId)) : void 0;
  if (exact || !options.guessSoleRoot) return exact;
  const roots = agents.roots?.();
  return roots?.length === 1 ? roots[0] : void 0;
}
function panelAgentSeams(ctx) {
  const agentOf = (sessionId) => liveAgentFor(ctx, sessionId);
  return { resolveParent: agentOf, sessionCwd: (sessionId) => sessionCwdOf(agentOf(sessionId)) };
}

// src/pro-tester/host/notify.ts
function notifyMainSession(ctx, sessionId, text2) {
  if (!agentsOf(ctx)) return { ok: false, reason: "\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u6709 agents \u670D\u52A1\uFF1A\u65E0\u6CD5\u628A\u6E05\u5355\u6295\u8FDB\u4E3B\u5BF9\u8BDD\u3002" };
  const target = liveAgentFor(ctx, sessionId, { guessSoleRoot: true });
  if (!target) return { ok: false, reason: "\u4E3B\u5BF9\u8BDD\u4E0D\u5728\u5185\u5B58\u91CC\uFF1A\u5148\u6253\u5F00\u8981\u4FEE\u590D\u7684\u90A3\u4E2A\u4F1A\u8BDD\uFF0C\u518D\u4ECE\u5B83\u7684\u9762\u677F\u4E0A\u70B9\u3002" };
  const message2 = createUserMessage({
    content: [{ type: "text", text: text2 }],
    // **用户消息**：按钮是用户按的，模型要把它当成一条"让我开始干活"的输入（见文件头）。
    source: { kind: "user" }
  });
  try {
    if (target.followup) {
      target.followup(message2);
      return { ok: true, woke: true };
    }
    if (target.send) {
      target.send(message2, "next-turn", true);
      return { ok: true, woke: true };
    }
    if (target.inject) {
      target.inject(message2);
      return { ok: true, woke: false };
    }
  } catch (error) {
    return { ok: false, reason: `\u6295\u9012\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: false, reason: "\u8FD9\u4E2A\u4F1A\u8BDD\u7684 agent \u4E0A\u6CA1\u6709\u53EF\u7528\u7684\u6295\u9012\u53E3\uFF08followup / send / inject\uFF09\u2014\u2014\u5BBF\u4E3B\u7248\u672C\u5BF9\u4E0D\u4E0A\u3002" };
}

// src/pro-tester/dispatch/run-case.ts
var CASE_TIMEOUT_MS = 12e4;
function findingOf2(run3, id) {
  return run3.findings.find((finding) => finding.id === id);
}
async function runFindingCase(store, runId, findingId, deps) {
  const { io, log, timeoutMs = CASE_TIMEOUT_MS } = deps;
  const line = (message2, data) => log?.(message2, { runId, finding: findingId, ...data });
  await store.load();
  const run0 = store.current();
  if (!run0 || run0.id !== runId) {
    line("\u8DD1\u7528\u4F8B\uFF1A\u62D2\u7EDD\uFF08\u8FD9\u6B21\u6D4B\u8BD5\u5DF2\u7ECF\u4E0D\u5728\u5F53\u524D\u90A3\u4EFD run \u91CC\u4E86\uFF09");
    return { ok: false, reason: "\u8FD9\u6B21\u6D4B\u8BD5\u5DF2\u7ECF\u4E0D\u5728\u5F53\u524D\u90A3\u4EFD run \u91CC\u4E86\uFF08\u88AB\u91CD\u5F00\u6216\u6E05\u7A7A\uFF09\u3002" };
  }
  const finding = findingOf2(run0, findingId);
  if (!finding) {
    line("\u8DD1\u7528\u4F8B\uFF1A\u62D2\u7EDD\uFF08\u627E\u4E0D\u5230\u8FD9\u6761\u53D1\u73B0\uFF09");
    return { ok: false, reason: `\u627E\u4E0D\u5230\u8FD9\u6761\u53D1\u73B0\uFF1A${findingId}` };
  }
  const item = caseOf(finding);
  if (!item || !isRunnable(item)) {
    line("\u8DD1\u7528\u4F8B\uFF1A\u62D2\u7EDD\uFF08\u8FD9\u6761\u53D1\u73B0\u6CA1\u6709\u53EF\u6267\u884C\u7528\u4F8B\uFF09");
    return { ok: false, reason: "\u8FD9\u6761\u53D1\u73B0\u6CA1\u6709\u53EF\u6267\u884C\u7684\u7528\u4F8B\uFF08\u53EA\u6709\u4E00\u53E5\u8BDD\u7684\u63CF\u8FF0\uFF09\u2014\u2014\u5148\u8BA9\u5B83\u628A\u7528\u4F8B\u4EE3\u7801\u5199\u51FA\u6765\uFF08tester_finding \u7684 case\uFF09\u3002" };
  }
  const repo = run0.scope.repo ?? process.cwd();
  const target = item.target?.trim() || `${CASE_DIR}/${findingId}.test.mjs`;
  const file = io.isAbsolute(target) ? target : io.resolve(repo, target);
  const relativeFile = io.relative(repo, file);
  const quoted = JSON.stringify(relativeFile);
  const command = item.command?.trim() || (/\.[cm]?tsx?$/.test(relativeFile) ? `node --import tsx --test ${quoted}` : `node --test ${quoted}`);
  line("\u8DD1\u7528\u4F8B\uFF1A\u5F00\u59CB", { command, cwd: repo, file: relativeFile });
  try {
    await io.mkdir(io.dirname(file));
    await io.write(file, item.code);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line("\u8DD1\u7528\u4F8B\uFF1A\u7528\u4F8B\u4EE3\u7801\u6CA1\u80FD\u843D\u76D8", { file, error: reason });
    return { ok: false, reason: `\u7528\u4F8B\u4EE3\u7801\u6CA1\u80FD\u843D\u8FDB ${file}\uFF1A${reason}` };
  }
  const startedAt = Date.now();
  const runResult = await io.run(command, repo, { timeoutMs });
  const ms = Date.now() - startedAt;
  const outcome = outcomeOfRun(runResult);
  const reproduced = outcome === "caught";
  const output = runResult.timedOut ? `\uFF08${Math.round(timeoutMs / 1e3)} \u79D2\u8D85\u65F6\uFF1A\u547D\u4EE4\u8FDE\u540C\u6574\u7EC4\u5B50\u8FDB\u7A0B\u88AB\u7EC8\u6B62\uFF0C\u4E0B\u9762\u662F\u7EC8\u6B62\u524D\u7684\u8F93\u51FA\uFF09
${runResult.output}` : runResult.output;
  line("\u8DD1\u7528\u4F8B\uFF1A\u7ED3\u675F", { command, exitCode: runResult.exitCode, outcome, ms, reproduced, ...runResult.timedOut ? { timedOut: true } : {} });
  const written = await store.mutate((current) => {
    if (current.id !== runId) return { swapped: true };
    const evidence = recordEvidence(current, { command: `cd ${JSON.stringify(repo)} && ${command}`, output, exitCode: runResult.exitCode, source: `case:${findingId}`, cwd: repo });
    const live = findingOf2(current, findingId);
    let level;
    if (live) {
      live.case = { ...live.case, code: item.code, run: { at: Date.now(), exitCode: runResult.exitCode, evidenceId: evidence.id, command, outcome } };
      if (!live.evidenceIds.includes(evidence.id)) live.evidenceIds.push(evidence.id);
      if (reproduced && live.evidenceLevel === "static") live.evidenceLevel = "verified";
      level = live.evidenceLevel;
    }
    pushEvent(
      current,
      "report",
      `\u53D1\u73B0\u300C${(live?.title ?? finding.title).slice(0, 40)}\u300D\u7684\u7528\u4F8B\u8DD1\u4E86\u4E00\u6B21\uFF1A${caseOutcomeLabel(outcome)}\uFF08exit ${runResult.exitCode}\uFF09\u2014\u2014 ${caseOutcomeNote(outcome)}`,
      {
        finding: findingId,
        exitCode: runResult.exitCode,
        outcome,
        ...runResult.timedOut ? { timedOut: true } : {},
        ...level ? { evidenceLevel: level } : {},
        evidence: evidence.id
      }
    );
    return { evidenceId: evidence.id, evidenceLevel: level };
  });
  if ("swapped" in written) {
    line("\u8DD1\u7528\u4F8B\uFF1A\u8DD1\u5B8C\u4E86\uFF0C\u4F46 run \u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF08\u7ED3\u8BBA\u6CA1\u843D\u4E0A\uFF09", { command, exitCode: runResult.exitCode, outcome });
    return { ok: false, reason: "\u8FD9\u6761\u7528\u4F8B\u8DD1\u5B8C\u4E86\uFF0C\u4F46\u8FD9\u6B21\u6D4B\u8BD5\u5DF2\u7ECF\u88AB\u91CD\u5F00\u6216\u6E05\u7A7A\u2014\u2014\u7ED3\u8BBA\u6CA1\u80FD\u8BB0\u4E0A\uFF08\u6362\u4E00\u4EFD run \u518D\u8DD1\u4E00\u6B21\uFF09\u3002", exitCode: runResult.exitCode, command, file, outcome };
  }
  return {
    ok: true,
    exitCode: runResult.exitCode,
    command,
    file,
    evidenceId: written.evidenceId,
    output,
    reply: clipOutput(output).text,
    outcome,
    ...runResult.timedOut ? { timedOut: true } : {},
    reproduced,
    ...written.evidenceLevel ? { evidenceLevel: written.evidenceLevel } : {}
  };
}

// src/pro-tester/host/case-io.ts
import { spawn } from "node:child_process";
import { mkdir as mkdir2, writeFile as writeFile3 } from "node:fs/promises";
import { dirname as dirname8, isAbsolute, relative as relative4, resolve as resolve6 } from "node:path";
var MAX_BUFFER = 4 * 1024 * 1024;
var KILL_GRACE_MS = 3e3;
function childEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_TEST/.test(key)));
}
function signalGroup(child, signal) {
  const pid = child.pid;
  if (typeof pid === "number" && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
    }
  }
  try {
    child.kill(signal);
  } catch {
  }
}
function runCommand(command, cwd, timeoutMs) {
  return new Promise((settle) => {
    let output = "";
    let overflowed = false;
    let timedOut = false;
    let settled = false;
    const child = spawn("bash", ["-lc", command], { cwd, env: childEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const collect = (chunk) => {
      if (output.length >= MAX_BUFFER) {
        overflowed = true;
        return;
      }
      output += chunk.toString("utf8");
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(child, "SIGTERM");
      const hard = setTimeout(() => signalGroup(child, "SIGKILL"), KILL_GRACE_MS);
      hard.unref?.();
    }, timeoutMs);
    const done2 = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle(result);
    };
    child.on("error", (error) => {
      done2({ exitCode: 127, output: `${output}${output ? "\n" : ""}${error.message}`, timedOut: false, started: false });
    });
    child.on("close", (code, signal) => {
      const exitCode = timedOut ? 124 : typeof code === "number" ? code : signal ? 1 : 1;
      const tail = output.trim();
      const note = timedOut ? "" : overflowed ? "\n\uFF08\u8F93\u51FA\u8D85\u8FC7 4MB\uFF0C\u540E\u9762\u88AB\u622A\u65AD\u4E86\uFF09" : "";
      done2({
        exitCode,
        output: `${tail || (signal ? `\uFF08\u88AB ${signal} \u7ED3\u675F\uFF0C\u6CA1\u6709\u4EFB\u4F55\u8F93\u51FA\uFF09` : "(\u6CA1\u6709\u8F93\u51FA)")}${note}`,
        timedOut,
        // shell 自己的两个约定：126 = 不可执行、127 = 命令不存在——都不是"被测代码有问题"。
        started: exitCode !== 126 && exitCode !== 127
      });
    });
  });
}
var caseIo = {
  // 路径算术（node:path）留在这个边缘适配器里：dispatch 层不许 import `node:`。
  resolve: (repo, target) => resolve6(repo, target),
  relative: (repo, file) => relative4(repo, file),
  dirname: (file) => dirname8(file),
  isAbsolute: (target) => isAbsolute(target),
  async mkdir(dir) {
    await mkdir2(dir, { recursive: true });
  },
  async write(file, code) {
    await writeFile3(file, code, "utf8");
  },
  run: (command, cwd, options) => runCommand(command, cwd, options.timeoutMs)
};

// src/pro-tester/host/report-io.ts
import { existsSync as existsSync8, readFileSync as readFileSync5 } from "node:fs";
import { mkdir as mkdir3, writeFile as writeFile4 } from "node:fs/promises";
import { dirname as dirname9, relative as relative5, resolve as resolve7, sep as sep3 } from "node:path";

// src/pro-tester/domain/report-file.ts
var REPORT_DIR = ".pro-tester/reports";
function reportPathOf(scopeRepo, runId) {
  const root = scopeRepo?.trim().replace(/\/+$/, "");
  const file = `${REPORT_DIR}/${runId.replace(/[^A-Za-z0-9._-]/g, "_")}.md`;
  if (!root || root === ".") return file;
  return `${root}/${file}`;
}

// src/pro-tester/host/report-io.ts
function reportDirOf(run3, cwd) {
  const repo = run3.scope.repo?.trim();
  return resolve7(repo ? repo : cwd);
}
function displayPathOf(file, cwd) {
  const rel = relative5(resolve7(cwd), file);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep3}`)) return file;
  return rel;
}
function fileOf(run3, cwd) {
  return resolve7(reportDirOf(run3, cwd), reportPathOf(void 0, run3.id));
}
async function write(input) {
  const file = fileOf(input.run, input.cwd);
  const display = displayPathOf(file, input.cwd);
  const bytes = Buffer.byteLength(input.markdown, "utf8");
  const existed = existsSync8(file);
  if (input.previous === input.markdown) return { path: file, display, replaced: false, bytes, unchanged: true };
  try {
    await mkdir3(dirname9(file), { recursive: true });
    await writeFile4(file, input.markdown, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`\u62A5\u544A\u6CA1\u80FD\u843D\u76D8\uFF1A\u5199 ${display} \u5931\u8D25\uFF08${reason}\uFF09\u3002${REPORT_DIR}/ \u4E0D\u53EF\u5199\uFF08\u6216\u8303\u56F4\u6839\u4E0D\u5B58\u5728\uFF09\u65F6\u5148\u4FEE\u597D\u5B83\uFF0C\u518D\u51FA\u4E00\u6B21\u62A5\u544A\u3002`);
  }
  return { path: file, display, replaced: existed, bytes, unchanged: false };
}
async function read(input) {
  try {
    return readFileSync5(fileOf(input.run, input.cwd), "utf8");
  } catch {
    return void 0;
  }
}
var reportFileIo = { write, read };

// src/pro-tester/analysis/web-scripts.ts
import { existsSync as existsSync9 } from "node:fs";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/pro-tester/method/freshness.ts
function webCheckRecipe(scripts) {
  const lines2 = ["**\u5148\u770B\u4F60\u624B\u8FB9\u6709\u6CA1\u6709 `web_search` / `web_fetch` \u8FD9\u7C7B\u8054\u7F51\u5DE5\u5177**\uFF1B\u6709\u5C31\u76F4\u63A5\u7528\u3002"];
  const missing = [];
  if (scripts.search || scripts.read) {
    lines2.push("\u6CA1\u6709\u5C31\u7528\u63D2\u4EF6\u81EA\u5E26\u7684\u68C0\u7D22\u811A\u672C\uFF08\u4F60\u6709 bash\uFF0C\u76F4\u63A5\u8DD1\uFF1B`--count` \u9ED8\u8BA4 5\uFF0C\u522B\u628A\u4E0A\u4E0B\u6587\u585E\u6EE1\uFF09\uFF1A");
    if (scripts.search) {
      lines2.push(
        `- \u68C0\u7D22\uFF1A\`bash "${scripts.search.path}" "\u67E5\u8BE2\u8BCD" --count 5\`\uFF08\u5F15\u64CE \`--engine Generic|LiteAdvanced|GenericAdvanced|Deep\`\uFF0C\u65F6\u95F4\u8FC7\u6EE4 \`--timeRange OneDay|OneWeek|OneMonth|OneYear\`\uFF09`
      );
    } else {
      missing.push("\u68C0\u7D22\u811A\u672C");
    }
    if (scripts.read) {
      lines2.push(`- \u8BFB\u6574\u9875\uFF08\u68C0\u7D22\u7ED3\u679C\u53EA\u6709\u6458\u8981\u65F6\u7528\uFF09\uFF1A\`bash "${scripts.read.path}" "<url>"\``);
    } else {
      missing.push("\u8BFB\u9875\u811A\u672C");
    }
    lines2.push(
      "\u811A\u672C\u8D70\u7684\u662F\u963F\u91CC\u4E91 IQS\uFF1A**\u53EA\u53D1\u6280\u672F\u95EE\u9898**\uFF08\u4F8B\u5982 `node --import tsx \u4E0E --require tsx \u7684\u533A\u522B`\uFF09\uFF0C\u4E0D\u8981\u8D34\u4ED3\u5E93\u91CC\u7684\u4EE3\u7801\u3001\u5BC6\u94A5\u3001\u5185\u90E8\u547D\u540D\u3002",
      '**\u547D\u4EE4\u8981\u9010\u5B57\u7C98\u8D34**\uFF08\u5B8C\u6574\u8DEF\u5F84 + \u53C2\u6570\uFF0C\u4E0D\u8BB8 `\u2026`/`<\u5305\u540D>`/\u4E2D\u6587\u8F6C\u8FF0\uFF09\uFF1A\u7F29\u5199\u7684\u547D\u4EE4\u522B\u4EBA\u8DD1\u4E0D\u8D77\u6765\uFF0C\u62A5\u544A\u91CC\u4F1A\u88AB\u6807\u6210"\u4E0D\u53EF\u590D\u8DD1"\u3002',
      '\u811A\u672C\u5728 `commandsRun` \u91CC\u662F\u4E00\u6761**\u771F\u8DD1\u8FC7\u7684\u547D\u4EE4**\u2014\u2014\u628A\u5B83\u7684\u8F93\u51FA\u3001\u7ED3\u8BBA\u4E0E\u6765\u6E90\u4E00\u8D77\u5199\u8FDB\u53D1\u73B0\uFF0C\u62A5\u544A\u7684\u8BC1\u636E\u9644\u5F55\u91CC\u56E0\u6B64\u770B\u5F97\u5230"\u8FD9\u53E5\u8BDD\u7684\u4F9D\u636E\u662F\u54EA\u6B21\u68C0\u7D22"\u3002'
    );
    if (missing.length) lines2.push(`\uFF08\u5BBF\u4E3B\u5728\u8FD9\u53F0\u673A\u5668\u4E0A\u6CA1\u6709\u627E\u5230\uFF1A${missing.join("\u3001")}\uFF1B\u7F3A\u54EA\u4E00\u6B65\u5C31\u5982\u5B9E\u8BF4\u7F3A\u54EA\u4E00\u6B65\u3002\uFF09`);
  } else {
    lines2.push(
      '**\u5BBF\u4E3B\u5728\u5206\u6D3E\u65F6\u65E2\u6CA1\u627E\u5230 web \u5DE5\u5177\u3001\u4E5F\u6CA1\u627E\u5230\u68C0\u7D22\u811A\u672C**\u2014\u2014\u90A3\u5C31\u5982\u5B9E\u5199"\u672C\u673A\u6CA1\u6709\u53EF\u7528\u7684\u8054\u7F51\u5DE5\u5177\uFF0C\u672A\u6838\u5BF9"\uFF0C\u6309\u7B2C\u4E00\u6027\u539F\u7406\u8BBA\u8BC1\uFF08\u590D\u6742\u5EA6\u3001IO \u6B21\u6570\u3001\u5185\u5B58\u5360\u7528\uFF09\uFF0C\u4E0D\u8981\u7F16"\u4E1A\u754C\u5171\u8BC6"\u3002'
    );
  }
  lines2.push('\u68C0\u7D22\u5931\u8D25\uFF08\u6CA1\u7F51\u3001\u989D\u5EA6\u7528\u5149\u3001\u811A\u672C\u4E0D\u5728\uFF09\u4E5F\u8981\u5982\u5B9E\u5199\uFF1A**"\u672A\u6838\u5BF9"\u662F\u7ED3\u8BBA\u7684\u4E00\u90E8\u5206\uFF0C\u4E0D\u4E22\u4EBA\uFF1B\u7F16\u4E00\u6761\u6765\u6E90\u624D\u662F\u4E8B\u6545\u3002**');
  return lines2.join("\n");
}

// src/pro-tester/analysis/web-scripts.ts
var WEB_SEARCH_ENV = "DSH_PRO_TESTER_WEB_SEARCH";
var WEB_READ_ENV = "DSH_PRO_TESTER_WEB_READ";
var BUNDLED = {
  search: "skills/web-info-search/search.sh",
  read: "skills/web-info-search/readpage.sh"
};
var BUNDLED_PREFIXES = ["../", "../../../"];
var webRecipeNow = () => webCheckRecipe(resolveWebScripts());
function resolveWebScripts(input = {}) {
  const env = input.env ?? process.env;
  const exists = input.exists ?? existsSync9;
  const moduleUrl = input.moduleUrl ?? import.meta.url;
  const pick = (envName, bundled) => {
    const fromEnv = env[envName]?.trim();
    if (fromEnv) return { path: fromEnv, source: "env" };
    for (const prefix of BUNDLED_PREFIXES) {
      const candidate = fileURLToPath2(new URL(`${prefix}${bundled}`, moduleUrl));
      if (exists(candidate)) return { path: candidate, source: "bundled" };
    }
    return void 0;
  };
  return { search: pick(WEB_SEARCH_ENV, BUNDLED.search), read: pick(WEB_READ_ENV, BUNDLED.read) };
}

// src/pro-tester/analysis/json-contract.ts
import { existsSync as existsSync10 } from "node:fs";
import { fileURLToPath as fileURLToPath3 } from "node:url";
var BUNDLED2 = {
  validator: "skills/json-contract/validate.mjs",
  probe: "skills/json-contract/probe.result.schema.json",
  check: "skills/json-contract/check.result.schema.json"
};
var BUNDLED_PREFIXES2 = ["../", "../../../"];
function resolveContractAssets(input = {}) {
  const exists = input.exists ?? existsSync10;
  const moduleUrl = input.moduleUrl ?? import.meta.url;
  const pick = (relative6) => {
    for (const prefix of BUNDLED_PREFIXES2) {
      const candidate = fileURLToPath3(new URL(`${prefix}${relative6}`, moduleUrl));
      if (exists(candidate)) return candidate;
    }
    return void 0;
  };
  const validator = pick(BUNDLED2.validator);
  const probeSchema = pick(BUNDLED2.probe);
  const checkSchema = pick(BUNDLED2.check);
  return validator && probeSchema && checkSchema ? { validator, probeSchema, checkSchema } : void 0;
}
function schemaFor(assets, kind) {
  return kind === "check" ? assets.checkSchema : assets.probeSchema;
}
function contractRecipeNow(input) {
  const assets = resolveContractAssets();
  return contractCheckRecipe(assets ? { ...input, validator: assets.validator, schema: schemaFor(assets, input.kind) } : input);
}

// src/pro-tester/host/finding-cases.ts
async function registerFindingCases(run3, findingIds) {
  const report = { added: [], updated: [], errors: [] };
  const repo = run3.scope.repo;
  if (!repo || !findingIds.length) return report;
  const wanted = run3.findings.filter((finding) => findingIds.includes(finding.id) && finding.case?.code.trim());
  if (!wanted.length) return report;
  try {
    const { state } = await loadGovernance(repo);
    for (const finding of wanted) {
      const id = `case_${finding.id}`;
      const target = `${GOVERNANCE_DIR}/${finding.id}.test.mjs`;
      const command = finding.case?.command ?? `node --test ${target}`;
      const purpose = `\u76EF\u4F4F\u8FD9\u6761\u53D1\u73B0\uFF1A${finding.title}`;
      const existing = state.cases.find((item) => item.id === id);
      if (existing) {
        if (existing.purpose === purpose && existing.command === command) continue;
        existing.purpose = purpose;
        existing.command = command;
        report.updated.push(id);
        continue;
      }
      state.cases.push({
        id,
        kind: "e2e",
        purpose,
        code: "",
        target,
        command,
        status: "new",
        note: `\u63A2\u9488\u4EA7\u51FA\uFF08\u53D1\u73B0 ${finding.id}\uFF09\uFF1B\u6CBB\u7406\u8981\u51B3\u5B9A\uFF1A\u6536\u517B\u8FDB cases/ \u8FD8\u662F\u6DD8\u6C70`,
        at: Date.now()
      });
      report.added.push(id);
    }
    await saveGovernance(state);
  } catch (error) {
    report.errors.push(error instanceof Error ? error.message : String(error));
  }
  return report;
}

// src/pro-tester/host/run-control.ts
var sessions = /* @__PURE__ */ new Map();
var controlOf = (sessionId) => {
  const key = sessionId ?? "__no-session__";
  const known = sessions.get(key);
  if (known) return known;
  const fresh = { controller: new AbortController(), children: /* @__PURE__ */ new Set() };
  sessions.set(key, fresh);
  return fresh;
};
function signalFor(sessionId) {
  return controlOf(sessionId).controller.signal;
}
function trackChild(sessionId, child) {
  const control = controlOf(sessionId);
  control.children.add(child);
  return () => void control.children.delete(child);
}
async function stopSession(sessionId) {
  const key = sessionId ?? "__no-session__";
  const control = controlOf(key);
  const children = [...control.children];
  control.controller.abort();
  const errors = [];
  await Promise.all(
    children.map(async (child) => {
      try {
        await child.dispose();
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    })
  );
  sessions.set(key, { controller: new AbortController(), children: /* @__PURE__ */ new Set() });
  return { children: children.length, errors };
}

// src/pro-tester/host/temp-clean.ts
import { existsSync as existsSync11, readdirSync as readdirSync5, rmSync as rmSync2, statSync as statSync5 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join9 } from "node:path";
function sizeOf(path) {
  let total = 0;
  try {
    const stat = statSync5(path);
    if (!stat.isDirectory()) return stat.size;
    for (const entry of readdirSync5(path)) total += sizeOf(join9(path, entry));
  } catch {
    return total;
  }
  return total;
}
function sessionsRoot() {
  const home = process.env.DSH_HOME ?? join9(homedir2(), ".dsh");
  return join9(home, "sessions");
}
function probeSessionDir(id) {
  const root = sessionsRoot();
  if (!existsSync11(root)) return void 0;
  for (const workspace of readdirSync5(root)) {
    const candidate = join9(root, workspace, id);
    if (existsSync11(candidate)) return candidate;
  }
  return void 0;
}
function remove(path, report, label = path) {
  let bytes = 0;
  try {
    bytes = sizeOf(path);
    rmSync2(path, { recursive: true, force: true });
    report.removed.push(label);
    report.bytes += bytes;
    return true;
  } catch (error) {
    report.errors.push({ path: label, reason: error instanceof Error ? error.message : String(error) });
    return false;
  }
}
function cleanTempFiles(request, report) {
  if (!request.scopeRepo) {
    report.skipped.push("\u6CA1\u7ED9\u8303\u56F4\u6839\uFF0C\u6587\u4EF6\u6CA1\u6E05\uFF08\u4E0D\u77E5\u9053\u5F80\u54EA\u513F\u627E\uFF09");
    return;
  }
  const root = join9(request.scopeRepo, TEMP_DIR);
  if (!existsSync11(root)) return;
  const results = join9(root, "results", request.runId);
  if (existsSync11(results)) remove(results, report, `${TEMP_DIR}/results/${request.runId}`);
  if (request.caseFiles !== false) {
    for (const entry of readdirSync5(root)) {
      if (!entry.endsWith(".test.mjs")) continue;
      remove(join9(root, entry), report, `${TEMP_DIR}/${entry}`);
    }
  }
  for (const dir of [join9(root, "results"), root]) {
    try {
      if (existsSync11(dir) && readdirSync5(dir).length === 0) rmSync2(dir, { recursive: true, force: true });
    } catch {
    }
  }
}
function cleanProbeSessions(request, report) {
  for (const id of request.probeSessionIds ?? []) {
    if (!id) continue;
    const dir = probeSessionDir(id);
    if (!dir) {
      report.skipped.push(`\u63A2\u9488\u4F1A\u8BDD ${id}\uFF1A\u78C1\u76D8\u4E0A\u6CA1\u6709\u8BB0\u5F55\uFF08\u53EF\u80FD\u5DF2\u7ECF\u6E05\u8FC7\uFF09`);
      continue;
    }
    if (remove(dir, report, `sessions/${id}`)) report.removedSessions.push(id);
  }
}
async function cleanupProbeArtifacts(request) {
  const report = { removed: [], removedSessions: [], bytes: 0, errors: [], skipped: [] };
  const keepTemp = process.env.DSH_PRO_TESTER_KEEP_TEMP === "1";
  const keepSessions = process.env.DSH_PRO_TESTER_KEEP_PROBE_SESSIONS === "1";
  if (keepTemp) report.skipped.push("DSH_PRO_TESTER_KEEP_TEMP=1\uFF1A\u4E2D\u95F4\u6587\u4EF6\u6309\u4F60\u8BF4\u7684\u7559\u7740");
  else cleanTempFiles(request, report);
  if (keepSessions) report.skipped.push("DSH_PRO_TESTER_KEEP_PROBE_SESSIONS=1\uFF1A\u63A2\u9488\u4F1A\u8BDD\u8BB0\u5F55\u6309\u4F60\u8BF4\u7684\u7559\u7740");
  else cleanProbeSessions(request, report);
  return report;
}

// src/pro-tester/host/install.ts
function install(ctx) {
  const stores = new RunStores({ log: (message2, data) => diag.info("store", message2, data) });
  const subagents = () => subagentsOf(ctx);
  const availability = parallelism(subagents());
  diag.info("load", "\u5E76\u884C\u80FD\u529B", { available: availability.available, providers: availability.providers, ...availability.reason ? { reason: availability.reason } : {} });
  void (async () => {
    let cleanedTotal = 0;
    for (const path of stores.paths()) {
      try {
        const cleaned = await new RunStore(path, { log: (message2, data) => diag.info("store", message2, data) }).cleanLeftovers((run3) => {
          const orphans = settleOrphans(run3);
          if (orphans) pushEvent(run3, "note", `\u5BBF\u4E3B\u91CD\u542F\uFF1A${orphans} \u4E2A\u63A2\u9488\u6CA1\u6709\u8DD1\u5B8C\uFF0C\u5DF2\u5982\u5B9E\u6807\u6210\u5931\u8D25\uFF08\u53EF\u4EE5\u91CD\u8DD1\u90A3\u4E9B\u65B9\u5411\uFF09`, { orphans });
          return orphans;
        });
        cleanedTotal += cleaned;
      } catch (error) {
        diag.warn("load", "\u6E05\u7406\u9057\u7559\u63A2\u9488\u5931\u8D25\uFF08\u8FD9\u4E00\u4E2A\u6587\u4EF6\uFF0C\u4E0D\u5F71\u54CD\u5176\u4F59\uFF09", { path, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (cleanedTotal) diag.warn("load", "\u6E05\u7406\u4E86\u4E0A\u4E00\u8FDB\u7A0B\u9057\u7559\u7684\u63A2\u9488", { orphans: cleanedTotal });
  })();
  const skills = readService(ctx, "skills");
  if (skills?.register) {
    ctx.effect(
      () => skills.register?.({
        name: "pro-tester",
        description: '\u628A"\u505A\u4E00\u4E2A\u4F18\u79C0\u7684\u6D4B\u8BD5\u5F00\u53D1\u5DE5\u7A0B\u5E08"\u53D8\u6210\u53EF\u6267\u884C\u7684\u6D41\u7A0B\uFF1A\u7528\u771F\u5B9E\u8DD1\u8FC7\u7684\u8BC1\u636E\u627E\u51FA\u67B6\u6784\u95EE\u9898\uFF08\u62BD\u8C61\u5206\u5C42/\u8BBE\u8BA1\u6A21\u5F0F/\u91CD\u590D\u4EE3\u7801\uFF09\u3001\u5B9E\u73B0\u9519\u8BEF\u3001\u6D4B\u8BD5\u7F3A\u53E3\u3001\u53EF\u8FD0\u7EF4\u6027\u4E0E\u6027\u80FD\u635F\u8017\uFF08\u542B\u9488\u5BF9\u6027\u8054\u7F51\u6838\u5BF9\u6700\u4F73\u5B9E\u8DF5\uFF09\uFF0C\u4EA7\u51FA\u53EF\u590D\u73B0\u7684 bug \u5217\u8868\u4E0E\u7AEF\u5230\u7AEF+\u5355\u6D4B\u65B9\u6848\u3002',
        whenToUse: '\u5F53\u7528\u6237\u8981\u6C42 review\u3001\u6D4B\u8BD5\u3001\u627E bug\u3001\u8BC4\u4F30\u8D28\u91CF\u3001\u6216\u95EE"\u8FD9\u91CC\u6709\u4EC0\u4E48\u95EE\u9898"\u65F6\uFF1B\u4EE5\u53CA\u5728\u505A\u5B8C\u4E00\u4E2A\u529F\u80FD\u4E4B\u540E\u8981\u9A8C\u6536\u65F6\u3002\u914D\u5408 tester_* \u5DE5\u5177\u4F7F\u7528\u3002',
        content: SKILL_BODY,
        source: "runtime"
      }),
      "pro-tester: unregister the methodology skill"
    );
    diag.info("load", "skill \u5DF2\u6CE8\u518C", { name: "pro-tester" });
  } else {
    diag.warn("load", "\u8FD9\u53F0\u5BBF\u4E3B\u6CA1\u6709 skills \u670D\u52A1\uFF1A\u65B9\u6CD5\u8BBA\u53EA\u4EE5\u5DE5\u5177\u63CF\u8FF0\u4E0E\u5B50\u4EE3\u7406\u63D0\u793A\u8BCD\u7684\u5F62\u5F0F\u751F\u6548");
  }
  const toolDeps = {
    storeFor: (sessionId) => stores.for(sessionId),
    subagents,
    webRecipe: webRecipeNow,
    contractRecipe: contractRecipeNow,
    reportFile: reportFileIo,
    log: (message2, data) => diag.info("tool", message2, data),
    logWarn: (message2, data) => diag.warn("tool", message2, data)
  };
  for (const tool of goodTesterTools(toolDeps)) ctx.tools.register(tool);
  diag.info("load", "\u5DE5\u5177\u5DF2\u6CE8\u518C", { tools: [...TOOL_NAMES] });
  installRpcChannel({
    ctx,
    channel: "/pro-tester",
    label: "pro-tester",
    log: diag,
    scopedToServices,
    onFailure: (reason) => ctx.logger?.error?.(`[pro-tester] RPC \u901A\u9053\u6CE8\u518C\u5931\u8D25\uFF0C\u9762\u677F\u4E0D\u53EF\u7528\uFF1A${reason}`),
    dispatch: async (endpoint, payload) => {
      const started = Date.now();
      const reply = await handlePanelEndpoint(endpoint, payload, {
        storeFor: (sessionId) => stores.for(sessionId),
        subagents: subagents(),
        webRecipe: webRecipeNow,
        contractRecipe: contractRecipeNow,
        cleanup: cleanupProbeArtifacts,
        registerCases: registerFindingCases,
        signalFor,
        trackChild,
        stopSession,
        log: (message2, data) => diag.info("panel", message2, data),
        logWarn: (message2, data) => diag.warn("panel", message2, data),
        // 「开始修复」的投递口；没有 agents 服务时如实报错。
        notifyMainSession: (sessionId, text2) => notifyMainSession(ctx, sessionId, text2),
        // 「派探针」的父代理 + 面板那条路的工作区反查：**两个口子成对**按会话 id 拿那个活 Agent
        // （为什么不能传 undefined、为什么必须同一个 agent，写在 host/agents.ts 的 panelAgentSeams）。
        ...panelAgentSeams(ctx),
        // 面板要说清"宿主半是不是旧代码"（客户端半有 HMR、宿主半没有）：见 `panel/view.tsx`。
        hostBuild: () => hostBuild(),
        // 两个"真碰磁盘"的执行面（dispatch/tools 层不许 import node:，所以由这里注入）：
        // 跑用例（落盘 → 真跑 → 归档证据；用例本体在 dispatch/run-case.ts）与报告落盘。
        runCase: (store, runId, findingId) => runFindingCase(store, runId, findingId, { io: caseIo, log: (message2, data) => diag.info("case", message2, data) }),
        reportFile: reportFileIo,
        // 「诊断」的读侧（真发现 f_5ffa2324）：把客户端上送的日志并进宿主环形缓冲，再合成一份可直接
        // 复制的报告。`consumerId` 由客户端自己生成——宿主半没上线时它也拿得到。
        diagnostics: {
          report: (consumer) => formatReport({ plugin: "\u6D4B\u8BD5\u4E13\u5BB6", version: PLUGIN_VERSION, consumerId: consumer, hostId: BUILD_MARKER, entries: diag.list() }),
          adopt: (entries, source) => diag.adopt(entries, source),
          consumerId: () => consumerId()
        }
      });
      logRpc(diag, endpoint, { ok: reply.ok, ms: Date.now() - started, ...reply.ok ? {} : { error: reply.error?.message } });
      return reply;
    }
  });
  diag.info("load", "apply \u5B8C\u6210", { phases: PHASES.map((phase) => phase.id), home: goodTesterHome() });
}

// src/index.ts
var name = "pro-tester";
var inject = ["tools", "connection", "webServer"];
diag.info("load", "\u5BBF\u4E3B\u534A\u6A21\u5757\u5DF2\u52A0\u8F7D", { version: PLUGIN_VERSION, bundlePath: import.meta.url, home: goodTesterHome() });
var applied = false;
setTimeout(() => {
  if (!applied) diag.error("load", `\u6A21\u5757\u52A0\u8F7D\u540E 20 \u79D2\u4ECD\u672A\u5F00\u59CB apply\uFF1Ainject \u672A\u6EE1\u8DB3\uFF08\u9700\u8981 ${inject.join("+")}\uFF09`);
}, 2e4).unref?.();
function apply(ctx) {
  applied = true;
  console.warn(`[${BUILD_MARKER}]`);
  try {
    install(ctx);
  } catch (error) {
    diag.error("load", "\u63D2\u4EF6\u52A0\u8F7D\u5931\u8D25\uFF08\u5176\u4F59\u529F\u80FD\u4E0D\u53D7\u5F71\u54CD\uFF09", { error: error instanceof Error ? error.stack ?? error.message : String(error) });
    ctx.logger?.error?.(`[pro-tester] \u52A0\u8F7D\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
  }
}
export {
  PLUGIN_VERSION,
  apply,
  diag,
  hostBuild,
  inject,
  name
};
//# sourceMappingURL=index.js.map
