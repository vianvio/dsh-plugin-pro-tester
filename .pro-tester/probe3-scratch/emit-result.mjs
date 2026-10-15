/**
 * 把探针 3 的结论写成结果 JSON——用例代码直接从真跑过的用例文件里读，避免手抄转义出错。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const ROOT = '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester';
const OUT = `${ROOT}/.pro-tester/results/run_7b8547f9/probe-3.json`;
const code = (name) => readFileSync(`${ROOT}/.pro-tester/cases/${name}`, 'utf8');
const CASE = (name) => ({ code: code(name), target: `.pro-tester/cases/${name}`, command: `node --import tsx --test .pro-tester/cases/${name}` });

const AREA = '提交 5f250429（读失败只在见过修复之后才算故障）+ c68962fe（依赖里加状态条容器插件）的 watch 芯片/段/接线';

const commandsRun = [
  {
    command: 'git show --stat 5f250429 | head -40; echo ====; git show --stat c68962fe | head -40',
    exitCode: 0,
    output: '5f250429 改 4 个文件（watch-item.tsx / watch-segment.ts / watch-wire.tsx / test/fix-watch.test.ts，+69/-42）；c68962fe 改 8 个文件（含新增 watch-menu.tsx 50 行、watch-segment.ts 78 行、watch-wire.tsx 128 行，+313/-18）',
  },
  {
    command: 'node --import tsx .pro-tester/probe3-scratch/parity.mts',
    exitCode: 0,
    output: '同一批输入问两份实现（芯片 SSR vs segmentOf）8 行对照。关键三行：\n· 见过修复 + 读失败 → 芯片「修复进度读不到（宿主半没重启？）」｜段「修复进度读不到 / 宿主半没有上线（Unknown endpoint）」\n· 已停 + 认不出的原因(disabled) → 芯片「修复已停这次不该动手」｜段「修复已停 / undefined」\n· 修复完成 → 芯片「修复完成修复完成」｜段「修复完成 / 」',
  },
  {
    command: 'node --import tsx .pro-tester/probe3-scratch/finished-scenario.mts',
    exitCode: 0,
    output: '宿主判决: {"kind":"finish","reason":"all-resolved","note":"所有条目都有归宿了：监督关闭"}\n摘要: {"state":"finished","since":100,"nudges":0,"pending":0,"total":1,"items":[],"stopReason":"all-resolved","note":"所有条目都有归宿了：监督关闭"}\n芯片可见文字: "修复完成修复完成"\n芯片 tooltip(title): "所有条目都有归宿了：监督关闭"\n同一份摘要给容器段: {"id":"pro-tester-fix","order":30,"align":"start","label":"修复完成","status":"","tone":"pass","dot":true}',
  },
  {
    command: 'node --import tsx .pro-tester/probe3-scratch/dedup-audit.mts',
    exitCode: 0,
    output: '① 宿主 FixWatchSummary 8 字段 / 芯片 WatchSummary 8 字段 / 段 WatchSummary 8 字段；字段名集合：宿主-芯片 true，宿主-段 true；两份客户端副本逐字相同 true\n② 既轮询又读 /watch 的模块: 2 ["watch-item.tsx","watch-wire.tsx"]；POLL_MS 都是 5000\n③ 容器产物 client.js sha256 a0b2c47eef719364 / 22875 B；容器 DOT_COLORS {"idle":"#10b981","running":"#10b981","pass":"#10b981","warn":"#f59e0b","fail":"#ef4444"}；芯片 COLOR {"watching":"#e8a33d","finished":"#4caf7d","stopped":"#9aa0a6"}；watching/finished/stopped 三种状态全部 **分叉**（容器都画 #10b981）',
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/watch-chip-segment-parity.test.mts',
    exitCode: 1,
    output: 'ℹ pass 0 / ℹ fail 2\nexit=1\nAssertionError: 芯片那行要带上真原因，实际是「修复进度读不到（宿主半没重启？）」\nAssertionError: 段契约说 status 是 string，实际是 undefined',
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/watch-finished-text-once.test.mts',
    exitCode: 1,
    output: 'ℹ pass 0 / ℹ fail 1\nexit=1\nAssertionError: 这行里「修复完成」出现了 2 次：修复完成修复完成',
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/watch-tone-color-parity.test.mts',
    exitCode: 1,
    output: 'ℹ pass 0 / ℹ fail 1\nexit=1\nAssertionError: watching：芯片画 #e8a33d，容器段 tone=running 画 #10b981',
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/watch-single-source-guard.test.mts',
    exitCode: 1,
    output: 'ℹ pass 1 / ℹ fail 1\nexit=1\n✔ 摘要形状：宿主与客户端两份手抄的字段名一致\n✖ pro-tester/watch 只有一个 5 秒轮询 — AssertionError: 兜底芯片与容器段各轮询一次 = 同一份数据问两遍',
  },
  {
    command: 'node --import tsx --test .pro-tester/cases/watch-wire-lifecycle.test.mts',
    exitCode: 0,
    output: 'ℹ pass 1 / ℹ fail 0\nexit=0\n✔ 容器来了撤兜底、摘要清空撤段 (1.09ms)',
  },
  {
    command: 'grep -n "typeof value.stopReason" src/pro-tester/domain/fix-loop.ts; echo "--- 接线返回值没人用 ---"; grep -rn "BROKEN_SEGMENT\\|WatchWiring\\|void watch" src/ test/ --include=*.ts --include=*.tsx; echo "--- watch-wire 有没有测试 ---"; grep -rn "wireWatch" test/ | wc -l; echo "--- 容器对外类型 ---"; find /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar -name "*.d.ts" | wc -l',
    exitCode: 0,
    output: '233:    ...(typeof value.stopReason === \'string\' ? { stopReason: value.stopReason as FixLoopStopReason } : {}),\n--- 接线返回值没人用 ---\nwatch-segment.ts:59/75（BROKEN_SEGMENT 只在本文件用）\nwatch-wire.tsx:48 export interface WatchWiring / :61 返回值类型\nclient.tsx:130:  void watch;\n--- watch-wire 有没有测试 ---\n0\n--- 容器对外类型 ---\n0',
  },
  {
    command: 'for c in e5534b f85149 e8a33d d29922 4caf7d 3fb950 9aa0a6; do printf "#%s  %s 处: " "$c" "$(grep -rno "#$c" src/ --include=*.ts --include=*.tsx | wc -l | tr -d \' \')"; grep -rlo "#$c" src/ --include=*.ts --include=*.tsx | sort -u | tr \'\\n\' \' \'; echo; done',
    exitCode: 0,
    output: '#e5534b  4 处: settings-form.tsx watch-item.tsx watch-menu.tsx\n#f85149  1 处: theme.ts\n#e8a33d  5 处: checklist-actions.tsx settings-form.tsx watch-item.tsx\n#d29922  1 处: theme.ts\n#4caf7d  2 处: settings-form.tsx watch-item.tsx\n#3fb950  1 处: theme.ts\n#9aa0a6  10 处: checklist-actions.tsx settings-form.tsx theme.ts watch-item.tsx',
  },
  {
    command: "sed -n '121,134p' src/pro-tester/panel/watch-item.tsx; echo '-------- watch-menu.tsx:32-47 --------'; sed -n '32,47p' src/pro-tester/panel/watch-menu.tsx",
    exitCode: 0,
    output: '芯片展开面板：前一句「还没归宿的 N 条（要么修掉，要么写回"不修 / 需人工确认"）：」，尾句「已推 N 次下一条。每条都会有结论（修掉，或写回"不修/需人工确认"）；你在会话里说句话、或按停止，就不再推了。」\n容器菜单：前一句「还没结论的 N 条（要么修掉，要么用 tester_resolve 写回"不修 / 需人工确认"）：」，尾句「每条都会有结论；做完清单就结束。你在会话里说句话、或按停止，就不再推了。」，并且多一个芯片没有的空态分支「清单里 N 条都已经有结论了。」\n两处 items.map 行（id/title/where）逐字相同',
  },
  {
    command: 'grep -n "console.log(`[0-9]/[0-9]\\|装一次五步\\|步" scripts/install-profile.mjs | head -20',
    exitCode: 0,
    output: '22: * 所以装一次五步：构建 → 打包 → …\n77: 0/5 目标 profile\n82: 2/5 打包\n87: 3/5 覆盖 <profile>/_plugins\n110/111: 5/5 依赖声明\n132/137: 6/6 同伴插件',
  },
  {
    command: 'cat /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/package.json; echo ===; cat /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/index.js',
    exitCode: 0,
    output: 'version 0.2.0；exports 只有 "." ./index.js、"./client" ./client.js、./cordis.patch.yml、./package.json；**没有 types 字段**。index.js 只有 `export const name/inject/apply`（宿主侧空实现）→ 上游没有可 import 的段类型。',
  },
  {
    command: 'grep -n "DOT_COLORS" -A 8 /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js | head -20',
    exitCode: 0,
    output: '80:    var DOT_COLORS = {\n81:      idle: "#10b981",\n82:      running: "#10b981",\n83:      pass: "#10b981",\n84:      warn: "#f59e0b",\n85:      fail: "#ef4444"\n86:    };\n（client.js:362 `background: DOT_COLORS[item.tone] || DOT_COLORS.idle`；client.js:366 `if (item.status)` —— status 空/undefined 就不渲染）',
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "TypeScript 前端与后端各自声明一份接口类型、用 as 断言 unknown 转换，怎么做到单一来源与漂移检测" --count 5',
    exitCode: 0,
    output: '命中 5 条（LiteAdvanced）。相关说法（**博客级来源，非官方文档**）：1) 「大多数团队没做接口类型共享，前端靠文档手动写类型…两边更新不同步」建议共享类型包/生成类型；2) 「as 断言只是骗过编译器…滥用 as 等于自己把安全带解开」（https://m.blog.csdn.net/m0_51040189/article/details/161075678）。没有检索到 TypeScript 官方文档级的对应条目。',
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "React 状态到颜色映射表在多处重复实现 设计令牌 design token 单一来源 最佳实践" --count 5',
    exitCode: 0,
    output: '命中 5 条（LiteAdvanced），全为设计令牌科普/博客（**非官方文档**）：核心口径是「只有一个真相源」「给颜色起名，用名称调用，不写死数值」「改一处，全局自动更新」。没有找到 React 官方关于"状态→颜色映射表"的条目——按第一性原理：同一屏出现两个错误红就是这两条口径的反面。',
  },
];

const findings = [
  {
    title: '同一份摘要、同一句「读不到」，兜底芯片与容器段各写一套，已经给出不同的话（段的 status 还会是 undefined）',
    kind: 'duplication',
    severity: 'major',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:71 / src/pro-tester/panel/watch-segment.ts:55',
    repro: [
      'node --import tsx .pro-tester/probe3-scratch/parity.mts（同一批输入分别问芯片与 segmentOf）',
      'node --import tsx --test .pro-tester/cases/watch-chip-segment-parity.test.mts（失败即现象）',
    ],
    expected: '同一个 (summary, broken, seenFix) 下，芯片那行与容器段说的应当是同一句；段的 `status` 契约是 string，永远不该是 undefined。',
    observed: '见过修复 + 读失败：芯片写死「修复进度读不到（宿主半没重启？）」、真原因只在 title；段显示「修复进度读不到 / 宿主半没有上线（Unknown endpoint）」、丢掉那句提示。已停 + 认不出的原因（如 stopReason: disabled）：芯片显示 note「这次不该动手」，段的 status 是 undefined（容器 client.js:366 `if (item.status)` 直接不渲染，原因整条消失）。',
    cause: '「摘要 → 那句话」有两份实现：watch-item.tsx:71-77 把文案写死并在 title 挂原因；watch-segment.ts:59 用 `{...BROKEN_SEGMENT, status: broken.slice(0,40)}`、:68 用 `summary.stopReason ? LABEL[...] : (note ?? \'\')`——第三处同形代码在 domain/fix-loop.ts:213。取词判据不同（三元 vs `??`），所以认不出的 stopReason 在段上落到 undefined；domain/fix-loop.ts:233 的 normalizeFixLoop 只校验 `typeof stopReason === \'string\'`，任何字符串都能流到界面，这条分叉是可达的。',
    fix: '取词只留一处：段那份为准（watch-segment.ts:68 改成 `STOP_REASON_LABEL[stopReason] ?? note ?? \'\'`，与 domain/fix-loop.ts:213 同形），并让 `status` 兜底成字符串。芯片改成渲染同一张表（读失败时把 BROKEN_SEGMENT.label + 真原因一起显示，而不是写死「宿主半没重启？」）。并进段那份时要防的回归：芯片的 title 里原有真原因、段上原有 40 字截断，两条都得保住。',
    test: '对同一 (summary, broken, seenFix) 同时取芯片渲染文字与 segmentOf，断言两边的原因字符串一致、且 status 是 string。',
    case: CASE('watch-chip-segment-parity.test.mts'),
    evidenceIndex: 4,
  },
  {
    title: '修复完成时状态栏那行出现两次「修复完成」（同一句话两个家：STATE_TEXT 与 STOP_REASON_LABEL）',
    kind: 'duplication',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:84',
    repro: [
      'node --import tsx .pro-tester/probe3-scratch/finished-scenario.mts',
      'node --import tsx --test .pro-tester/cases/watch-finished-text-once.test.mts（失败即现象）',
    ],
    expected: '每次修复完成，状态栏只出现一次「修复完成」，紧随其后的应当是有信息量的 note。',
    observed: '芯片可见文字是「修复完成修复完成」（真链路上跑出来的，note「所有条目都有归宿了：监督关闭」被挤进 title）。同一份摘要给容器段只出现一次「修复完成」。',
    cause: 'watch-item.tsx:98 先渲染 `STATE_TEXT[summary.state]`（:37 定义 finished: \'修复完成\'），:85 的 head 又对 completed 状态取 `STOP_REASON_LABEL[summary.stopReason]`——domain/fix-loop.ts:55 里 all-resolved 的标签同样是「修复完成」；两处各存一份完成口径，拼在一起就是两个。',
    fix: '完成态只留一句：head 在 state === \'finished\' 时只渲染 note（或返回空串），文案表只保留 domain/fix-loop.ts 那一份；STATE_TEXT 与 STOP_REASON_LABEL 的重复口径收成一处。防的回归：别把 note 也一起弄丢（它是这句里唯一有信息量的部分）。',
    test: '走真链路（onTurnStopping → finish → stopFixWatch → fixWatchSummary）渲染芯片，断言可见文字里「修复完成」只出现一次。',
    case: CASE('watch-finished-text-once.test.mts'),
    evidenceIndex: 5,
  },
  {
    title: '状态 → 外观有两张表且已经分叉：容器那条路上三种状态画同一个绿点（芯片是橙/绿/灰），错误红还有两个值',
    kind: 'duplication',
    severity: 'major',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:35 / src/pro-tester/panel/watch-segment.ts:62',
    repro: [
      'node --import tsx .pro-tester/probe3-scratch/dedup-audit.mts（③ 把容器产物里的 DOT_COLORS 与芯片 COLOR 逐状态比）',
      'node --import tsx --test .pro-tester/cases/watch-tone-color-parity.test.mts（失败即现象）',
    ],
    expected: '文件头写的口径是「颜色即状态（进行中=橙、完成=绿、停了=灰）」；同一状态在芯片与容器段上应当是同一种颜色。',
    observed: '芯片 COLOR = watching #e8a33d / finished #4caf7d / stopped #9aa0a6；容器 DOT_COLORS = idle #10b981 / running #10b981 / pass #10b981 / warn #f59e0b / fail #ef4444。segmentOf 给的是 running/pass/idle → 三种状态在状态条上全是同一个绿点（#10b981），色调表里的 warn #f59e0b（正是芯片那个橙）一次都没用到。另外错误红有两个值：watch-item.tsx:73-74 与 watch-menu.tsx:26 用 #e5534b，panel/theme.ts:18 的 COLORS.bad 是 #f85149——而 theme.ts:4-8 写明「错误红必须处处一致」。',
    cause: '同一概念两份表：watch-item.tsx:35 的 `COLOR`（hex）与 watch-segment.ts:63-69 的 `tone`（词汇表），两边没有共同来源；段那侧的颜色又由容器产物决定（client.js:80-86 + :362），我们选了 tone 却没核过它画出来是什么色。',
    fix: '状态 → 外观合成一张表（放 watch-segment.ts，tone 与 hex 一起定义），芯片从它取色；色调按容器的 DOT_COLORS 反查着选（watching 要橙就得给 warn），或者改成容器的自定义段（`component`）保住自己的灰。错误红统一用 theme.ts 的 COLORS.bad，并顺手把 settings-form/checklist-actions 那几处硬编码也并过去。防的回归：容器是可选件，芯片那条路不能依赖容器在场。',
    test: '把容器产物里的 DOT_COLORS 解出来，对每个状态断言 芯片颜色 == DOT_COLORS[segmentOf(summary).tone]，并断言三种状态的颜色互不相同。',
    case: CASE('watch-tone-color-parity.test.mts'),
    evidenceIndex: 6,
  },
  {
    title: '客户端把宿主摘要形状手抄成两份（今天字段名一致，但边界是 `as WatchSummary | null`，漂了没人报）',
    kind: 'duplication',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:23 / src/pro-tester/panel/watch-segment.ts:19',
    repro: [
      'node --import tsx .pro-tester/probe3-scratch/dedup-audit.mts（① 三份形状逐字段对照）',
      'node --import tsx --test .pro-tester/cases/watch-single-source-guard.test.mts（形状那条今天通过）',
    ],
    expected: '一个形状只有一份声明：权威在 src/pro-tester/domain/fix-watch.ts:23 的 FixWatchSummary（宿主产出方）。',
    observed: '两份客户端副本逐字相同（8 字段），与宿主那份字段名也一致——今天没分叉，但是三份手抄：宿主 state 写 `FixLoopState[\'state\']`，客户端写 `\'watching\' | \'finished\' | \'stopped\'`。',
    cause: 'watch-item.tsx:23 与 watch-segment.ts:19 各写一份，取值处是 `(await call(\'pro-tester/watch\')) as WatchSummary | null`（watch-item.tsx:52、watch-wire.tsx:85、watch-menu.tsx:19 三处都这么转）——从 unknown 断言，类型检查没有可对照的另一侧，宿主改名/加字段时三份会静默漂（旧版正是靠人眼同步）。',
    fix: '两份手抄换成一行 type-only import：`import type { FixWatchSummary } from \'../domain/fix-watch.js\'`（`import type` 不进客户端产物，bundle-purity 守卫仍成立），或者把形状下沉到 domain 里一个不 import 运行时模块的文件。防的回归：保留「字段名与宿主一致」这条守卫用例。',
    test: '按键集把两端点回执的键与客户端声明的字段逐个比（今天是回归守卫；漂了就红）。',
    case: CASE('watch-single-source-guard.test.mts'),
    evidenceIndex: 7,
  },
  {
    title: '同一个端点两个 5 秒轮询：兜底芯片自己 setInterval 一遍，wireWatch 的 sync 又一遍（容器不在时同一份数据问两遍）',
    kind: 'duplication',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:34 / src/pro-tester/panel/watch-wire.tsx:36',
    repro: [
      'node --import tsx .pro-tester/probe3-scratch/dedup-audit.mts（② 数既 setInterval 又读 /watch 的模块）',
      'node --import tsx --test .pro-tester/cases/watch-single-source-guard.test.mts（轮询那条失败即现象）',
    ],
    expected: '一份数据一个轮询：容器在不在都该由接线那一份去读，芯片只渲染拿到的摘要。',
    observed: '既 setInterval 又读 \'pro-tester/watch\' 的模块有 2 个（watch-item.tsx、watch-wire.tsx），两处 POLL_MS 都是 5000；src/client.tsx:118-125 的 registerFallback 只把 call 传下去，于是容器不在时芯片与接线各读各的，两边的 last/broken/seenFix 可以不一致（芯片读到、接线读失败时，同一时刻一个显示数据、一个显示故障）。',
    cause: '两份「读摘要 → 决定显示什么」：watch-item.tsx:50-67 的 refresh/useEffect 与 watch-wire.tsx:83-92 的 sync + :123-127 的 effect，判据（seenFix、broken）在两边各维护一份，watch-wire 手里的 last/broken/seenFix 从未传给芯片。',
    fix: '轮询只留 wireWatch 一份：把 last/broken/seenFix 作为 props 传给 FixWatchItem（client.tsx 的 registerFallback 里已经在传 call），芯片退化成纯渲染；POLL_MS 只保留一处。防的回归：兜底芯片在容器缺席时仍要能显示与撤下（用例 watch-wire-lifecycle.test.mts 已把这条时序钉住）。',
    test: '数「既轮询又读 /watch 的模块」必须只有一个；或运行接线后断言 call 在 5 秒里只被调用一次。',
    case: CASE('watch-single-source-guard.test.mts'),
    evidenceIndex: 7,
  },
  {
    title: '「还剩哪几条没结论」的面板在两个文件里各渲染一遍，标题与尾句已经分叉（容器菜单还多一个空态分支）',
    kind: 'duplication',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-item.tsx:121 / src/pro-tester/panel/watch-menu.tsx:32',
    repro: [
      "sed -n '121,134p' src/pro-tester/panel/watch-item.tsx; echo '-------- watch-menu.tsx:32-47 --------'; sed -n '32,47p' src/pro-tester/panel/watch-menu.tsx",
    ],
    expected: '同一个摘要点开之后，芯片展开面板与容器菜单说的是同一件事、同一句话。',
    observed: '前一句：「还没归宿的 N 条（要么修掉，要么写回"不修 / 需人工确认"）：」vs「还没结论的 N 条（要么修掉，要么用 tester_resolve 写回"不修 / 需人工确认"）：」；尾句：「已推 N 次下一条。每条都会有结论（修掉，或写回"不修/需人工确认"）…」vs「每条都会有结论；做完清单就结束。…」；容器菜单还有一个芯片没有的分支「清单里 N 条都已经有结论了。」（芯片在 finished/stopped 时只渲染 summary.note）。两处 items.map 的 id/title/where 行逐字相同（只有 padding 2px 与 3px 的差别）。',
    cause: '同一块列表体写了两遍：watch-item.tsx:121-134 与 watch-menu.tsx:32-47，各自带一份文案与空态判据；c68962fe 加容器菜单时是照着芯片那份抄的，抄的时候把措辞改了却没回头统一。',
    fix: '抽一个 `FixPendingList({ summary })`（清单体 + 尾句 + 空态一份），芯片展开面板与容器菜单都渲染它；两份壳只保留各自的容器样式。防的回归：清单体里用到的 `summary.pending/total/nudges` 都来自同一份摘要，别再在壳里重算。',
    test: '对同一摘要分别渲染两个壳，断言里面那段清单文字逐字相同。写不出断言用例的原因：FixWatchMenu 的内容只在其 effect 里取数（SSR 只能渲染到「正在读…」那一帧），要有 DOM 渲染器才能断言；本条只给上面那条 source 对照命令。',
    evidenceIndex: 11,
  },
  {
    title: 'c68962fe 加出来的接线返回值没人消费：client.tsx 只写 `void watch;`，WatchWiring/attachToContainer 是死接口（BROKEN_SEGMENT 也只剩本文件在用）',
    kind: 'dead-code',
    severity: 'minor',
    area: AREA,
    where: 'src/client.tsx:130 / src/pro-tester/panel/watch-wire.tsx:48',
    repro: ['grep -rn "BROKEN_SEGMENT\\|WatchWiring\\|void watch" src/ test/ --include=*.ts --include=*.tsx'],
    expected: '要么这个返回值是唯一入口（由它统一画兜底与段），要么它不存在。',
    observed: 'watch-wire.tsx:61 返回 WatchWiring，:48 定义它，:94 的 attachToContainer 只能从返回值拿到；全仓库唯一的使用点是 client.tsx:130 的 `void watch;`（真接线发生在 watch-wire.tsx:109 的 ctx.inject 回调里）。BROKEN_SEGMENT 在 5f250429 之后 watch-wire 不再 import，只剩 watch-segment.ts:59 自己用，却仍是 export。',
    cause: 'c68962fe 把接线做成"返回一个 attachToContainer"的形状，但容器上线是 ctx.inject 回调驱动的，返回值天然没人需要——接口留下了、消费者没出现；同一提交里 BROKEN_SEGMENT 的最后一个外部用户被删掉，export 没跟着收。',
    fix: '删掉返回值与 WatchWiring/attachToContainer（接线只走 ctx.inject），或者按上面第 5 条把它变成唯一入口（芯片的数据也从它来）——两种改法都能消掉这个死接口；BROKEN_SEGMENT 收回 export。',
    test: '没有可断言的运行时行为（没人调用的接口不会跑）；给的是能跑的观察命令：grep 出 `void watch` 与三处定义，确认没有别的引用。',
    evidenceIndex: 9,
  },
  {
    title: '同一次安装的步骤编号有两套：0/5…5/5 之后接 6/6，头部注释还写「装一次五步」',
    kind: 'implementation',
    severity: 'nit',
    area: AREA,
    where: 'scripts/install-profile.mjs:132',
    repro: ['grep -n "console.log(`[0-9]/[0-9]\\|装一次五步\\|步" scripts/install-profile.mjs | head -20'],
    expected: '同一次安装只有一套编号（要么全 /5，要么全 /6）。',
    observed: '脚本先打 0/5、2/5、3/5、5/5，c68962fe 加的同伴核对打的是 6/6；:22 的注释仍是「所以装一次五步」。',
    cause: 'c68962fe 在 install-profile.mjs 尾部加了第 6 步（:124-138），编号写成 x/6 而没有回头改前面那串 x/5 与头部注释——同一次安装的步骤总数有两个说法。',
    fix: '把 0/5…5/5 全改成 x/6、注释改「六步」；或按顺序把同伴核对并进第 5 步的收尾输出。',
    test: '读脚本源码断言 `/([0-9])\\/([0-9])/` 的分母只有一个取值（今天是 5 与 6 两个）。',
    evidenceIndex: 12,
  },
  {
    title: '测试缺口：watch-wire.tsx（128 行接线：兜底↔容器互换、seenFix、撤段、计时器生命周期）零用例——上面几条分叉就是从这里漏出去的',
    kind: 'test-gap',
    severity: 'minor',
    area: AREA,
    where: 'src/pro-tester/panel/watch-wire.tsx:57',
    repro: [
      'grep -rn "wireWatch" test/ | wc -l   # → 0',
      'node --import tsx --test .pro-tester/cases/watch-wire-lifecycle.test.mts  # 补上的用例：今天通过',
    ],
    expected: '兜底与容器的互换、"没读到修复就不注册段"、"摘要清空就撤段"、计时器挂在 ctx.effect 上——每条都有用例。',
    observed: 'test/ 里没有任何文件 import wireWatch（0 处），fix-watch.test.ts 只覆盖 segmentOf 与芯片 SSR；接线的四条时序全靠 c68962fe 的注释描述，容器互换、撤段、计时器卸载都没被跑过。',
    cause: 'c68962fe 新增 watch-wire.tsx 128 行时只补了 test/architecture-duplication.test.ts 的一行豁免（:73 `/SegmentTone/` 放行），没有给接线本身写用例。',
    fix: '把 .pro-tester/cases/watch-wire-lifecycle.test.mts 收进 test/（用假 ctx + setInterval 替身，手动 tick），并补一条「两侧数据一致」的用例把第 1/5 条分叉钉住。',
    test: '假 ctx（get/inject/effect）+ setInterval 替身，断言：兜底先注册、容器来了撤兜底、没读到时 register 不被调用、读到修复后 register、读到 null 后 unregister。',
    case: CASE('watch-wire-lifecycle.test.mts'),
    evidenceIndex: 8,
  },
];

const result = {
  summary:
    '5f250429/c68962fe 这一圈把「修复进度」做成了两条显示路径（兜底芯片 + 容器段），但判据抄了两份：同一份摘要两边给出不同的话（读失败文案不同、认不出的 stopReason 在段上是 undefined）、完成时芯片打出「修复完成修复完成」、三种状态在容器那条路上是同一个绿点、同一端点两个 5 秒轮询；摘要形状还有三份手抄（今天字段名一致，靠 `as` 断言兜着）。',
  commandsRun,
  findings,
  notes:
    '范围内核对过的部分：① 「上游是否已有共享实现」——已安装的同伴包 dsh-plugin-status-bar 0.2.0 对外只有 index.js/client.js，没有任何 .d.ts（find 到 0 个），段契约只在它的 README 里，所以段形状没法 import，只能在自己的仓库里做单一来源并把它的 DOT_COLORS 当外部契约记下来；② 弃用核对：本次没有依赖到已弃用 API（React 19.3 的 renderToStaticMarkup 仍是 react-dom/server 的现行导出，用例在用），未做进一步检索；③ 时效性检索用宿主给的两条命令跑了（见 commandsRun 最后两条），命中的都是博客级来源（CSDN/掘金/设计令牌科普），没有官方文档级依据，检索结论只作旁证，结论本身仍以本机实测为准。未验证的怀疑（仅静态，未跑）：watch-wire.tsx:111 假设 `ctx.inject` 回调的 scope 带 `effect`（ClientCtx 里是可选字段）；若真宿主不给，容器下线时那段段不会被注销——这条要读 DSH 框架源码才能定，不在本次范围内。用例文件落在 .pro-tester/cases/ 下（5 个），分析脚本在 .pro-tester/probe3-scratch/ 下（3 个，commandsRun 里可原样重跑）。',
};

mkdirSync(new URL('.', `file://${OUT}`).pathname, { recursive: true });
writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(`写到 ${OUT}（${Buffer.byteLength(JSON.stringify(result))} B，${findings.length} 条发现，${commandsRun.length} 条命令）`);
