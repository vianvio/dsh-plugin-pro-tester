# dsh-plugin-pro-tester · 代码结构

这份文档描述代码**怎么组织的**：分层、依赖规则、模块地图、数据流、守卫测试与扩展点。
功能与方案（策略怎么工作、报告长什么样）见 [`design.md`](./design.md)。

---

## 一、分层总览

```
入口      src/index.ts（宿主）              src/client.tsx（浏览器）
装配      host/            skill + 工具 + RPC 通道
接口      tools/ 九个工具   panel-rpc/ 19 个端点        panel/ 浏览器界面
执行      dispatch/ 并行分派    git/ 只读提交记录
事实      analysis/ 按策略采集客观事实（规模 / 依赖 / 重复 / 测试面 / 可删减）
持久化    persistence/ run 的落盘与变更
呈现      reporting/ 报告 / 状态 / 详情 / 跨方向汇总
领域      domain/ 纯类型 + 证据纪律 + 策略类型 + 标签 + 阶段
方法      method/ 方法论：总纲 + 每个分析方向的 skill + 时效性核对的文案 + 提示词/报告共用的文本小工具（text.ts）
共享      utils/  从 plugin-shared 复制进来的最小集合（vendored，见 src/utils/README.md）
```

## 二、依赖规则

依赖**只能向下**，由 `test/architecture.test.ts` 逐文件核对：

| 层 | 允许的包 | 允许依赖的内部层 |
| --- | --- | --- |
| `domain/` | 无 | 仅 domain |
| `method/` | 无 | 无 |
| `analysis/` | `node:*` | domain、method、analysis |
| `persistence/` | `node:*`、`@deepseek-ai/dsh-atomic-write` | domain、persistence |
| `git/` | `node:*` | domain、analysis、git |
| `dispatch/` | 无 | domain、persistence、method、analysis、reporting、dispatch |
| `reporting/` | 无 | domain、method、reporting（纯渲染，谁都依赖它、它谁也不依赖上层） |
| `tools/` | `@deepseek-ai/dsh-tools` | domain、persistence、git、dispatch、reporting、method、analysis、tools |
| `panel-rpc/` | 无 | 同上 + panel-rpc |
| `host/`（含 `src/index.ts`） | `node:*`、`@deepseek-ai/*` | 全部内部层 + utils |
| `panel/`（含 `src/client.tsx`） | `react`、`react-dom` | domain、method、panel + utils |
| `utils/`（vendored 共享代码） | `node:*`、`react`、`react-dom` | 仅 utils（不参与业务分层） |
| `types/`（上游缺类型的垫片） | 无 | 无（纯 `declare module`，谁也不许运行期 import 它） |

两条补充规则：

* **`import type` 不计入耦合**（但 `host/` 与 `panel-rpc/` 禁止反向依赖 `panel/`，含 `import type`，跨端类型下沉至 `domain/`）——面板可借 `git/parse.ts` 的类型而不把宿主代码带进浏览器产物；
* **运行期 ESM 图无环且客户端半不许出现 `node:` 或 `@deepseek-ai/*` 的运行期 import**——由 `test/architecture.test.ts` 守卫（Tarjan SCC 环检 + 客户端可达图扫描）。

## 三、模块地图

```
src/index.ts                    宿主入口：inject、加载日志、apply → host/install
src/client.tsx                  客户端入口：三个挂载点 + RPC 失败翻译
src/pro-tester/
  host/
    install.ts                  装配：注册 skill、九个工具、/pro-tester 通道
    services.ts                 可选服务安全读取（ctx.get；读不到不抛）
    model-selection.ts          读 DSH modelSelection 投影的最新选择，统一覆盖一次性 / 常驻子代理的模型路由
    main-session.ts             空白主会话先开始真实回合，等它正式建立后才派子代理
    agents.ts                   「这个会话的活代理是哪一个」的唯一答案（派探针的父代理 / 投消息的目标）
    diagnostics.ts              构建标记、版本、产物 mtime、日志
    notify.ts                   把待检查清单投进主对话（agents 服务 + agent.inject）
    case-io.ts                  「跑用例」的 IO 边缘适配器（落盘 + 子进程），由 install 注入 dispatch/run-case
    result-file.ts              读交付文件的宿主侧适配器（相对路径的锚 = 本次 run 的范围根），注入 dispatch
    agent-run.ts                按会话找到那份 run（与那个活 agent）；读不出来一律当没有
    fix-loop.ts                 修复监督：拦住这一轮草草结束，直到每条问题都有归宿（只针对点过开始修复的会话）
    resident.ts                 平台侧：起常驻子代理 / 追问 / 收干净（唯一跟平台形状绑在一起的地方）
    reuse.ts                    续话子代理的名册（TTL/上限）+ 追问 + 等结果文件 + 收干净
    panel-wiring.ts             面板通道那条路的依赖装配（install.ts 保持只剩接线）
    run-control.ts              一次测试的「停止」开关：共享可中止 signal + 子代理句柄登记 + 全部关闭
    temp-clean.ts               收尾清理的 IO：删 `<范围根>/.pro-tester/` 与本次探针的会话记录（判据在 domain/temp-files.ts）
    report-io.ts                报告落盘的 IO 边缘适配器（mkdir + writeFile），由 install 注入 tester_report 与面板「复制报告」（路径判据在 domain/report-file.ts）
  domain/
    run-session.ts              诊断主会话的绑定判据：已绑定的 run 禁止改投其它 session
    types.ts                    Run / Task / Finding / Evidence / Checklist / 上限常量（范围转出 scope.ts、用例转出 case.ts）
    task.ts                     探针任务的形状（Task / TaskState / TASK_STATES），types.ts 转载（状态名单是唯一来源）
    governance-cases.ts         用例清单：一条用例的形状、规整、规范落点、该不该留在项目目录里
    nudge-text.ts               「该催它继续了」那条正文（一次只推一条）
    fix-watch.ts                结构化监督状态（还剩几条/都在哪/拦了几次；芯片与面板读同一份）
    fix-loop.ts                 修复监督的判据（武装 / 解除 / 催办正文；纯函数，好测）
    reuse.ts                    什么时候复用同一个子代理（key 即规则）+ 追问正文（逼它面对变化）
    task-name.ts                派出去的子代理叫什么：范围 + 这件事（占位标题"未命名的一次测试"不进名字）
    governance-verdicts.ts      治理的三条达标判词（场景全覆盖 / 端到端 ≥70% / 总覆盖 ≥85%）
    governance.ts               测试方案治理的判据：场景覆盖、缺口、覆盖率目标（70%/85%）、达标判词
    temp-files.ts               中间文件的判据：什么算临时（`.pro-tester/`）、缩写命令怎么认、清理结果怎么说
    report-file.ts              报告落在哪：`<范围根>/.pro-tester/reports/<run id>.md` + 报告文件的读写契约（IO 在 host/report-io.ts）
    scope.ts                    范围：形状（RunScope / ScopeTarget / TargetSelection）+ 构造（buildScope）+ 说法（describeScope / describeTargets）
    case.ts                     用例的形状（TestCase / CaseRun / CaseOutcome）与规则：什么算能跑、跑过没有、抓住了还是通过了
    evidence.ts                 证据纪律：evidenceLevelOf / isDecisive / isReproducible / clipOutput + 等级文案（已验证 / 仅静态，面板与报告共用）
    finding.ts                  标签、排序、记分卡（面板与报告共用同一份）
    run.ts                      EMPTY_RUN / PHASES / phaseFor / syncPhase / 任务结局与统计 / 方向名（宿主、自定义探针）
    strategy.ts                 策略类型：StrategyId / StrategyText / Strategy
    checklist.ts                待检查清单的判断：排序、状态统计、两个集合（要复核 verifyTargets / 要修复 fixTargets）
    fix-request.ts              「开始修复」那条消息的正文：谁进工单（消费 fixTargets）、逐条只给索引 + 报告路径、场景已变怎么说明、有上限时先保住谁
    plan.ts                     测试方案的类型与判据（能跑、落到哪、跑过没有）
    redact.ts                   抹掉会进交付物的密钥（与 vendored utils/diag.ts 同规则；test/redaction.test.ts 盯着两边不分叉）
    skip-dirs.ts                往下扫源文件跳过的目录（git 与 analysis 读同一份）
    panel-endpoints.ts          面板端点唯一名单（客户端半与宿主半都读它）
    panel-payload.ts            面板读侧那条载荷契约：只送画得出来的字段（tasks 白名单，提示词不过线）+ 版本号
  method/
    skill.ts                    总纲：纪律（含时效性核对）、问题类别（清单只有一份）、工作流、报告结构、阶段表
    strategies.ts               各方向的 skill 文本（与 tester_strategies 同源；张数随策略表走）
    freshness.ts                时效性核对的"怎么做"：探针提示词里那段检索命令的渲染（路径由 analysis/web-scripts.ts 给）
    text.ts                     提示词与报告共用的文本小工具（fence：挑比内容更长的围栏，免得被内容里的 ``` 关掉）
    contract-check.ts           「交回之前先自己校一遍」那段正文（探针与复核共用；没校验器时给手检清单）
  analysis/
    types.ts                    FactScope / Fact / FactProvider
    fs.ts                       源文件遍历、仓库根识别（跳过清单来自 domain/skip-dirs.ts）
    gitignore.ts                `.gitignore` 过滤（git check-ignore + 忽略目录剪枝 + 可观测报告）与 `where` 位置解析
    location-gate.ts            确定性假阳性闸门（核验 `where` 文件存在性、行号越界与范围归属，fail-open）
    repo-config.ts              被测仓库可选配置（`.pro-tester/config.json`：忽略目录、阈值、默认方向、runner、超时）
    scope.ts                    范围 → 事实作用域（targets / paths / 全仓）
    json-contract.ts            随包资产（schema + 校验器）的路径解析（产物/源码两种布局；找不到就如实说没有）
    result-path.ts              「交付文件写哪」的纯判据：从正文/声明里认出路径、只认本次 run 的目录
    result-file-io.ts           读交付文件的唯一一处磁盘那一半（陈旧的不算、空文件不算、读不到说清哪一种）
    collect.ts                  采集器 + 事实渲染（失败也留一条事实）；一次采集共享同一份文本缓存
    registry.ts                 策略注册表：skill + facts 的绑定、方向查找
    reads.ts                    读源码的唯一入口：读不了如实报原因 + 一次采集只读一次盘
    tokenize.ts                 行号保持的掩码/说明符/行号（注释与字面量里的代码不算代码）
    scan.ts                     词法扫描核心（注释/字符串/模板/正则状态机；模板的 `${…}` 插值是代码，不掩）
    entries.ts                  运行期入口的发现（package.json / 构建 entryPoints / 惯例目录）：测试面与可删减事实共用一份
    deletion.ts                 可删减的形状判据：导出符号、引用索引、可达性、自成一圈的簇、单实现者的抽象
    residue.ts                  残留痕迹：标记、被注释掉的代码、纯转发文件、只剩注释的空壳
    suite-scan.ts               `.pro-tester/cases/` 实时磁盘盘点：规范头、碎片/同模块重叠与野生残留检测
    facts/suite.ts              测试套件治理面事实：`.pro-tester/cases/` 盘点、场景覆盖、重复碎片与规范卫生
    facts/size.ts               wc -l + 顶层声明数
    facts/deps.ts               import 边、目录边、环、外部包
    facts/duplicates.ts         相同文件、同键映射块、重名导出
    facts/tests.ts              测试清单/断言数、零断言、未被测试引用的源文件
    facts/patterns.ts           职责与协作：抽象←实现数、条件分派热点（区分生产/测试）、模块级可变状态、入度/双向依赖
    facts/logs.ts               日志与排查链路：调用点/级别、静默 catch、固定文案、有 IO 却零日志的文件
    facts/structure.ts          目录结构：顶层目录与文件数、散落文件、命名混用、过深嵌套
    facts/perf.ts               性能形状：同步 IO、循环里 await/线性查找、模块级可变容器与写入点、整份读入、深拷贝、循环拼接
    facts/deletable.ts          可删减：入口、从入口走不到的文件（只被测试引用的 / 自成一圈的簇）、名字在别处出现、导出符号的引用面、单实现者的抽象、残留痕迹
    facts/handles.ts            生命周期：常驻定时器（含 unref 判定）、长连接与子进程创建点、进程级订阅、ctx.effect 返回值、释放面调用点
    facts/safety.ts             安全线索：危险 API、拼出来的命令、密钥字面量（只留前缀）与进日志的敏感值、危险默认值
    facts/contracts.ts          对外契约：包的对外面、版本范围 vs 实装、公开导出面、协议定义点、弃用与版本副本
    imports.ts                  扫源码文本的共用件（转出 tokenize/reads 的旧入口）
    report.ts                   事实输出的两条共用格式：截断要如实说、读不了的文件要列出来
    web-scripts.ts              探针能用哪条检索命令（环境变量 → 自带 skills/，**没有第三个来源**）+ webRecipeNow：宿主递给 dispatch 的检索配方
  persistence/
    config.ts                   插件自己的开关文件（~/.agent-mesh/pro-tester/config.json；环境变量是覆盖）
    home.ts                     状态落在哪：**按会话隔离**（runs/<会话 id>.json；MESH_PRO_TESTER_HOME 可覆盖）
    log-sink.ts                 宿主脱敏诊断日志的按日 JSONL 持久化落盘（logs/host-YYYY-MM-DD.jsonl，5MB 轮转）
    stores.ts                   会话 → RunStore 的唯一取用口（工具按 exec.agent、面板按 sessionId）
    mutations.ts                所有对 run 的写入：事件/任务/证据/发现/阶段（转出 events/evict）
    report-state.ts              报告交付在 run 上的状态：`reportPath` / `reportWrittenAt` / `reportAt`（`markReported` 推阶段、`rememberReport` 只记落点）
    events.ts                   时间线事件与环形缓冲上限
    governance-store.ts         按仓库存的治理状态（`governance/<仓库 key>.json`；原子写、读坏当空白）
    evict.ts                    证据上限的驱逐策略：引用跟着清、通知合并（不刷爆事件缓冲）
    write-queue.ts              落盘队列：同一 tick 的多次写合并成一笔（写放大）
    evidence-file.ts            证据旁路文件（append-only JSONL）：run 主体不再随每次 mutate 重写证据输出
    prompt-file.ts              探针提示词的旁路文件（append-only）：重派任务要读回它，所以只追加不重写
    run-delta.ts                增量表示：标量/keyed 数组/事件各自怎么算"这次改了什么"
    run-journal.ts              增量日志 + 按需快照：读=快照+重放，写=只 append 一条增量
    run-sidecars.ts             两个旁路文件的读写与追踪（证据输出、提示词）
    normalize.ts                旧文件兼容 + 形状/枚举校验（坏 run 不当成正常 run）+ 读盘脱敏（老证据里有明文）
    run-store.ts                读盘、原子写、串行化、快照、启动残局清理；读盘失败如实留痕
  git/
    exec.ts                     只读 git 执行
    parse.ts                    porcelain / 分支 / 提交的类型与解析
    scan.ts                     仓库扫描（一个仓库坏掉不影响别的；独立仓库并发）
    selections.ts               「哪些勾选是合法的」唯一判据（工具与面板共用）
    targets.ts                  选择 → 具体提交与文件；失败如实留 error（不把失败吞成空列表）
  dispatch/
    seam.ts                     子代理接缝与分派类型（不 import DSH 类型）
    start.ts                    「派一批探针」这条编排（面板与工具共用）；失败原因走 store.mutate 记进 run
    schema.ts                   子代理"命令记录"的 JSON Schema 片段（探针与复核共用一份）
    provider.ts                 选提供方；并行能力判据（面板与工具同一份）
    prompt.ts                   探针提示词：范围 + 方向 skill + 事实 + 纪律 + 输出契约
    absorb.ts                   回收子代理结果：证据优先、等级不能被声称抬高；复核结果只写清单
    pool.ts                     并发池、失败隔离、按策略采集事实并归档、复核任务同池（事实按提供方去重）
    reuse-run.ts                复用分支：命中名册 → 投追问 → 等结果文件；任何一步不成立就新起
    cleanup.ts                  一批跑完之后的收尾清理（删中间文件与探针会话记录，落一条时间线）
    worker.ts                   一条任务的执行；**写 run 一律 deps.mutate + 任务 id**（见下）
    check.ts                    复核任务的封闭契约：提示词 + CHECK_OUTPUT_SCHEMA + 任务展开（结论四种：fixed/unfixed/unclear/obsolete）
    start-run.ts                「新建一次测试」这条用例（工具与面板共用）：范围 → 建 run → 开跑事件
    run-case.ts                 「跑一条发现的用例」这条用例：默认落点/命令、真实执行、证据归档、等级只由真跑推
    deliver-report.ts           **报告交付的唯一一份编排**（读旧内容 → 渲染 → 写盘 → 记落点/阶段 → 按内容再渲染一次，
                                 并按路径串行化）；`tester_report` 与面板「复制报告」都只调它，差异只有 advancePhase 一个参数
    verify.ts                   复核分批与自动接续（面板与工具同一条）
    verify-jobs.ts              复核轮次的槽位：只允许一轮、放掉的轮次不许复活
    salvage.ts                  从子代理的自由文本里把契约 JSON 捞回来（驱动没按契约交回时）
    delivery.ts                 「结果怎么回来的」优先级：**文件 → 结构化回传 → 文本捞回**（真事故：32 KB 参数转义坏了，盘上那份却是好的）
    self-check.ts               「先自校」那段正文按任务装配：一任务一个交付文件、渲染归宿主、没注入也要说
  reporting/
    markdown.ts                 报告渲染（分区 + 汇总 + 主次 + 待检查项 + 附录）
    receipt.ts                  出报告的**回执**（路径 + 大小 + 分区计数 + 未执行的方向）与面板「复制报告」的落盘：进对话的只有路径，不是报告正文
    blocks.ts                   一条发现/一条证据渲染成 Markdown 块（`redactedEvidence` 是证据文本的唯一出口）
    cluster.ts                  跨方向汇总：按文件聚簇、印证、排序、方向覆盖（未跑的方向也列出）
    status.ts                   给模型的紧凑状态 + 下一步建议
    detail.ts                   展开一条发现/一个探针（含支撑证据）
  tools/
    shared.ts                   依赖、输出契约、requireRun
    run.ts / targets.ts / strategies.ts / dispatch.ts / finding.ts / coverage.ts / resolve.ts / status.ts / report.ts
    index.ts                    工具清单与组装（TOOL_NAMES）
  panel-rpc/
    router.ts                   端点分发与错误封装（未知端点被拒）；端点清单转出 domain/panel-endpoints
    handlers.ts                 端点注册表（按 PanelEndpoint 打字，少一个/多一个都通不过类型检查）+ 会改动 run 的那些实现
    run-control-handlers.ts     「停止」端点（探测与校验共用）
    watch-handlers.ts           状态栏芯片的两条端点（读结构化监督状态 / 手动停）
    settings-handlers.ts        插件设置表单的两条端点（读开关 + 保存；设置页不再挂面板本体）
    fix-handlers.ts             「开始修复」（投工单 + 武装修复监督）与「清空」
    governance-handlers.ts      测试基线的场景确认端点（`pro-tester/scenario`；治理执行已统一并入 `pro-tester/new`）
    read-handlers.ts            读侧四件（state / detail / report / repos）：只读，不碰 run
    panel-deps.ts              端点共用的三件：HandlerDeps / PanelHandler 形状（读侧与写侧都从这里取，注册表只是用户之一）+ 会话分派依赖 + 「按提交记录」的选择展开
  panel/
    session-binding.ts          固定面板的主会话 id / 工作区与 RPC 路由，切换界面不改诊断归属
    new-conversation-entry.tsx  空白新会话的输入框下入口，使用原生 dialog 打开测试工作台
    index.ts                    对外出口：ProTesterPanel / ProTesterToggle
    view.tsx                    宿主内嵌页面：顶部能力切换、两步新建、紧凑统计；默认分析方向，另有发现与时间线
    workspace-style.ts          容器响应式布局、面板样式；通过自有 data-pro-tester-view 标记约束宿主滚动容器与 viewArea
    icons.tsx                   统一线性 SVG 图标
    hooks.ts                    状态轮询、报告、仓库列表（轮询带 rev；"没变"时保住 run 的引用）
    current-session.ts          「现在屏幕上是哪个会话」的唯一判据（两代 DSH：`current` / `retainedBy.mainView`）
    merge-state.ts              客户端半那份状态的两件事：轮询发什么（带 rev）、收到怎么并（没变就别换引用）
    types.ts / theme.ts（DSH 主题变量、深浅备用配色、tint 透明度）/ labels.ts / parts.tsx（codeBlock 等样式原语唯一一份）
    direction-bar.tsx / filter-row.tsx / use-detail.ts
    finding-card.tsx / repo-picker.tsx / new-run-form.tsx（范围 → 方向的分步表单）/ direction-picker.tsx / toggle.tsx
    finding-case.tsx            「用例」那一块：状态 chip + 代码块 + 「跑用例」按钮（判据在 domain/case.ts）
    report-copy.ts             「复制报告」按下去之后按钮说什么（纯判据：落盘成功给落点、失败直说没落盘）
    finding-filters.ts          「发现」页那四行筛选标签的判据：状态（含「清单 / 已移除」）/ 证据 / 类别 / 方向 + 分面计数
    checklist-actions.tsx       「发现」页动作行：三个按钮 + loading + 那颗说明 ⓘ（判据来自 domain）
    help-tip.tsx                说明 ⓘ 点开的**全局弹窗**（遮罩 + 居中对话框；× / 遮罩 / Esc 关闭）
    findings-help.tsx           「发现」页那份解释文案（弹窗正文；数字来自 domain 的统计）
    tabs/process.tsx / tabs/findings.tsx
                                发现与时间线的详情页签；默认页签由 direction-bar.tsx 显示分析方向，报告走表头复制
    governance-cases.tsx        「单测」页签的用例卡片（第一行就是这条用例干什么用）
    watch-segment.ts            摘要 → 状态条容器的一个「段」（纯映射：文案 / 色调）
    watch-menu.tsx              段点开后的面板：还剩哪几条没结论
    watch-wire.tsx              接容器的线：容器在 → 注册段并撤掉兜底；不在 → 用自己的芯片
    watch-item.tsx              状态栏上的修复监督芯片（结构化状态 + 展开细节 + 手动停）
    settings-form.tsx           插件设置表单（开关 + 只读信息；干活的界面在对话区那个 tab）
    governance.tsx              「测试方案治理」：**与探测同级的能力**（入口仍在测试专家里）——四个数字 + 场景流程 + 开始治理
    scenario-flow.tsx           场景流程展示：一条业务链路的步骤流 + 状态 + 覆盖（缺口用 warn 描边）
src/utils/                     从 plugin-shared 复制进来的最小集合（vendored；见 src/utils/README.md）
```

## 四、数据流

```
宿主启动（host/install.ts）
  → 先把上一进程的残局收掉：run 里还写着"在跑/排队"的探针不可能还在跑
    （persistence.settleOrphans → RunStore.cleanLeftovers，带版本保护：期间新建的 run 不受影响）
面板/工具读状态
  → persistence/stores.ts（会话 → RunStore，唯一取用口）→ runs/<会话 id>.json
    · 面板：每次调用带当前 sessionId；工具：exec.agent 的会话 id —— 会话之间互不干扰
面板轮询（1.5 秒一次）
  → panel-rpc/read-handlers.ts → domain/panel-payload.ts：只送画得出来的字段（探针提示词不过线），
    并回一个版本号；客户端下次把版本带回来，一样就只回几个轻量字段 —— 整份 run 不重拷、不过 RPC、
    面板也不换引用（`panel/merge-state.ts`，`useMemo([run])` 因此命中）
面板勾选提交记录
  → panel-rpc/handlers.ts → git/scan.ts + git/targets.ts（展开成具体提交与文件）
  → persistence/mutations.ts（建 run，范围写进 scope.targets）
  → 紧接着**自动开跑**（新建 = 开始）：同一个 handlers.ts → dispatch/pool.ts
派探针（新建即开跑；默认全部方向；工具或面板同一条）
  → tools/dispatch.ts 或 panel-rpc/handlers.ts（面板「开始执行」/「重跑」）→ dispatch/pool.ts
  → 前置判据：子代理服务在、且拿得到一个**活的父代理**（面板那条路由 host/agents.ts 的
    liveAgentFor 从会话 id 取；拿不到就如实拒绝，绝不把 undefined 递进驱动）
  → analysis/scope.ts（范围 → 事实作用域）→ analysis/collect.ts（跑该方向的事实工具）
  → persistence/mutations.ts（事实归档成证据）→ dispatch/prompt.ts（skill + 事实 + 纪律）
  → dispatch/worker.ts（并发池里的一条）：开子代理 → 等结果 → 回收
  → **写 run 的唯一出口是 `deps.mutate`（= store.mutate）**：按任务 id 落到 store 当前那份 run 上。
    分派是后台跑的，探针自己会调 tester_status（它强制重读盘、会换掉 run 对象）；攥着旧对象改
    会让"跑完了"变成"永远跑着"——事故与本条规矩见 `docs/design.md` 与 `dispatch/worker.ts`
  → dispatch/absorb.ts（证据优先回收：等级只由证据推）
出报告
  → reporting/markdown.ts（分区 + cluster.ts 汇总 + 待检查项）→ host/report-io.ts 落进 .pro-tester/reports/<run id>.md；回执见 reporting/receipt.ts
待检查（面板三个动作；工具与面板同一条分派）
  → 「开始修复」：panel-rpc/handlers.ts（集合判据 fixTargets：待检查 + 仍未修复 + 场景已变）
     → domain/fix-request.ts（正文：场景已变那几条带上"场景如何改变" = 复核说明 + 当时的命令）
     → host/notify.ts → agent.followup(createUserMessage)
  → 「校验完成情况」：panel-rpc/handlers.ts → dispatch/verify.ts（分批 + 批与批自动接续，点一次复核到底）
     → dispatch/pool.ts（checks）→ dispatch/check.ts（封闭契约）
  → 「移除已修复」：panel-rpc/handlers.ts → persistence/mutations.ts 的 dismissChecks（只动清单，不删发现与证据）
  → dispatch/absorb.ts 的 absorbCheckResult → run.checklist（只写复核结论，不产生发现；原场景已变可判 obsolete）
跑用例（面板「跑用例」；工具不跑——它是给模型看的结论，跑是人的动作）
  → panel-rpc/handlers.ts → dispatch/run-case.ts：代码落盘到被测仓库 → 真跑（默认 `node --test`）→ 输出按证据归档
  → 结论写回那条发现自己身上（case.run：exitCode / evidenceId / command）；**exit≠0 才把等级升到已验证**
    （断言写的是正确行为：跑失败 = 现象被抓住；跑通过 = 这条路径当前没问题，不是"这条 bug 被验证了"）
面板读
  → panel-rpc/ → persistence/run-store.ts → panel/hooks.ts → 各页签
  · 动作按钮的 loading：`pro-tester/state` 顺带回主对话那个活代理的 status → domain 的 agentWorking
```

不变量：面板、工具、报告读的是同一份 run 与同一批纯函数结论——`describeScope` / `scorecard` /
`compareFindings` / `evidenceLevelOf` / `clusterFindings` 各自只有一份实现。

### 界面（真实渲染）

下面的图不是画的：`npm run screenshots`（`scripts/screenshots.mjs`）在临时仓库上真跑命令采证据、
走 `absorbChildResult` 归档成发现、**真修一处**后重跑复核命令得出结论，并给两条发现各挂一段可执行用例
**真跑一遍**（走 `dispatch/run-case.ts`），再用面板**真实组件**渲染、
无头 Chrome 截图，截图后用 `--dump-dom` 读回布局度量自检（有没有被裁、控件在不在）。

![发现页签：抬头是四行筛选标签（状态 / 证据 / 类别 / 方向）+ 三个动作 + 一条问题一张卡（等级 + 复核状态 + 逐条移除）](assets/panel-findings.png)

![说明弹窗：全局弹窗（遮罩 + 居中对话框），解释文案都在这里](assets/panel-help.png)

其余界面（新建 / 过程 / 展开的用例 / 测试方案治理）见 [README 的截图](../README.md)——「方案」页签已经升成
**能力级**的「测试方案治理」（与探测同级，但入口仍然只有「测试专家」这一个，见上面 `governance.tsx` 那条）。

## 五、守卫测试

`test/architecture.test.ts` 每次 `npm test` 都会核对：

1. **依赖方向**——第二节那张表，逐文件、逐 import（含 `export ... from`）；
2. **客户端半不带宿主依赖**——按**从 `client.tsx` 可达的文件集合**（含 utils 层）检查 `node:` / `@deepseek-ai/*`，
   会点名到文件与行号；utils 层不再整层放水；
3. **文件预算 500 行**——源文件与测试文件都算；超了会红；
4. **同一张表只有一份定义**——`KIND_LABEL` / `SEVERITY_LABEL` / `PHASES` / `COLORS` 各只能声明一次；
   另按**形状**（`bug: '…'`、`blocker: '…'`）再查一遍，映射改名也算重复；
5. **仓库自包含**——源码不许再引用 `vendor/plugin-shared`；`src/utils/` 下每个文件必须带 `// vendored：` 出处标记
   与 `VENDOR.json` 校验和（`test/vendored.test.ts`：改了副本没更新清单就红）；
5b. **同一份契约只有一处定义**——面板端点名单（domain/panel-endpoints.ts）、跳过目录（domain/skip-dirs.ts）、
   面板样式原语、报告/面板的任务结局统计各自只有一份；`host/` 是装配层（直接起进程/落盘只许出现在边缘适配器 `case-io.ts` / `report-io.ts` / `temp-clean.ts`）；
6. **分层目录完整**——domain / method / analysis / persistence / git / dispatch / reporting /
   tools / panel-rpc / host / panel 少一个就红；新增一层必须先在规则表里登记。

## 六、扩展点

* **加一个分析方向** → `method/strategies.ts` 写 skill、`analysis/registry.ts` 登记（可选绑定事实工具）；
  `tester_strategies`、分派、报告汇总自动认它；
* **加一个事实工具** → `analysis/facts/<名字>.ts`（返回命令 + 输出的 `Fact[]`），在 `FACT_PROVIDERS` 登记；
* **加一个工具** → `tools/<名字>.ts` + `tools/index.ts` 的 `TOOL_NAMES` 与数组；纪律写进 `description`；
* **加一个面板端点** → `panel-rpc/handlers.ts` 的表里加一项（`PANEL_ENDPOINTS` 自动跟着变）；
* **加一个页签** → `panel/tabs/<名字>.tsx` + `panel/view.tsx` 的 `tabButton` 处登记；
* **改一条证据规则** → 只改 `domain/evidence.ts`；记录、报告、面板、分派四处同时跟着变；
* **改方法论** → 只改 `method/skill.ts`（总纲与证据纪律，含时效性核对的规则：哪些话要带来源、核不到时
  怎么写）或 `method/strategies.ts`（方向）：skill 正文与子代理提示词会自动同步（一份源、两个出口）；
* **改"怎么搜"这段文案** → `method/freshness.ts`（探针提示词里那几行）；**改脚本路径怎么找** →
  `analysis/web-scripts.ts`；**改脚本本身** → `skills/web-info-search/`（随包发布，`package.json`
  的 `files` 必须带 `skills`）。路径在分派时解析进探针提示词，两个环境变量可覆盖；
* **同步 vendored 共享代码** → 先改共享仓库的 `plugin-shared`，再把用到的文件同步进 `src/utils/`
  （只同步 `src/utils/README.md` 那张表里的文件，并保留 `// vendored：` 出处标记——守卫会检查）。

## 七、构建与产物

`npm run build`（`build.mjs`）打两半：

| 产物 | 形态 | 生效方式 |
| --- | --- | --- |
| `lib/index.js` 宿主半 | ESM，`@deepseek-ai/*` external，`@deepseek-ai/dsh-atomic-write` 打进产物 | 改了要**重启 DSH**（桌面端禁用了 loader 缓存清理） |
| `lib/client.js` 客户端半 | 经典脚本，包在 `window.__ModuleLoader__.load({id:"dsh-plugin-pro-tester"})` 自注册外壳里 | 客户端 HMR 接住，`npm run dev` 负责重建 |

只有 DSH 运行环境提供的包（`@deepseek-ai/*`、react 三件套）保持 external；解析不到的一律打进产物
（判据是运行期解析，不是猜测）。发布物只含 `lib`、`cordis.patch.yml`、`README.md`、`docs`——
`test/` 与 `scripts/` 不进包；`src/utils/` 的代码会被打进 `lib/`。
