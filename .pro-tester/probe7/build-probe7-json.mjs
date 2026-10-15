/**
 * 探针 7 结果打包：把用例文件的**原文**读进来（与真跑过的字节一致），拼成契约要求的 JSON。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT = '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/.pro-tester/results/run_7b8547f9/probe-7.json';
const code = (name) => readFileSync(`.pro-tester/cases/${name}`, 'utf8');
const run = (name) => `node --import tsx --test .pro-tester/cases/${name}`;

const commandsRun = [
  {
    command: 'node --import tsx --test .pro-tester/probe7/wire-poll.test.ts',
    exitCode: 1,
    output: [
      '[基准①] 60 秒内接线层 call(\'pro-tester/watch\') 次数 = 13',
      '[基准①] 兜底注册次数 = 1；段注册次数 = 0（没有容器，段画不出来）',
      '[基准②] 60 秒内 host 调用 = 0，段 update = 12，其中内容真的变了 = 1',
      '[基准③] 宿主卡住 60 秒：发出去的 RPC = 13，同时在飞的最大值 = 13',
      'ℹ tests 3 / ℹ pass 0 / ℹ fail 3',
      'AssertionError: 没有容器时 60 秒内不该反复问宿主；实测 13 次',
      'AssertionError: 内容没变的 update 有 11 次',
      'AssertionError: 同时在飞的 RPC 最多 1 条；实测 13 条',
    ].join('\n'),
  },
  {
    command: 'node --import tsx .pro-tester/probe7/container-emit.bench.mts',
    exitCode: 0,
    output: [
      '[基准④] register 之后的订阅者通知 = 1 次（注册本身会通知，正常）',
      '[基准④] 内容完全没变的 update 12 次 → 订阅者又被通知 = 12 次',
      '[基准④] 容器 revision = 13',
      '[基准④] 结论：容器的 update 只要 id 命中就 emit（client.js 的 update: changed=true 无条件置位）',
      '（加载的是 profile 里真实产物 /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js）',
    ].join('\n'),
  },
  {
    command: 'node --import tsx .pro-tester/probe7/host-cost.bench.mts',
    exitCode: 0,
    output: [
      '发现数 / 任务数 | fixWatchSummary 单次 | checklistOf 单次 | 摘要里 checklist 算了几遍',
      '    50 | 0.0301 ms | 0.0075 ms | 4.01 遍',
      '   100 | 0.0473 ms | 0.0218 ms | 2.17 遍',
      '   200 | 0.1302 ms | 0.0590 ms | 2.21 遍',
      '   400 | 0.4848 ms | 0.2318 ms | 2.09 遍',
      '   800 | 1.9959 ms | 0.9638 ms | 2.07 遍',
    ].join('\n'),
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/p7-*.test.ts',
    exitCode: 1,
    output: [
      'n=400: fixWatchSummary 0.5508ms / checklistOf 0.2500ms = 2.20 倍',
      'n=800: fixWatchSummary 2.1068ms / checklistOf 1.0038ms = 2.10 倍',
      '✖ 宿主侧一次摘要只该算一遍清单 → 摘要用了单次清单的 2.10 倍',
      '✖ 没有修复时轮询应当退到低频 → 没有修复时 60 秒问了宿主 13 次（一天 17280 次）',
      '✖ 没有容器时不该每 5 秒问一次宿主 → 60 秒问了宿主 13 次（结果被 paint() 丢掉）',
      '✖ 宿主卡住时不该把并发 RPC 越堆越多 → 实测 60 秒堆到 13 条',
      '✖ 摘要没变时不该再 update 段 → 60 秒里 12 次 update，其中 12 次内容与上一次完全相同',
      'ℹ tests 5 / ℹ pass 0 / ℹ fail 5',
    ].join('\n'),
  },
  {
    command: 'grep -n "setInterval(() => void refresh(), POLL_MS)\\|setInterval(() => void sync(), POLL_MS)\\|const POLL_MS" src/pro-tester/panel/watch-item.tsx src/pro-tester/panel/watch-wire.tsx',
    exitCode: 0,
    output: [
      'src/pro-tester/panel/watch-item.tsx:34:const POLL_MS = 5000;',
      'src/pro-tester/panel/watch-item.tsx:65:    const timer = setInterval(() => void refresh(), POLL_MS);',
      'src/pro-tester/panel/watch-wire.tsx:36:const POLL_MS = 5000;',
      'src/pro-tester/panel/watch-wire.tsx:124:    const timer = setInterval(() => void sync(), POLL_MS);',
    ].join('\n'),
  },
  {
    command: [
      "node -e '",
      'const fs=require("fs"),path=require("path");',
      'const dir=process.env.HOME+"/.agent-mesh/pro-tester/runs";',
      'const rows=[];',
      'for(const f of fs.readdirSync(dir)){',
      '  if(!f.endsWith(".json"))continue;',
      '  const p=path.join(dir,f); const st=fs.statSync(p);',
      '  if(st.size>5_000_000){continue;}',
      '  let parsed; try{parsed=JSON.parse(fs.readFileSync(p,"utf8"))}catch{continue}',
      '  if(!parsed||typeof parsed!=="object")continue;',
      '  const r=parsed.run??parsed;',
      '  if(!r||!Array.isArray(r.findings))continue;',
      '  rows.push([f.slice(0,26), Math.round(st.size/1024)+"KB", "findings="+(r.findings||[]).length, "tasks="+(r.tasks||[]).length, "fixLoop="+(r.fixLoop?r.fixLoop.state:"-")]);',
      '}',
      'rows.sort((a,b)=>Number(b[2].split("=")[1])-Number(a[2].split("=")[1]));',
      'for(const r of rows.slice(0,12))console.log(r.join("  "));',
      'console.log("可用快照数="+rows.length);',
      "' 2>&1 | head -20",
    ].join('\n'),
    exitCode: 0,
    output: [
      'session-50b38651-618b-4dd3  496KB  findings=97  tasks=95  fixLoop=-',
      'session-ba5df849-7499-49f6  1770KB  findings=96  tasks=110  fixLoop=-',
      'session-053efebf-aadd-43da  1333KB  findings=69  tasks=104  fixLoop=-',
      'session-97ab8c0e-cd2c-4b97  517KB  findings=61  tasks=7  fixLoop=-',
      '可用快照数=38',
    ].join('\n'),
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "setInterval 回调是 async 函数 上一次没返回就再次触发 请求重叠 并发堆积 最佳实践 自排程 setTimeout" --count 3 2>&1 | head -60',
    exitCode: 0,
    output: [
      '1. JavaScript 定时器 setInterval 全面解析（2025-05-29）：「防止并发重叠：若回调逻辑耗时超过指定 delay，可能会出现重叠执行或跳帧现象。为避免此类问题…改用递归 setTimeout」',
      '2. 事件循环机制（宏任务/微任务）的具体流程（2025-08-07）：「优化前：可能堆积 setInterval(() => { 耗时操作 }, 100)；优化后：确保执行完再调度 function loop(){ …; setTimeout(loop, 100) }」',
    ].join('\n'),
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "React useState 传入相同的值会跳过重渲染 Object.is bailout 不必要重渲染 避免" --count 3 2>&1 | head -60',
    exitCode: 0,
    output: [
      '1-3 条都指向同一条规则：setState 之后 React 一定会走完这次 render，bailout 发生在 render 之后的子树/DOM 提交阶段；Object.is 相等时跳过的是「重渲染该组件及其子树」。',
      '（官方原文见下一条命令：react.dev 的 useState Caveats）',
    ].join('\n'),
  },
  {
    command: 'curl -s --max-time 20 "https://developer.mozilla.org/en-US/docs/Web/API/Window/setInterval" | sed \'s/<[^>]*>//g\' | sed -n \'1770,1795p\' | tr -s \' \\n\' \' \\n\' | head -20',
    exitCode: 0,
    output: [
      'Ensure that execution duration is shorter than interval frequency',
      'If there is a possibility that your logic could take longer to execute than the interval time, it is recommended that you recursively call a named function using setTimeout(). For example, if using setInterval() to poll a remote server every 5 seconds, network latency, an unresponsive server, and a host of other issues could prevent the request from completing in its allotted time. As such, you may find yourself with queued up XHR requests that won\'t necessarily return in order. In these cases, a recursive setTimeout() pattern is preferred:',
    ].join('\n'),
  },
  {
    command: 'curl -s --max-time 25 "https://react.dev/reference/react/useState" | grep -o -m 2 "identical to the current[^\\"]\\{0,40\\}" ; echo "---片段2---"; curl -s --max-time 25 "https://react.dev/reference/react/useState" | grep -o -m 2 "skip re-rendering the component and its children[^\\"]\\{0,30\\}"',
    exitCode: 0,
    output: [
      'identical to the current <code dir=',
      '---片段2---',
      'skip re-rendering the component and its children.</strong> This is an optimiza',
    ].join('\n'),
  },
];

const AREA = '提交 5f250429「读失败只在见过修复之后才算故障」（watch-item/watch-segment/watch-wire）+ 提交 c68962fe「依赖里加上状态条容器插件」（接成段 / 兜底芯片）';

const findings = [
  {
    title: '兜底模式下两个轮询者打同一个端点，接线层那份读没有任何消费者（每 5 秒白问一次宿主）',
    kind: 'duplication',
    severity: 'major',
    area: AREA,
    where: 'src/pro-tester/panel/watch-wire.tsx:124',
    repro: [
      'node --import tsx --test .pro-tester/cases/p7-wire-poll-no-container.test.ts',
      'grep -n "setInterval(() => void refresh(), POLL_MS)\\|() => void sync(), POLL_MS" src/pro-tester/panel/watch-item.tsx src/pro-tester/panel/watch-wire.tsx',
    ],
    expected: '容器不在时每个 5 秒窗口只问一次 pro-tester/watch：接线层没有容器就不轮询（或与兜底芯片共用同一次读）。',
    observed: '无容器（container 缺席、走兜底芯片）时，接线层 60 秒内发出 13 次 call(\'pro-tester/watch\')，段注册 0 次——摘要被 paint() 丢掉；同时兜底芯片 FixWatchItem（client.tsx:119 在容器缺席时挂上的那个）自己还有一条 5 秒轮询（watch-item.tsx:65），两条都在问同一个端点。',
    cause: 'wireWatch 无条件装了 5 秒定时器（watch-wire.tsx:124），而 paint() 在 api 未就绪时于 watch-wire.tsx:78 `if (!api) return;` 提前返回——容器缺席时接线层取回的摘要既不注册段也不影响兜底芯片，纯浪费。两条路的 POLL_MS 还是各自声明的常量（watch-item.tsx:34 / watch-wire.tsx:36），同一件事两份实现。',
    fix: '让轮询跟着消费者走：`api` 不存在时不装定时器（容器上线由 ctx.inject 回调触发 paint()，随后第一个 tick 补上，最多差 5 秒），或把兜底芯片那次读的结果交给接线层共用（任何时刻只有一个轮询者）；两份 POLL_MS 提到一处。不改的代价：兜底模式下每个 5 秒窗口 2 次 RPC，一天多 17280 次。',
    test: 'node:test 的 mock timers 推 60 秒，数 call(\'pro-tester/watch\') 次数：断言 1 次（实测 13 次即抓住）。',
    case: {
      code: code('p7-wire-poll-no-container.test.ts'),
      target: '.pro-tester/cases/p7-wire-poll-no-container.test.ts',
      command: run('p7-wire-poll-no-container.test.ts'),
    },
    evidenceIndex: 3,
  },
  {
    title: '轮询用 setInterval 不看在飞的那次：宿主一慢并发 RPC 就无界堆积',
    kind: 'risk',
    severity: 'major',
    area: AREA,
    where: 'src/pro-tester/panel/watch-wire.tsx:124',
    repro: ['node --import tsx --test .pro-tester/cases/p7-wire-poll-overlap.test.ts'],
    expected: '同时在飞的 pro-tester/watch 最多 1 条（自排程 setTimeout，或 in-flight 判据 + 丢弃过期响应）。',
    observed: 'call 永不返回（宿主半在跑修复/RPC 排队）时，60 秒内发出 13 条 RPC、同时在飞 13 条。',
    cause: 'watch-wire.tsx:124 `setInterval(() => void sync(), POLL_MS)` 不等上一次 input.call 回来就再触发一次，sync 没有 in-flight 判据（同形写法在 watch-item.tsx:65 的 refresh，以及 panel/hooks.ts:60）。MDN Window.setInterval「Ensure that execution duration is shorter than interval frequency」明确说：每 5 秒轮询远程服务时网络延迟/服务不响应会让请求排队且不一定按序返回，推荐递归 setTimeout——正是这里的形状。',
    fix: '改成自排程：await 完再 `timer = setTimeout(loop, POLL_MS)`（注销函数清 setTimeout）；或加 `if (inflight) return` 并用序号丢弃过期响应。不改的代价：宿主最忙的时候（正在修复）恰恰是客户端并发最多的时候，且旧响应会盖掉新结果。',
    test: 'mock timers 推 60 秒 + 一个永不 settle 的 call，断言同时在飞 ≤1（实测 13）。',
    case: {
      code: code('p7-wire-poll-overlap.test.ts'),
      target: '.pro-tester/cases/p7-wire-poll-overlap.test.ts',
      command: run('p7-wire-poll-overlap.test.ts'),
    },
    evidenceIndex: 3,
  },
  {
    title: '摘要没变也每 5 秒 update 一次段：容器的 update 无条件 emit，整条状态条跟着重渲染',
    kind: 'implementation',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-wire.tsx:79',
    repro: [
      'node --import tsx .pro-tester/probe7/container-emit.bench.mts',
      'node --import tsx --test .pro-tester/cases/p7-wire-update-unchanged.test.ts',
    ],
    expected: '内容没变就不调 api.update（只有字段真的变了才 update）。',
    observed: '摘要 60 秒没变：仍发出 12 次 update，其中 12 次内容与上一次完全相同。用 profile 里真实的容器产物量：12 次内容相同的 update → 订阅者被通知 12 次、容器 revision 1→13。',
    cause: 'watch-wire.tsx:79 每个 tick 都 `api.update(item.id, item)`，不看内容变没变；容器只要 id 命中就 `changed = true` 并 emit（真实产物 client.js:163），它的 StatusBar 在订阅回调里 `setItems(bar.list())` 传新数组（client.js:280）→ React 的 bailout 判据是 Object.is，新数组必然不等 → 整条状态条（含别的插件的段）重渲染（react.dev/reference/react/useState Caveats：值 Object.is 相等时才会跳过重渲染）。',
    fix: '记住上次画出去的内容（字段比较或 JSON 串），一样就跳过 update。不改的代价：修复完成/已停是终态、内容不会再变，于是这个整条重渲染每 5 秒发生一次、一天 17280 次（单次很小，所以是 minor，不是 major）。',
    test: '用记录型段 API 替身数「update 次数」与「内容真变了的次数」，断言两者相等。',
    case: {
      code: code('p7-wire-update-unchanged.test.ts'),
      target: '.pro-tester/cases/p7-wire-update-unchanged.test.ts',
      command: run('p7-wire-update-unchanged.test.ts'),
    },
    evidenceIndex: 1,
  },
  {
    title: '轮询没有状态分档：一条修复都没有时也按 5 秒一档问到底',
    kind: 'implementation',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-wire.tsx:124',
    repro: ['node --import tsx --test .pro-tester/cases/p7-wire-poll-idle-backoff.test.ts'],
    expected: '空转（没有修复，界面什么都不显示）时退到低频一档；有修复时再按 5 秒问。',
    observed: '摘要恒为 null（没有修复）时 60 秒问了宿主 13 次 = 720 次/小时 = 17280 次/天；兜底模式下再乘 2（见第一条）。真实规模下宿主那一半很便宜（最大一份 run：97 条发现/110 个任务，fixWatchSummary 约 0.047ms），所以浪费在 RPC 往返与界面动作上，不在宿主 CPU。',
    cause: 'watch-wire.tsx:124 的定时器一旦装上就以固定 POLL_MS 跑到底，不看 seenFix、也不分终态；watch-item.tsx:65 同形。仓库自己在 panel/hooks.ts:60 是分档的（RUNNING_POLL_MS=1500 / IDLE_POLL_MS=5000）——同一份产物里两套口径。',
    fix: '按手里的状态分档：没有修复（seenFix=false）或终态时 30–60 秒一档，watching 时 5 秒；两条轮询共用同一份档位判据。不改的代价：常驻状态栏让每个开着的客户端一天多问 1.7 万次（兜底模式 3.4 万次）。',
    test: 'mock timers 推 60 秒、call 恒返回 null，断言调用次数 ≤2（实测 13 即抓住）。',
    case: {
      code: code('p7-wire-poll-idle-backoff.test.ts'),
      target: '.pro-tester/cases/p7-wire-poll-idle-backoff.test.ts',
      command: run('p7-wire-poll-idle-backoff.test.ts'),
    },
    evidenceIndex: 3,
  },
  {
    title: '每个 tick 的宿主侧摘要把清单算两遍，且是 O(发现数 × 任务数) 形状',
    kind: 'implementation',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/domain/fix-watch.ts:50',
    repro: [
      'node --import tsx .pro-tester/probe7/host-cost.bench.mts',
      'node --import tsx --test .pro-tester/cases/p7-watch-summary-double-checklist.test.ts',
    ],
    expected: '算一次清单就够：摘要耗时与单次 checklistOf 同量级（1 倍上下）。',
    observed: '实测摘要耗时是单次 checklistOf 的 2.07–2.37 倍（多次运行 1.9–3.5，n=200 抖动大）；规模 200→0.13ms、400→0.48ms、800→1.99ms，每翻一倍 ×4（二次增长）。边界：本机真实 run 最大 97 条发现/110 个任务 → 约 0.047ms/tick，当前规模无感；要到 800 条量级才到 2ms/tick。',
    cause: 'fix-watch.ts:50-51 先 `pendingFixItems(run)`（内部 checklistOf().filter）再 `checklistOf(run).length`，同一份清单排序+构造两遍；而 checklistOf 对每条发现都倒扫 run.tasks（checklist.ts:113 的 latestCheckTask）→ O(发现数 × 任务数)。这两个文件不在两次提交的改动清单里，但它们是每个 tick（5 秒 × 两条轮询）都要走的宿主侧路径。',
    fix: '清单算一次两处共用：`const all = checklistOf(run)`，total 取 all.length、pending 取 all.filter(待办谓词)（口径不变，只是不再重复排序与构造）；要压掉二次增长就把 run.tasks 按 checkOf 建一次索引。不改的代价：现在几乎为零，但它是被轮询放大的那条路径。',
    test: '同一份 run 上分别计时 fixWatchSummary 与 checklistOf，断言比值 ≤1.3（实测 2.1 即抓住）。',
    case: {
      code: code('p7-watch-summary-double-checklist.test.ts'),
      target: '.pro-tester/cases/p7-watch-summary-double-checklist.test.ts',
      command: run('p7-watch-summary-double-checklist.test.ts'),
    },
    evidenceIndex: 2,
  },
  {
    title: '轮询循环一条用例都没有：5f250429 只钉了纯映射与 SSR 渲染，定时器行为全空',
    kind: 'test-gap',
    severity: 'minor',
    area: AREA,
    where: 'test/fix-watch.test.ts:146',
    repro: [
      'node --import tsx --test .pro-tester/cases/p7-wire-poll-no-container.test.ts .pro-tester/cases/p7-wire-poll-overlap.test.ts .pro-tester/cases/p7-wire-update-unchanged.test.ts .pro-tester/cases/p7-wire-poll-idle-backoff.test.ts',
    ],
    expected: '改动涉及的接线层行为（容器缺席/上线、撤下与重注册、轮询节奏与并发）有用例钉住。',
    observed: 'test/fix-watch.test.ts:146 起的两条新断言走的是 segmentOf 纯函数与 renderToStaticMarkup——SSR 不跑 effect，所以 setInterval、paint() 的撤下/重注册、读失败与 seenFix 的组合一次都没被执行；上面四条用例全红，而仓库现有测试全绿。',
    cause: '5f250429 的用例只覆盖了纯映射（segmentOf）与首帧渲染（SSR），把「段跟着摘要出现与消失」的运行时行为留在了用例之外——F1/F2/F3 三种损耗因此可以同时存在而测试全绿。',
    fix: '用 node:test 的 mock timers 把 wireWatch 当被测对象（不需要 DOM）：推 60 秒数 RPC 次数、数同时在飞的上限、数内容没变的 update。落点就用这四条用例文件（已跑过：5 条断言全红）。',
    test: '这条发现本身就是「缺用例」：可执行观察命令是上面那条 node --import tsx --test（5 个文件 → 5 条断言失败）。',
    evidenceIndex: 3,
  },
];

const result = {
  summary:
    '两次提交的接线层没有性能回归，但有四处真实损耗：兜底模式下两个轮询者打同一端点（接线层那份读被 paint() 丢掉，实测 60 秒 13 次全白问）、setInterval 不看在飞的那次（宿主卡住 60 秒并发堆到 13 条，MDN 明确要求自排程 setTimeout）、摘要没变也每 5 秒 update（真实容器每次都 emit → 整条状态条重渲染）、空转不退频（一天 17280 次）；宿主侧每 tick≈0.05ms 不是瓶颈，但摘要把清单算了两遍且是 O(n²) 形状。',
  commandsRun,
  findings,
  notes: [
    '范围：只审 5f250429（watch-item.tsx / watch-segment.ts / watch-wire.tsx / test/fix-watch.test.ts）与 c68962fe（package.json / scripts/install-profile.mjs / client.tsx / watch-menu.tsx / watch-segment.ts / watch-wire.tsx / docs/architecture.md / test/architecture-duplication.test.ts）。',
    '量具：node v24.16.0 + tsx，mock timers 推模拟时间（不真等 5 秒）；基准④加载的是 profile 里真实的 dsh-plugin-status-bar 产物（client.js，22875 字节），不是替身；基准⑤造 50–800 条发现×任务对比两种写法的耗时。',
    '没列为发现的（说清为什么）：① scripts/install-profile.mjs 的 25 处同步 IO 与整份读入都在一次性安装路径上（每次安装跑一遍、读约 40KB 的 package.json），按运行频次与数据规模判定无损耗；② test/architecture-duplication.test.ts 的循环里线性查找/整份读入是构建期守卫，一次跑一遍 1.5MB 源码树，不在产品运行路径上；③ 本机没有检索到「CLI 脚本用同步 fs 是官方推荐」的权威出处，故只按第一性原理（频次+规模）判定，未包装成结论；④ install-profile.mjs:127 的 bundles.includes 是 1×N（N=同伴数量），不是热点。',
    '常驻句柄的成本记在这里、释放归 lifecycle 方向：两条轮询分别挂在 ctx.effect 返回的 clearInterval（watch-wire.tsx:126）与 useEffect 清理（watch-item.tsx:66）上，源码层面没有裸计时器；但「它会不会把宿主留在事件循环里 / 测试进程退不出」这条结论我不在这里下（client 半跑在浏览器里，unref 不适用；测试里拽住事件循环是另一条路径）。',
    '抽查到的正面项：logRpc 对成功的轮询做了 30 秒限流（src/utils/diag.ts:157-163，infoThrottled），所以这两条 5 秒轮询没有把 diag 环形缓冲（MAX_ENTRIES=2000）刷满；面板轮询 panel/hooks.ts:60 已经分档，这两条 watch 轮询没有——同一份产物里两套口径。',
    '未能验证的部分：没有真启动宿主半去量一次 RPC 往返的真实毫秒数（那需要跑起 profile 宿主），所以「RPC 往返贵」只给次数与规模推算，没有实测毫秒；基准③的并发堆积是用永不 settle 的 call 模拟宿主卡住，真实宿主卡住时是否 60 秒都不返回没有实测。',
  ].join('\n\n'),
  resultFile: OUT,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(`已写出 ${OUT}`);
console.log(`发现 ${findings.length} 条；commandsRun ${commandsRun.length} 条；用例 ${findings.filter((f) => f.case).length} 个`);
