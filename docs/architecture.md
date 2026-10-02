# dsh-plugin-pro-tester · 代码结构

这份文档描述代码**怎么组织的**：分层、依赖规则、模块地图、数据流、守卫测试与扩展点。
功能与方案（策略怎么工作、报告长什么样）见 [`design.md`](./design.md)。

---

## 一、分层总览

```
入口      src/index.ts（宿主）              src/client.tsx（浏览器）
装配      host/            skill + 工具 + RPC 通道
接口      tools/ 8 个工具   panel-rpc/ 10 个端点        panel/ 浏览器界面
执行      dispatch/ 并行分派    git/ 只读提交记录
事实      analysis/ 按策略采集客观事实（规模 / 依赖 / 重复 / 测试面）
持久化    persistence/ run 的落盘与变更
呈现      reporting/ 报告 / 状态 / 详情 / 跨方向汇总
领域      domain/ 纯类型 + 证据纪律 + 策略类型 + 标签 + 阶段
方法      method/ 方法论：总纲 + 每个分析方向的 skill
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
| `dispatch/` | 无 | domain、persistence、method、analysis、dispatch |
| `reporting/` | 无 | domain、method、reporting |
| `tools/` | `@deepseek-ai/dsh-tools` | domain、persistence、git、dispatch、reporting、method、analysis、tools |
| `panel-rpc/` | 无 | 同上 + panel-rpc |
| `host/`（含 `src/index.ts`） | `node:*`、`@deepseek-ai/*` | 全部内部层 + utils |
| `panel/`（含 `src/client.tsx`） | `react`、`react-dom` | domain、method、panel + utils |
| `utils/`（vendored 共享代码） | `node:*`、`react`、`react-dom` | 仅 utils（不参与业务分层） |

两条补充规则：

* **`import type` 不计入耦合**——它在编译期被擦除，所以面板可以借 `git/parse.ts` 的类型而不把
  宿主代码带进浏览器产物；
* **客户端半不许出现 `node:` 或 `@deepseek-ai/*` 的运行期 import**——它的症状是浏览器白屏，
  单独有一条测试盯。

## 三、模块地图

```
src/index.ts                    宿主入口：inject、加载日志、apply → host/install
src/client.tsx                  客户端入口：三个挂载点 + RPC 失败翻译
src/pro-tester/
  host/
    install.ts                  装配：注册 skill、8 个工具、/pro-tester 通道
    services.ts                 可选服务安全读取（ctx.get；读不到不抛）
    diagnostics.ts              构建标记、版本、产物 mtime、日志
    notify.ts                   把待检查清单投进主对话（agents 服务 + agent.inject）
  domain/
    types.ts                    Run / Task / Finding / Evidence / Scope / Checklist / 上限常量
    evidence.ts                 证据纪律：evidenceLevelOf / isDecisive / isReproducible / clipOutput
    finding.ts                  标签、排序、记分卡（面板与报告共用同一份）
    run.ts                      EMPTY_RUN / describeScope / describeTargets / phaseFor / syncPhase
    strategy.ts                 策略类型：StrategyId / StrategyText / Strategy
    checklist.ts                待检查清单：排序、状态统计、修复请求文本
  method/
    skill.ts                    总纲：纪律、六类问题、工作流、报告结构、阶段表
    strategies.ts               四个方向的 skill 文本（与 tester_strategies 同源）
  analysis/
    types.ts                    FactScope / Fact / FactProvider
    fs.ts                       源文件遍历、跳过清单、仓库根识别（git 扫描共用同一份清单）
    scope.ts                    范围 → 事实作用域（targets / paths / 全仓）
    collect.ts                  采集器 + 事实渲染（失败也留一条事实）
    registry.ts                 策略注册表：skill + facts 的绑定、方向查找
    facts/size.ts               wc -l + 顶层声明数
    facts/deps.ts               import 边、目录边、环、外部包
    facts/duplicates.ts         相同文件、同键映射块、重名导出
    facts/tests.ts              测试清单/断言数、零断言、未被测试引用的源文件
  persistence/
    home.ts                     run 文件路径（MESH_PRO_TESTER_HOME 可覆盖）
    mutations.ts                所有对 run 的写入：事件/任务/证据/发现/阶段
    normalize.ts                旧文件兼容
    run-store.ts                读盘、原子写、串行化、快照
  git/
    exec.ts                     只读 git 执行
    parse.ts                    porcelain / 分支 / 提交的类型与解析
    scan.ts                     仓库扫描（一个仓库坏掉不影响别的）
    targets.ts                  选择 → 具体提交与文件；失败如实留 error
  dispatch/
    seam.ts                     子代理接缝与分派类型（不 import DSH 类型）
    provider.ts                 选提供方；并行能力判据（面板与工具同一份）
    prompt.ts                   探针提示词：范围 + 方向 skill + 事实 + 纪律 + 输出契约
    absorb.ts                   回收子代理结果：证据优先、等级不能被声称抬高；复核结果只写清单
    pool.ts                     并发池、失败隔离、按策略采集事实并归档、复核任务同池
    check.ts                    复核任务的封闭契约：提示词 + CHECK_OUTPUT_SCHEMA + 任务展开
  reporting/
    markdown.ts                 报告渲染（分区 + 汇总 + 主次 + 待检查项 + 附录）
    cluster.ts                  跨方向汇总：按文件聚簇、印证、排序、方向覆盖（未跑的方向也列出）
    status.ts                   给模型的紧凑状态 + 下一步建议
    detail.ts                   展开一条发现/一个探针（含支撑证据）
  tools/
    shared.ts                   依赖、输出契约、requireRun
    run.ts / targets.ts / strategies.ts / dispatch.ts / finding.ts / plan.ts / status.ts / report.ts
    index.ts                    工具清单与组装（TOOL_NAMES）
  panel-rpc/
    router.ts                   端点分发与错误封装（未知端点被拒）
    handlers.ts                 10 个端点的实现；PANEL_ENDPOINTS 从这张表推出来
  panel/
    index.ts                    对外出口：ProTesterPanel / ProTesterToggle
    view.tsx                    面板主体：概览、阶段条、页签
    hooks.ts                    状态轮询、报告、仓库列表
    types.ts / theme.ts / labels.ts / parts.tsx
    finding-card.tsx / repo-picker.tsx / new-run-form.tsx / direction-picker.tsx / toggle.tsx
    tabs/process.tsx / findings.tsx / checks.tsx / plan.tsx / report.tsx
src/utils/                     从 plugin-shared 复制进来的最小集合（vendored；见 src/utils/README.md）
```

## 四、数据流

```
面板勾选提交记录
  → panel-rpc/handlers.ts → git/scan.ts + git/targets.ts（展开成具体提交与文件）
  → persistence/mutations.ts（建 run，范围写进 scope.targets）
派探针（默认全部方向；工具或面板同一条）
  → tools/dispatch.ts 或 panel-rpc/handlers.ts（面板「派探针」）→ dispatch/pool.ts
  → analysis/scope.ts（范围 → 事实作用域）→ analysis/collect.ts（跑该方向的事实工具）
  → persistence/mutations.ts（事实归档成证据）→ dispatch/prompt.ts（skill + 事实 + 纪律）
  → 子代理真跑 → dispatch/absorb.ts（证据优先回收）
出报告
  → reporting/markdown.ts（分区 + cluster.ts 汇总 + 待检查项）
待检查（面板两个按钮；工具与面板同一条分派）
  → 「开始修复」：panel-rpc/handlers.ts → host/notify.ts → agent.inject(createUserMessage)
  → 「校验完成情况」：panel-rpc/handlers.ts → dispatch/pool.ts（checks）→ dispatch/check.ts（封闭契约）
  → dispatch/absorb.ts 的 absorbCheckResult → run.checklist（只写复核结论，不产生发现）
面板读
  → panel-rpc/ → persistence/run-store.ts → panel/hooks.ts → 各页签
```

不变量：面板、工具、报告读的是同一份 run 与同一批纯函数结论——`describeScope` / `scorecard` /
`compareFindings` / `evidenceLevelOf` / `clusterFindings` 各自只有一份实现。

### 界面（真实渲染）

下面的图不是画的：`npm run screenshots`（`scripts/screenshots.mjs`）在临时仓库上真跑命令采证据、
走 `absorbChildResult` 归档成发现、**真修一处**后重跑复核命令得出结论，再用面板**真实组件**渲染、
无头 Chrome 截图，截图后用 `--dump-dom` 读回布局度量自检（有没有被裁、控件在不在）。

![待检查页签：两个按钮 + 逐条移除 + 四种复核状态](assets/panel-checks.png)

更完整的界面（新建 / 发现 / 报告）见 [README 的截图](../README.md)。

## 五、守卫测试

`test/architecture.test.ts` 每次 `npm test` 都会核对：

1. **依赖方向**——第二节那张表，逐文件、逐 import（含 `export ... from`）；
2. **客户端半不带宿主依赖**——`node:` / `@deepseek-ai/*` 出现在 panel/domain/method/client 会点名到文件与行号；
3. **文件预算 260 行**——源文件与测试文件都算；超了会红；
4. **同一张表只有一份定义**——`KIND_LABEL` / `SEVERITY_LABEL` / `PHASES` / `COLORS` 各只能声明一次；
   另按**形状**（`bug: '…'`、`blocker: '…'`）再查一遍，映射改名也算重复；
5. **仓库自包含**——源码不许再引用 `vendor/plugin-shared`；`src/utils/` 下每个文件必须带 `// vendored：` 出处标记；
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
* **改方法论** → 只改 `method/skill.ts`（总纲）或 `method/strategies.ts`（方向）：skill 正文与
  子代理提示词会自动同步（一份源、两个出口）；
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
