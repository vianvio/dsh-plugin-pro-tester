/** 生成 probe-4.json（结果文件）。case 的 code 直接从真跑过的用例文件里读，避免转义与不一致。 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const caseCode = (name) => readFileSync(`${ROOT}.pro-tester/cases/${name}.test.ts`, 'utf8');
const cmd = (name) => `node --import tsx --test .pro-tester/cases/${name}.test.ts`;

const AREA_WIRE = '修复进度接线 watch-wire（提交 5f250429 / c68962fe）';
const AREA_MENU = '状态条段的点开面板 watch-menu（提交 c68962fe）';
const AREA_DEP = '依赖与安装（提交 c68962fe：package.json / install-profile.mjs）';
const AREA_CHIP = '状态栏芯片与其测试（提交 5f250429）';

const commandsRun = [
  {
    command: 'git show --stat 5f250429 && echo "=====" && git show --stat c68962fe',
    exitCode: 0,
    output: '5f250429：src/pro-tester/panel/watch-item.tsx +15/-… 、watch-segment.ts 13、watch-wire.tsx 62、test/fix-watch.test.ts 21（4 files, 69 insertions, 42 deletions）\nc68962fe：docs/architecture.md 3、package.json 3、scripts/install-profile.mjs 27、src/client.tsx 37、watch-menu.tsx 50(新)、watch-segment.ts 78、watch-wire.tsx 128、test/architecture-duplication.test.ts 5（8 files, 313 insertions, 18 deletions）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && grep -rn "wireWatch\\|watch-wire" test/ | wc -l && echo "^^^ test/ 里引用 wireWatch 的条数" && grep -rn "watch-menu\\|FixWatchMenu" test/ | wc -l && echo "^^^ test/ 里引用 watch-menu 的条数"',
    exitCode: 0,
    output: '0\n^^^ test/ 里引用 wireWatch 的条数\n0\n^^^ test/ 里引用 watch-menu 的条数',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && node --import tsx --test --experimental-test-coverage test/fix-watch.test.ts test/client-entry.test.ts 2>&1 | grep -E "watch-wire|watch-menu|watch-segment|watch-item|client.tsx|all files" | head -20',
    exitCode: 0,
    output: 'ℹ    watch-item.tsx           |  66.43 |    80.00 |   33.33 | 23-28 30-34 58-93\nℹ    watch-segment.ts         |  85.54 |    80.00 |  100.00 | 9-20\nℹ    all files                   |  49.25 |    84.99 |   26.29 |\n（报告里没有 watch-wire.tsx、也没有 watch-menu.tsx 两行：这两个模块从未被加载）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && node --import tsx --test .pro-tester/probe4/wire-probe.test.ts',
    exitCode: 1,
    output: '✔ 1) 容器已在 + 还没见过修复 + 读失败 → 不注册段（不挂红字）\n✔ 2) 容器已在 + 第一轮读失败，第二/三轮读到 watching → 注册段并按摘要刷新\n✔ 3) 修复完成（摘要变 null）→ 段被撤下，容器里不留东西\n✖ 4) 容器**已在**时插件卸载（唯一的生命周期钩子 = 轮询 effect 回收）→ 段必须撤下\n✖ 5) 修复完成之后读失败 → 不该再挂那段红字（seenFix 为真之后再也不复位）\n✔ 6) 容器**晚于**槽位就绪：容器出现时撤掉兜底芯片，只注册段\n✖ 7) 槽位**晚于**容器就绪：容器已接上，兜底芯片不该再挂出来（两份东西并排）\n✔ 8) 卸载之后不再轮询（计时器跟着生命周期走）\nℹ tests 8 / pass 5 / fail 3',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && for f in wire-unmount-dispose wire-seenfix-reset wire-late-slot-chip wire-refresh-net; do echo "=========== $f ==========="; node --import tsx --test ".pro-tester/cases/$f.test.ts" 2>&1 | grep -E "^✔|^✖|AssertionError|actual|expected|^ℹ (pass|fail)" | head -14; done',
    exitCode: 1,
    output: 'wire-unmount-dispose → ✖ AssertionError: 卸载要走 register 返回的注销函数把段撤下 / actual: [], expected: [pro-tester-fix]\nwire-seenfix-reset → ✖ AssertionError: 上一轮已经读到「没有修复在进行」… / actual: [{ label: 修复进度读不到, tone: fail }], expected: []\nwire-late-slot-chip → ✖ AssertionError: 容器已经在显示这段进度了，兜底芯片不该再挂出来 / actual: 1, expected: 0\nwire-refresh-net → ✔ pass 1 / fail 0（这条路径今天是对的）\n（这条循环的退出码是管道里 head 的 0；每条用例自己的退出码见最后一条命令）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && for f in menu-stopped-pending lockfile-matches-package chip-panel-unasserted; do echo "=========== $f ==========="; node --import tsx --test ".pro-tester/cases/$f.test.ts" 2>&1 | grep -E "^✔|^✖|AssertionError|actual|expected|^ℹ (pass|fail)" | head -12; done',
    exitCode: 1,
    output: 'menu-stopped-pending → ✔ 停止监督时清单里还有没结论的条目：那份摘要真的存在 / ✖ 菜单里那句「都已经有结论了」必须只在 pending === 0 时说（实际源码里没有 pending === 0）\nlockfile-matches-package → ✖ actual: [dsh-plugin-status-bar], expected: []\nchip-panel-unasserted → ✖ actual: <div …修复中…剩 2/3 · 拦 3…>, expected: /f_a/\n（这条循环的退出码是管道里 head 的 0；每条用例自己的退出码见最后一条命令）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && node --import tsx --test .pro-tester/cases/install-profile-companion.test.ts',
    exitCode: 0,
    output: '✔ 装到一个缺同伴插件的 profile：第 6 步要点名缺了谁、并给装法 (1584.761625ms)\nℹ pass 1 / fail 0',
  },
  {
    command: 'rm -rf /tmp/fakeprofile && mkdir -p /tmp/fakeprofile/_plugins && printf \'%s\' \'{"name":"fake-profile","private":true,"dependencies":{"dsh-plugin-pro-tester":"file:./_plugins/dsh-plugin-pro-tester-0.1.0.tgz"},"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","dsh-plugin-pro-tester"]}}}\' > /tmp/fakeprofile/package.json && cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && DSH_PROFILE_DIR=/tmp/fakeprofile node scripts/install-profile.mjs 2>&1 | tail -9',
    exitCode: 0,
    output: '5/5 依赖声明：file:./_plugins/dsh-plugin-pro-tester-0.1.0.tgz → file:./_plugins/dsh-plugin-pro-tester-0.2.0.tgz\n6/6 同伴插件：**缺 dsh-plugin-status-bar**——我们的段会注册不上去（界面少一块，不报错）。\n     装法（与安装说明里那条一致）：在 profile 目录里加依赖并 pnpm install，例如\n       "dependencies": { "dsh-plugin-status-bar": "file:./_plugins/dsh-plugin-status-bar-<版本>.tgz" },\n       "dsh": { "profile": { "bundles": [ …, "dsh-plugin-status-bar" ] } }\n已装到 /tmp/fakeprofile/node_modules/dsh-plugin-pro-tester',
  },
  {
    command: 'rm -rf /tmp/lockcheck && mkdir -p /tmp/lockcheck && cp /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/package.json /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/pnpm-lock.yaml /tmp/lockcheck/ && cd /tmp/lockcheck && pnpm install --frozen-lockfile --ignore-scripts > /tmp/lockcheck/out.txt 2>&1; echo "pnpm exit=$?"; head -3 /tmp/lockcheck/out.txt',
    exitCode: 0,
    output: 'pnpm exit=1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with <ROOT>/package.json\nNote that in CI environments this setting is true by default. …\n（完整 Failure reason 里的差异只有一条：package.json 多出 "dsh-plugin-status-bar":"github:vianvio/dsh-plugin-status-bar"，锁文件的 specifiers 里没有它）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && grep -c "status-bar" pnpm-lock.yaml; echo "grep exit=$?"; awk \'/^  \\.:$/,/^packages:$/\' pnpm-lock.yaml | grep -E "^      \'?[a-z@]" | sed "s/:$//" | head -20',
    exitCode: 0,
    output: '0\ngrep exit=1\n      \'@deepseek-ai/cordis\'\n      \'@deepseek-ai/dsh-agent\'\n      … react-dom / esbuild / tsx / typescript\n（锁文件根 importer 的依赖名单里没有 dsh-plugin-status-bar）',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && node --import tsx --test .pro-tester/probe4/ssr-probe.test.ts 2>&1 | grep -E "CHIP_|MENU_|pass |fail "',
    exitCode: 0,
    output: 'CHIP_HTML= <div …>修复中</span><span style="opacity:0.7">剩 2/3 · 拦 3</span></button></div>\nCHIP_HAS_f_a= false HAS_NUDGE= true HAS_ITEM_HEAD= false\nCHIP_OPEN_HAS_f_a= false\nMENU_HTML= <div style="padding:8px;font-size:12px;opacity:0.7">正在读…</div>\nℹ pass 3 / fail 0',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && node --import tsx --test .pro-tester/cases/entry-container-branch.test.ts',
    exitCode: 0,
    output: '✔ 容器已在：入口只注册段，不往 conversation.input.dock 里塞兜底芯片 (26.656917ms)\nℹ pass 1 / fail 0\n（第一版没给 ctx.effect 的返回值做回收：5 秒轮询把进程拽住，超过 120 秒被移到后台后 kill；补上注销函数之后 26ms 跑完）',
  },
  {
    command: 'cd /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar && grep -n "inputStatusBar" client.js | head -20 && echo "=== service def ===" && grep -n "register\\s*(\\|update\\s*(\\|delete\\s*(\\|provide\\|defineProperty" client.js | head -40',
    exitCode: 0,
    output: '132:| `register(item)` | 注册段，返回注销函数；`id` 必填且唯一；段上限 16 |\n133:| `unregister(id)` | 按 id 注销 |\n134:| `update(id, patch)` | 浅合并更新一个段（命中返回 `true`） |\n444:        ctx.provide(SERVICE, bar);\n（容器 v0.2.0：register 返回注销函数、update 命中返回 true——假容器就是按这份语义写的）',
  },
  {
    command: 'tar -xzOf "${TMPDIR}dsh-plugin-pro-tester-0.2.0.tgz" package/package.json | node -e "let s=\'\';process.stdin.on(\'data\',d=>s+=d).on(\'end\',()=>{const j=JSON.parse(s);console.log(\'packed dependencies =\',JSON.stringify(j.dependencies));});"',
    exitCode: 0,
    output: "packed dependencies = {\"dsh-plugin-status-bar\":\"github:vianvio/dsh-plugin-status-bar\"}",
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && grep -rn "还没归宿的\\|还没结论的" src/ && grep -rn "每条都会有结论" src/',
    exitCode: 0,
    output: 'src/pro-tester/panel/watch-item.tsx:123:  <div …>还没归宿的 {summary.pending} 条（要么修掉，要么写回"不修 / 需人工确认"）：</div>\nsrc/pro-tester/panel/watch-menu.tsx:35: 还没结论的 {summary.pending} 条（要么修掉，要么用 tester_resolve 写回"不修 / 需人工确认"）：\nsrc/pro-tester/panel/watch-item.tsx:131: 已推 {summary.nudges} 次下一条。每条都会有结论（修掉，或写回"不修/需人工确认"）；…\nsrc/pro-tester/panel/watch-menu.tsx:43: 每条都会有结论；做完清单就结束。你在会话里说句话、或按停止，就不再推了。',
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "node:test mock timers enable apis setInterval Node.js 24" --count 5',
    exitCode: 0,
    output: '1. Test runner | Node.js v26.11.1 Documentation  https://nodejs.org/api/test.html  （MockTimers：timers.enable([enableOptions]) / timers.tick）\n2. 定时器 https://nodejs.cn/api/v22/test/11.html （setInterval/setTimeout 可模拟）\n结论：本版本（Node v24.16.0）驱动 5 秒轮询的推荐做法就是 t.mock.timers.enable({apis:["setInterval"]}) + tick，实测可用',
  },
  {
    command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && for f in wire-refresh-net wire-unmount-dispose wire-seenfix-reset wire-late-slot-chip menu-stopped-pending lockfile-matches-package chip-panel-unasserted entry-container-branch install-profile-companion; do node --import tsx --test ".pro-tester/cases/$f.test.ts" >/dev/null 2>&1; echo "$f exit=$?"; done',
    exitCode: 0,
    output: 'wire-refresh-net exit=0\nwire-unmount-dispose exit=1\nwire-seenfix-reset exit=1\nwire-late-slot-chip exit=1\nmenu-stopped-pending exit=1\nlockfile-matches-package exit=1\nchip-panel-unasserted exit=1\nentry-container-branch exit=0\ninstall-profile-companion exit=0\n（每条用例自己的退出码；上面两条 for 循环命令的退出码是管道里 head 的 0）',
  },
];

const findings = [
  {
    title: '5f250429 那个 bug 的发生地 watch-wire.tsx 没有任何测试：回归只打在纯映射 segmentOf 上，该文件覆盖率是 0（模块从未被加载）',
    kind: 'test-gap',
    severity: 'major',
    area: AREA_WIRE,
    where: 'src/pro-tester/panel/watch-wire.tsx:70',
    expected: 'wireWatch 的真实路径都有断言：容器在/不在、第一次读失败、摘要出现与消失、5 秒轮询用 register 还是 update、卸载后的回收',
    observed: 'test/ 下引用 wireWatch 的条数是 0（grep 计数 0）；--experimental-test-coverage 报告里 watch-wire.tsx、watch-menu.tsx 两行都不存在（同一次运行里 watch-item.tsx 66.43%、watch-segment.ts 85.54% 都在）——即这两个模块从未被任何测试加载',
    cause: '5f250429 的 bug 是「`segmentOf(...) ?? BROKEN_SEGMENT` 无条件注册 + 注册之后再没撤下」，代码落在 watch-wire.tsx 的 paint()（第 70-81 行）与 attachToContainer()；但新增的回归测试只断言纯映射 segmentOf（test/fix-watch.test.ts:146-153）和芯片的三个 initial* props——判据层被测住了，把判据接到容器上的那一层没有',
    fix: '把 .pro-tester/probe4/wire-probe.test.ts 那 8 条断言收进 test/：假 ctx（get/inject/effect）+ 按容器 v0.2.0 语义写的假容器（register 返回注销函数、update 命中返回 true）+ t.mock.timers 驱动 5 秒轮询',
    test: '下面这条是那张网最少要有的一条（今天绿：说明修复本身对，缺的是网）；同一个文件里另外三条（卸载回收、seenFix 复位、槽位晚到）今天是红的，就是它挡住的三类回归',
    case: { code: caseCode('wire-refresh-net'), target: '.pro-tester/cases/wire-refresh-net.test.ts', command: cmd('wire-refresh-net') },
    evidenceIndex: 2,
  },
  {
    title: '容器已在时插件卸载：段不撤下，状态条上留一个不再更新的「修复中」',
    kind: 'bug',
    severity: 'minor',
    area: AREA_WIRE,
    where: 'src/pro-tester/panel/watch-wire.tsx:106',
    repro: [cmd('wire-unmount-dispose')],
    expected: '插件生命周期结束（ctx.effect 回收）时调用 register 返回的注销函数，容器里不留我们的段',
    observed: 'Actual [] / Expected [pro-tester-fix]：注销函数一次都没被调用，而轮询计时器已经清掉——状态条上那段「修复中」从此不再更新（若之后没有新实例用同一个 id 重新注册，它就一直挂着）',
    cause: '第 106-107 行 `const existing = statusBarApiOf(input.ctx); if (existing) attachToContainer(existing);` 这条分支没有登记任何生命周期钩子：paint() 把注销函数存进 disposeSegment（第 80 行），但只有 inject 分支的 scope.effect（第 111-115 行）会调它；容器 README 的写法是 `ctx.effect(() => ctx.inputStatusBar.register({...}))`，注册本身就挂在生命周期上',
    fix: '两个分支都把段的注销挂到 ctx.effect（或统一成容器文档那种 `ctx.effect(() => api.register(...))`）；顺手在卸载断言里加一条「容器里段数为 0」',
    test: '驱动 wireWatch（容器已在）→ 跑 ctx.effect 的回收 → 断言 register 的注销函数被调用、容器里不再有段',
    case: { code: caseCode('wire-unmount-dispose'), target: '.pro-tester/cases/wire-unmount-dispose.test.ts', command: cmd('wire-unmount-dispose') },
    evidenceIndex: 4,
  },
  {
    title: '修复完成之后宿主读不到 → 那段红字又挂回来：seenFix 一旦为真就再也不复位，用户报的原症状在这条时序上复发',
    kind: 'bug',
    severity: 'major',
    area: AREA_WIRE,
    where: 'src/pro-tester/panel/watch-wire.tsx:86',
    repro: [cmd('wire-seenfix-reset')],
    expected: '上一轮已经成功读到「没有修复在进行」之后，读失败不该再说「修复进度读不到」（没有修复就没有「进度」可读不到）',
    observed: 'Actual [{ label: 修复进度读不到, tone: fail }] / Expected []：第三轮（读失败）又把 fail 段注册回状态条——而用户截图抱怨的正是「他根本没在修任何东西，状态条却挂着『修复进度读不到 宿主半没重启？』」',
    cause: '第 86 行 `if (last) seenFix = true;` 只置真不清零，第 71 行把它原样交给 segmentOf(last, broken, seenFix)；判据是「这次会话里**见过**修复」（watch-segment.ts:55-60 的注释也是这么写的），而修复完成那一轮读到 null 时 last=null、seenFix 仍为 true，于是下一次读失败直接命中 BROKEN_SEGMENT。芯片 watch-item.tsx:48/54 是同一个形状（initialSeenFix 也是个只增不减的布尔）',
    fix: '判据改成「最近一次成功读取时还有修复」：读成功就 `seenFix = last != null`（而不是只置真），或让 segmentOf/芯片按 lastKnown 状态判断；配套断言就是这条用例',
    test: 'watching → null（修复完成）→ 读失败，三段时序；断言第三轮什么都不注册（芯片侧同理：三个 initial* props 不足以表达「修复已结束」，要能表达最后一轮是 null）',
    case: { code: caseCode('wire-seenfix-reset'), target: '.pro-tester/cases/wire-seenfix-reset.test.ts', command: cmd('wire-seenfix-reset') },
    evidenceIndex: 4,
  },
  {
    title: '槽位晚于容器就绪时兜底芯片照样挂出来：与容器里的段并排两份（c68962fe 的口径是「任何时刻只有一个东西在显示」）',
    kind: 'bug',
    severity: 'minor',
    area: AREA_WIRE,
    where: 'src/client.tsx:117',
    repro: [cmd('wire-late-slot-chip')],
    expected: '容器接管之后，后到的槽位就绪回调不再注册兜底芯片（chips 保持 0）',
    observed: 'Actual 1 / Expected 0：容器已经接上（段已注册），槽位这才就绪 → 兜底芯片仍然注册成功，于是状态条上同时有容器的段和我们自己的芯片（这正是用户口径里「两条东西并排」的那件事）',
    cause: 'registerFallback 把注册放在 `ctx.slots.inject(\'conversation.input.dock\', cb)` 的回调里（src/client.tsx:117-124），注销函数只读那个闭包变量；容器先出现时 attachToContainer 调 disposeFallback?.()（watch-wire.tsx:96）时它还是 undefined，此后没有任何东西再拦一次。两条时间线本来独立：inputStatusBar 是容器 apply 时 provide 的服务，conversation.input.dock 是对话 UI 提供的槽位',
    fix: 'wireWatch 里记一个 attached 标志并把它交给 registerFallback（回调进来时先问「还需不需要」）；或让 registerFallback 接收一个 `stillNeeded()` 判据',
    test: '两种时序各测一次：容器先到/槽位先到，断言任何时刻「芯片 + 段」的总数不超过 1。注意本条的时序是在假 ctx 里模拟的——真实 harness 的 slots.inject 触发时刻我没核实（app.asar 打不开，读不到该实现）',
    case: { code: caseCode('wire-late-slot-chip'), target: '.pro-tester/cases/wire-late-slot-chip.test.ts', command: cmd('wire-late-slot-chip') },
    evidenceIndex: 4,
  },
  {
    title: 'FixWatchMenu 在「修复已停」时说「清单里 N 条都已经有结论了」——而摘要自己说还剩 pending 条没结论',
    kind: 'bug',
    severity: 'major',
    area: AREA_MENU,
    where: 'src/pro-tester/panel/watch-menu.tsx:32',
    repro: [cmd('menu-stopped-pending')],
    expected: '只在 pending === 0 时才说「都已经有结论了」；还有没结论的就照旧把清单列出来（可以补一句「已经停了，不再自动推」）',
    observed: 'domain 实测 state=stopped / pending=2 / total=3 / items=f_a,f_b；而菜单那条判据把它们送进 else 分支，渲染「清单里 3 条都已经有结论了。」——2 条没有任何结论时界面说全都有了',
    cause: '第 32 行的分支判据是 `summary.state === \'watching\' && summary.items.length > 0`，否则一律渲染第 46 行那句；但「停下」不清清单：domain/fix-watch.ts:45-52 直接用 pendingFixItems(run)，state=stopped（user-message / interrupted）时 pending 可以大于 0。菜单是 c68962fe 新增的文件，test/ 下零引用（grep 计数 0）',
    fix: '分支判据改成 `summary.pending > 0`（与 state 解耦），pending === 0 才说「都已经有结论了」；并照 FixWatchItem 的 initial* 给菜单加一个 initial 注入点，否则这条路径只能靠读源码来守',
    test: '见用例：一条钉住「停下来了但还有没结论的条目」这份摘要是真实存在的，一条钉住菜单那句话必须按 pending 判（今天红）',
    case: { code: caseCode('menu-stopped-pending'), target: '.pro-tester/cases/menu-stopped-pending.test.ts', command: cmd('menu-stopped-pending') },
    evidenceIndex: 5,
  },
  {
    title: 'package.json 加了 dsh-plugin-status-bar，pnpm-lock.yaml 没跟着更新：冻结锁文件的安装直接 ERR_PNPM_OUTDATED_LOCKFILE',
    kind: 'bug',
    severity: 'major',
    area: AREA_DEP,
    where: 'package.json:84',
    repro: ['rm -rf /tmp/lockcheck && mkdir -p /tmp/lockcheck && cp /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/package.json /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/pnpm-lock.yaml /tmp/lockcheck/ && cd /tmp/lockcheck && pnpm install --frozen-lockfile --ignore-scripts > /tmp/lockcheck/out.txt 2>&1; echo "pnpm exit=$?"; head -3 /tmp/lockcheck/out.txt'],
    expected: '锁文件与 package.json 一致：克隆下来 pnpm install --frozen-lockfile 能装出同一套依赖',
    observed: 'ERR_PNPM_OUTDATED_LOCKFILE … specifiers in the lockfile (…, "typescript":"^5.6.0") don\'t match specs in package.json (…, "dsh-plugin-status-bar":"github:vianvio/dsh-plugin-status-bar")；grep -c "status-bar" pnpm-lock.yaml = 0（锁文件被 git 跟踪，pnpm 提示 CI 默认就是 frozen）',
    cause: 'c68962fe 只改了 package.json 的 dependencies（第 84 行），没有跑 pnpm install 更新 pnpm-lock.yaml；仓库里也没有任何测试看过 dependencies（grep -rn "dependencies" test/ 无命中），所以这条漂移在测试里完全不可见',
    fix: '跑一次 pnpm install 把锁文件更新进去；另外按「容器是可选件」的口径考虑改成 peerDependencies + optional（npm pack 出来的 tgz 现在带着 github: 依赖，见证据：packed dependencies = {"dsh-plugin-status-bar":"github:vianvio/dsh-plugin-status-bar"}，消费方 npm install 会去拉 GitHub）',
    test: '一条不联网的守卫：package.json 的每个 dependencies 名字都要出现在 pnpm-lock.yaml 根 importer 里（今天红）',
    case: { code: caseCode('lockfile-matches-package'), target: '.pro-tester/cases/lockfile-matches-package.test.ts', command: cmd('lockfile-matches-package') },
    evidenceIndex: 8,
  },
  {
    title: 'install-profile.mjs 第 6 步（同伴插件核对）没有任何测试引用：这一步自己坏了，症状正是它要防的「少一块但不报错」',
    kind: 'test-gap',
    severity: 'minor',
    area: AREA_DEP,
    where: 'scripts/install-profile.mjs:124',
    expected: '缺同伴时打印缺了谁与装法、都在时打印都在；这三个条件（声明 / bundles / 已解包）有守卫',
    observed: '两条分支各跑一次都对：缺 → 「6/6 同伴插件：**缺 dsh-plugin-status-bar**…」；补齐 declared+bundles+node_modules → 「6/6 同伴插件：dsh-plugin-status-bar 都在 profile 里」。路径本身是对的，缺的是守卫：这条逻辑内联在脚本里、没有导出，宿主采集的事实也把它列为「没有任何测试引用过的源文件」',
    cause: '第 124-138 行的核对逻辑（manifest.dependencies[name] + manifest.dsh?.profile?.bundles + node_modules 目录）是脚本内的内联代码；将来 bundles 的路径改个名、或把 companions 取成自己的名字，结果不是报错而是静默打印「都在 profile 里」——安装脚本的历史事故（写死 profile 目录、旧 tgz 被按文件名猜）都是这个形状',
    fix: '把核对抽成可 import 的纯函数（manifest/bundles/exists → 缺失清单），脚本只负责打印；或把下面这条用例收进 test/（临时 profile，不碰本机真实 profile）',
    test: '用 mkdtemp 造一个假 profile（DSH_PROFILE_DIR 指过去）跑真脚本，断言缺同伴时点名了谁、给了装法',
    case: { code: caseCode('install-profile-companion'), target: '.pro-tester/cases/install-profile-companion.test.ts', command: cmd('install-profile-companion') },
    evidenceIndex: 6,
  },
  {
    title: '芯片那条测试的标题承诺了没断言的东西：展开面板（条目列表）零覆盖，而且组件没有能打开它的测试注入点',
    kind: 'test-gap',
    severity: 'minor',
    area: AREA_CHIP,
    where: 'test/fix-watch.test.ts:82',
    repro: [cmd('chip-panel-unasserted')],
    expected: '标题里说的「把没归宿的条目列出来」能被断言到（条目 id / 标题 / 位置）',
    observed: '那条测试只断言 /修复中/、/剩 2\\/3/、以及没有「停止监督」按钮（test/fix-watch.test.ts:87-89）；条目列表面板要 open 为真才渲染（watch-item.tsx:102、121-134），而 open 只能由点击设置——SSR 实测 HTML 里没有 f_a、也没有「还没归宿」，加 initialOpen: true 也一样（组件不认这个 prop）',
    cause: 'FixWatchItem 为「读不到状态」和「见过修复」都留了 initial* 注入点（第 42 行），唯独展开状态没有；而 react-dom/server 的 renderToStaticMarkup 渲染的是 non-interactive 树、不跑 effect（官方文档原文：renders a non-interactive React tree to an HTML string），仓库 devDependencies 里也没有 jsdom/happy-dom 之类的 DOM 环境——于是「用户真正要看的东西」这条路径今天连触发方式都没有',
    fix: '照已有的 initial* 做法加一个 initialOpen（或把面板内容抽成纯函数 watchPanelModel(summary) 再断），然后把 id/标题/位置钉进断言',
    test: '见用例：带 initialOpen 渲染芯片，断言条目 id 与标题出现在 HTML 里（今天红）',
    case: { code: caseCode('chip-panel-unasserted'), target: '.pro-tester/cases/chip-panel-unasserted.test.ts', command: cmd('chip-panel-unasserted') },
    evidenceIndex: 5,
  },
  {
    title: '同一份「还剩哪几条没结论」的清单在 watch-menu.tsx 与 watch-item.tsx 各写了一遍，措辞已经漂了（新抄的那份正是出错的那份）',
    kind: 'duplication',
    severity: 'minor',
    area: AREA_MENU,
    where: 'src/pro-tester/panel/watch-menu.tsx:35',
    expected: '清单只有一份实现：容器里的段与兜底芯片共用同一个组件/文案',
    observed: '两处命中同一句话的两个版本：watch-item.tsx:123「还没归宿的 N 条（要么修掉，要么写回"不修 / 需人工确认"）」vs watch-menu.tsx:35「还没结论的 N 条（要么修掉，要么用 tester_resolve 写回…）」；结尾句 watch-item.tsx:131「已推 K 次下一条…」vs watch-menu.tsx:43「每条都会有结论；做完清单就结束…」',
    cause: 'c68962fe 新建菜单时把芯片展开面板那块 JSX 抄了一份（同一份摘要、同一份 items.map、同一句收尾），两处各自演进；随之而来的后果是可以量到的：上面那条「都已经有结论了」的谎话只出现在新抄的这一份上——同一个东西两份实现，错只错在一份',
    fix: '把清单块抽成一个组件（例如 PendingList），watch-menu 与芯片面板共用；文案与分支判据都只剩一份',
    test: '纯结构判断，写不出可执行用例：仓库的 architecture-duplication.test.ts 是逐行正则守卫，看不见 JSX 里的重复。要机械化就得按句子扫（像那条 CASE_FIELD_DOC 守卫），或者先把清单抽成共享组件、再用「只有一处渲染它」来钉',
    evidenceIndex: 14,
  },
  {
    title: '入口测试的名字与断言对不上（说「两个挂载点」实为三个），而且它在产物这一层从来没走过「容器在」那条路',
    kind: 'test-gap',
    severity: 'nit',
    area: AREA_CHIP,
    where: 'test/client-entry.test.ts:85',
    expected: '标题与断言一致；产物层也钉住「容器在 → 只注册段、不注册兜底芯片」',
    observed: '标题「客户端半入口：两个挂载点与组件 id 一个不许少」而 MOUNTS/IDS 各三项（第 82-83 行）、文件头注释第 9 行也还写着「两个挂载点」；假 ctx 的 get: () => undefined 且没有 inject/effect（第 60-68 行），于是 c68962fe/5f250429 之后所有接线在产物层只覆盖了「容器不在 → 兜底芯片」这一条分支',
    cause: '第三个挂载点（conversation.input.dock）加进来时只改了清单没改名字；而假 ctx 的 get 永远回 undefined，等于把「容器在」这条分支从入口测试里排除了——覆盖它需要同时建模 ctx.effect 的注销（第一版没做回收时，5 秒轮询把进程拽住，超过 120 秒被移到后台 kill；补上注销后 26ms 跑完）',
    fix: '把标题与注释里的「两个」改成三个；再补一条带 get(\'inputStatusBar\') 的假 ctx：断言 slots.inject 不含 conversation.input.dock、容器侧 register 收到 label「修复中」，并在 t.after 里跑 ctx.effect 的注销',
    test: '见用例（今天绿：行为是对的，缺的是产物层这条断言）',
    case: { code: caseCode('entry-container-branch'), target: '.pro-tester/cases/entry-container-branch.test.ts', command: cmd('entry-container-branch') },
    evidenceIndex: 11,
  },
];

const result = {
  summary: '范围里两条提交的接线（watch-wire/watch-menu/依赖与安装）在测试上是空的：watch-wire.tsx 与 watch-menu.tsx 从未被任何测试加载（覆盖率报告里连行都没有），我按容器 v0.2.0 的真实段 API 写了 8 条 wireWatch 断言，其中 3 条红（卸载不撤段、修复完成后读失败又挂红字、槽位晚到会并排两份），另有菜单说谎（停止时仍说「都已经有结论了」）、依赖没进锁文件导致 pnpm 冻结安装失败两条实测问题。',
  commandsRun,
  findings,
  notes: '时效性核对：①定时器——用 node:test 的 mock timers 驱动 5 秒轮询，检索到官方文档 nodejs.org/api/test.html（Test runner / MockTimers：timers.enable + tick），并在本机 Node v24.16.0 上实测 setInterval 可模拟（8 条 wire 断言就是这么做出来的），不必真等；仓库现有测试一律不给假 ctx 传 effect，因此从没跑过轮询。②组件渲染——权威来源是 React 官方文档 https://react.dev/reference/react-dom/server/renderToStaticMarkup （react@19.3，原文：renders a non-interactive React tree to an HTML string），配实测：SSR 下菜单只能渲染「正在读…」、芯片面板拿 initialOpen 也打不开，仓库 devDependencies 里没有 jsdom/happy-dom，所以这两块要补测试得先加测试注入点（initial*）而不是硬上 DOM。③未核实项：真实 harness 的 slots.inject 触发时刻读不到（app.asar 打不开，不是目录），「槽位晚于容器」那条时序是假 ctx 里模拟的，已在该条 finding 的 test 里写明。另：install-profile 第 6 步我用临时 profile（DSH_PROFILE_DIR=/tmp/fakeprofile）跑过两次，没有碰本机 ~/.dsh/profiles/desktop；pnpm 检查在 /tmp/lockcheck 的 package.json+pnpm-lock.yaml 副本里跑，没有改动仓库。',
};

mkdirSync(`${ROOT}.pro-tester/results/run_7b8547f9`, { recursive: true });
writeFileSync(`${ROOT}.pro-tester/results/run_7b8547f9/probe-4.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log('written', JSON.stringify(result).length, 'bytes;', findings.length, 'findings;', commandsRun.length, 'commands');
