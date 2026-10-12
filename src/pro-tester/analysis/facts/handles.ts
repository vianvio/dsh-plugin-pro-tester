/**
 * 事实：**常驻句柄与释放面**（生命周期方向用）。
 *
 * 这份事实是为一次真实漏检补的：宿主收到 `shutdown` 后只做 `process.disconnect()`、**全程不调
 * `process.exit()`**，靠"事件循环自然空掉"退出；而插件这边有一个常驻平台连接（定时器 + 心跳 +
 * 重连 + WebSocket），既没有 `unref()`、也没有任何 `ctx.effect` disposer 去关它——于是 cordis 卸完
 * 插件树，进程还挂着这些句柄，变成 `ppid=1` 的孤儿，并且继续占着平台身份（新实例认证 `CONFLICT`）。
 *
 * 那次漏检的根因不是"没人跑"，而是**八个方向里没有一个在问"谁在释放"**，事实层也没有任何一条
 * 机械线索指向常驻句柄：`setInterval` / `unref` / `ctx.effect` / `listen` / `watch` 全都没被数过。
 * 这一份把"谁注册了什么、有没有对应的释放动作"摆到桌面上——**线索，不是结论**（判据在方向 skill 里）。
 *
 * 两条口径，与 `perf.ts` 同源（都是为了别把线索淹在噪声里）：
 *
 * * **只数"常驻"形状**：`setInterval` 一律算；`setTimeout` 只算模块级的（函数里的短时守卫不算常驻）；
 * * **`unref` 按同一条语句判**：命中点所在语句里出现 `.unref()` 就算已 unref——不跨语句猜，
 *   也不把"文件里某处有 unref"当成"这处 unref 了"（真发现：模糊判据会让报告里的每一行都不可信）。
 *
 * 附一条**成对性汇总**（有几个 `setInterval`、几个 `clearInterval`；几个 `ctx.effect`、几个带 disposer 的）：
 * 数字对不上不是结论，但它是"这里值得看一眼"的最快信号。
 */
import { showPath } from '../fs.js';
import { argsSpan, createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 30;

/** 常驻定时器：`setInterval` 一律算常驻；`setTimeout` 交给位置判（见 `collectTimers`）。 */
const INTERVAL = /\bsetInterval\s*\(/g;
const TIMEOUT = /\bsetTimeout\s*\(/g;
/** 长连接 / 外部资源：拿住事件循环的典型来源。 */
const HANDLE = /\b(?:new\s+WebSocket|new\s+Server|createServer|createConnection|net\.connect|\.listen\s*\(|spawn\s*\(|fork\s*\(|execFile\s*\(|watch\s*\(|watchFile\s*\()/g;
/** 订阅：进程级与框架级（数组/自定义事件总线太泛，不数——那会把每一处 `.on(` 都变成噪声）。 */
const SUBSCRIBE = /\b(?:process\.(?:on|once|addListener)|addEventListener|ctx\.on|\.subscribe)\s*\(/g;
/** 框架注册点：cordis 的 `ctx.effect`（**必须**返回 disposer 才会在卸载时被调用）。 */
const EFFECT = /\bctx\.effect\s*\(/g;
/** 释放面的调用点：有注册没释放，是这一份事实最想让人看见的形状。 */
const RELEASE = /\b(?:clearInterval|clearTimeout|removeListener|removeEventListener|unsubscribe|\.close\s*\(|\.dispose\s*\(|\.destroy\s*\(|\.unref\s*\()/g;
/** `unref` 的两种写法：`.unref()` 与可选调用 `.unref?.()`（真发现：后者被漏判成"未 unref"）。 */
const UNREF = /\.unref\s*\??\.\s*\(\s*\)/;
/** 模块级（第 0 列）的 `const x = new Map()` 那类判据的简化版：顶层语句。 */
const atTopLevel = (line: string): boolean => /\S/.test(line) && !/^\s/.test(line);

export const handleFacts: FactProvider = {
  id: 'handles',
  label: '常驻句柄与释放面：定时器（含 unref）、长连接与子进程、进程级订阅、ctx.effect 的 disposer、clear/close/dispose 调用点',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const timers: string[] = [];
    const handles: string[] = [];
    const subscriptions: string[] = [];
    const effects: string[] = [];
    const counts = { interval: 0, intervalUnref: 0, topTimeout: 0, effect: 0, effectWithDisposer: 0, release: 0 };

    for (const file of scope.files) {
      if (!source.read(file).ok) continue; // 读不了的由下面统一列出来
      const text = source.code(file);
      if (!text.trim()) continue;
      const shown = showPath(scope.root, file);
      const lines = text.split('\n');
      const lineOf = (index: number): number => source.lineOf(file, index);
      /**
       * 命中点**这段调用之后**的那一小段（`.unref?.()` / `.catch(...)` 就写在这里）。
       *
       * 为什么不能"扫到最近的分号"：`setTimeout(() => { …; }, 20_000).unref?.()` 里，最近的分号在
       * **回调体内**，扫到那里就看不到尾部的 unref 了（真发现：插件自己的看门狗就是这么写的，
       * 第一版判据把它误报成"未 unref"）。所以要**先配平括号**找到调用结束，再看它后面到分号/行尾。
       */
      const trailerAt = (index: number, openOffset: number): string => {
        const after = text.slice(argsSpan(text, index + openOffset).end);
        const semi = after.indexOf(';');
        return semi === -1 ? after.slice(0, 200) : after.slice(0, semi + 1);
      };

      for (const pattern of [INTERVAL, TIMEOUT]) {
        pattern.lastIndex = 0;
        for (const match of text.matchAll(pattern)) {
          const index = match.index ?? 0;
          const line = lineOf(index);
          const trailer = trailerAt(index, match[0].length - 1);
          const top = atTopLevel(lines[line - 1] ?? '');
          const isInterval = pattern === INTERVAL;
          if (isInterval) counts.interval += 1;
          else if (!top) continue; // 函数里的 setTimeout 多是短时守卫，不算常驻
          else counts.topTimeout += 1;
          const unref = UNREF.test(trailer);
          if (unref && isInterval) counts.intervalUnref += 1;
          const kind = isInterval ? 'setInterval' : '模块级 setTimeout';
          // 线索要带**该问的问题**，不要下判决：模块级常驻看 unref/disposer；函数内的多是组件/请求内的，
          // 看它有没有配对的 clear（浏览器侧没有 unref 这回事）。
          const hint = unref
            ? '已 unref（只解决"退出"，不解决"还在跑"）'
            : top
              ? '**模块级常驻、未 unref**：必须有 unref，或在 disposer 里清掉'
              : '函数内、未 unref：看它有没有配对的 clearInterval / 卸载清理（浏览器侧无 unref）';
          timers.push(`${shown}:${line}: ${kind}${top ? '（模块级）' : '（函数内）'} — ${hint}`);
        }
      }
      for (const match of text.matchAll(HANDLE)) handles.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, '(')}`);
      for (const match of text.matchAll(SUBSCRIBE)) subscriptions.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0].replace(/\s*\($/, '(')}`);
      for (const match of text.matchAll(EFFECT)) {
        counts.effect += 1;
        // `ctx.effect(() => () => …)` / `ctx.effect(() => { return () => … })`：disposer 必须**返回**。
        const span = argsSpan(text, match.index! + match[0].length - 1);
        const body = text.slice(span.start, span.end);
        // **判据只看"这个箭头有没有返回值"**，不猜"返回的是不是清理函数"：
        //   · 表达式体（`() => register() as () => void`、`() => () => close()`）→ 有返回值；
        //   · 块体（`() => { … }`）→ 只有里面出现 `return` 才算有返回值。
        // 为什么不下更聪明的判断：真发现——`ctx.effect(() => register() as () => void)` 里真正的 disposer
        // 是 `register()` 的返回值，任何"看字面猜"的启发式都会误判；而 `() => { close(); }` 是**确定的**
        // 没有返回值（卸载时不会执行清理）。body 照旧打出来，判断留给探针。
        const arrowBody = body.slice(body.indexOf('=>') + 2).trim();
        const returnsSomething = arrowBody.startsWith('{') ? /\breturn\b/.test(arrowBody) : arrowBody.length > 0;
        if (returnsSomething) counts.effectWithDisposer += 1;
        const head = body.replace(/\s+/g, ' ').trim().slice(0, 120);
        effects.push(`${shown}:${lineOf(match.index ?? 0)}: ctx.effect —— ${returnsSomething ? '卸载时会执行它的返回值' : '**body 里没有任何返回**：卸载时不会执行清理'}（body: ${head}）`);
      }
      RELEASE.lastIndex = 0;
      for (const _ of text.matchAll(RELEASE)) counts.release += 1;
    }

    const facts: Fact[] = [];
    // 截断要如实说（与 perf 同一写法）：不写这一行，探针会把"前 30 条"当成"全部"。
    const list = (items: string[], empty: string): string => truncatedList(items, empty, MAX_LINES, (rest) => `…（还有 ${rest} 处未列出；完整清单在证据里）`);
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const summary = [
      `定时器 ${counts.interval} 处 setInterval（其中 ${counts.intervalUnref} 处 unref）+ ${counts.topTimeout} 处模块级 setTimeout；`,
      `ctx.effect ${counts.effect} 处（${counts.effectWithDisposer} 处的 body 里有返回，即卸载时有清理可执行）；clear/close/dispose/unref 调用点 ${counts.release} 处。`,
      '注意：`unref` 只对 **Node 侧常驻**句柄有意义（浏览器侧没有它）；组件/请求内的定时器看的是配对的 clear 与卸载清理。',
    ].join('');
    facts.push({
      command: '数常驻句柄与释放面（setInterval/setTimeout/长连接/订阅/ctx.effect/clear·close·dispose），按文件:行列出',
      output: [summary, ...(unreadable.length ? ['', ...unreadable, '（这些文件没读进来，常驻句柄可能漏数）'] : []), '', timers.length ? `定时器：\n${timers.join('\n')}` : '定时器：一处都没有'].join('\n'),
    });
    facts.push({
      command: '列长连接 / 子进程 / 文件监视的创建点（handle = 会拿住事件循环的东西）',
      output: list(handles, '（没有 new WebSocket / createServer / listen / spawn / watch 这类创建点）'),
    });
    facts.push({
      command: '列进程级与框架级订阅（process.on / addEventListener / ctx.on / subscribe）',
      output: list(subscriptions, '（没有进程级/框架级订阅）'),
    });
    facts.push({
      command: '列 ctx.effect 注册点，并判断它有没有返回 disposer',
      output: list(effects, '（没有 ctx.effect 注册点）'),
    });
    facts.push({
      command: '数释放面调用点（clearInterval/clearTimeout/removeListener/close/dispose/destroy/unref）',
      output: [
        `释放面调用点 ${counts.release} 处。`,
        '判据：**注册与释放要成对**——上面每一条"未 unref / 没返回 disposer / 没有对应 close"都要能回答"谁释放它、什么时候释放"；',
        '答不上来就意味着这个句柄会决定宿主进程能不能退出（宿主收到 shutdown 后不调 process.exit()，靠事件循环自然空掉——见方向 skill 的第一条）。',
      ].join('\n'),
    });
    return facts;
  },
};
