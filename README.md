# dsh-plugin-pro-tester（测试专家）

[![npm version](https://img.shields.io/npm/v/dsh-plugin-pro-tester.svg)](https://www.npmjs.com/package/dsh-plugin-pro-tester)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)

**DSH（DeepSeek Harness）测试专家插件**——把「做一个优秀的测试开发工程师」沉淀为可执行的工程流程。

它不是让模型读完代码凭感觉猜测“这里可能有 bug”，而是先由宿主采集客观代码事实、再按专业分析方向**并行派发子代理探针实际运行验证**，以真实命令与输出作为唯一证据分级依据，并串联**可执行用例验证 → 人工裁决 → 逐条修复监督 → 自动分批复核 → 测试套件长期治理**的完整闭环。

> **English Summary**: An evidence-first SDET & test-suite governance plugin for **DeepSeek Harness (DSH)**. Instead of guessing bugs from static reading, it collects objective codebase facts, dispatches parallel subagent probes across **14 specialized strategies** (11 code/behavior audit + 3 test-suite governance), grades findings strictly by executed command outputs (`verified` vs `static`), runs attached proof test cases on demand, supervises item-by-item fixing (`fixLoop`), verifies fixes in auto-chained batches, and enforces E2E (≥70%) / total (≥85%) coverage baselines.
>
> **Quick Install (Ask your DSH Agent)**: `Install and enable the npm plugin dsh-plugin-pro-tester` (or CLI: `dsh plugin --profile web add dsh-plugin-pro-tester` / `--profile desktop`). No `postinstall` scripts; all state stays local in `~/.agent-mesh/pro-tester/`.

---

## 核心理念：以跑过的证据为准

- **证据决定等级，不靠模型自称**：只有附带真实执行命令与观察输出的发现才会被宿主判定为「已验证」；仅靠读代码得出的推断一律落入「仅静态」，并在报告中单独分区为「未验证的怀疑」。
- **无根因不入账**：每条发现必须精确到 `文件:行` 与具体判断逻辑，否则工具直接拒收。
- **可执行用例驱动验证**：发现可附带可直接运行的测试用例代码（`case`），一键落盘真跑并按 4 种确定判词归档结果（`抓住现象` / `通过` / `超时` / `没跑起来`），只有「抓住现象」会升级为已验证证据。
- **`.gitignore` 感知与运行时门禁**：默认通过 `git check-ignore` 排除被忽略目录，避免构建产物与临时文件污染事实采集；锚定在被忽略路径上的发现不会被提升为已验证。

---

## 核心特性

- **三合一统一入口**：在对话区「测试专家」Tab 中统一支持**按提交记录**（未提交改动 / 分支差异 / 历史提交）、**按描述**、**治理测试套件**三种启动方式，两步向导完成范围与方向配置后立即并发执行。
- **5 大维度 · 14 个专业分析策略**：每个策略 = 专属方法论（Skill）+ 宿主机前置事实采集（Tools），覆盖代码结构、运行时行为、保障能力、非功能属性与测试套件治理；支持一键「补跑未完成的」与单方向重跑。
- **完整的修复与复核闭环**：
  - **人工裁决**：被标为「需人工确认」的卡片在折叠态即可直接操作**确认要修 / 已解决 / 不修**（支持附带补充说明写回报告），已决条目随时可**重新打开**。
  - **逐条修复监督（`fixLoop`）**：点击「开始修复」将精简工单索引与报告路径投递进当前主会话并唤醒执行；开启监督后自动逐条推进直到每条都有归宿，用户新发消息或点击停止即刻解除；配合可选同伴插件 `dsh-plugin-status-bar` 可在输入框状态条实时查看进度。
  - **自动分批复核**：点击「校验完成情况」按原证据重跑校验，分批自动接续，只输出 `已修复 / 仍未修复 / 说不清 / 场景已变` 四类结论，严格禁止在复核阶段混入新问题。
- **测试套件治理与基线抽屉**：顶栏「场景与套件基线」随时可打开（无需先建 run），管理核心业务场景（模型候选 → 人工确认）、受管 `.pro-tester/cases/{e2e,unit}/` 测试套件以及覆盖率门禁（端到端 ≥ 70%、加单测总覆盖 ≥ 85%，强制要求真实命令与输出）。
- **低侵入与会话隔离**：运行状态按会话隔离保存在 `~/.agent-mesh/pro-tester/runs/<sessionId>.json`；报告自动落盘到 `<repo>/.pro-tester/reports/<runId>.md`；批次结束后自动清理临时草稿与探针子会话，保持目标仓库整洁；界面完整跟随 DSH 深色 / 浅色主题。

---

## 安装

### 运行要求

- **Node.js**：`>= 22`
- **DSH 和 React** 需满足以下条件，客户端使用 React 18–19。
  - DSH 宿主按 `engines.dsh` 检查 `>=0.1.5-rc.2 <0.5.0-0`，包含区间内的预发布版。
  - npm 接受 `0.1.5` 至 `0.4.x` 稳定版。每条预发布线须单独声明，最低版本分别为 `0.1.5-rc.2`、`0.2.0-rc.1`、`0.2.1-rc.2`、`0.2.2-rc.5`、`0.3.0-0`（含 `0.3.0-alpha.*` 和 `0.3.0-rc.*`）、`0.4.0-0`（含 `0.4.0-alpha.*` 和 `0.4.0-rc.*`）。
  - 两者均排除 `0.5.0` 及其预发布版。例如 `0.2.2-rc.4` 在宿主范围内，但会被 npm 的 peer 检查拒绝。
- **可选同伴插件**：`dsh-plugin-status-bar`（用于在对话输入框状态条显示修复进度段；未安装时自动回退为输入框 dock 芯片，不影响核心功能）

### 方式一：一句话让 DSH Agent 安装（最省事）

直接复制下面这句话发给你的 DSH 对话即可：

```text
帮我安装并启用 npm 插件 dsh-plugin-pro-tester
```

或在已安装的 **`dsh-market`** / **`1024 Store`** 插件市场中搜索 `dsh-plugin-pro-tester` 一键安装。

### 方式二：通过 DSH CLI 从 npm 安装

```bash
# 桌面端 profile
dsh plugin --profile desktop add dsh-plugin-pro-tester

# Web 端 profile（注意：桌面端与 dsh web 使用两套独立 profile）
dsh plugin --profile web add dsh-plugin-pro-tester
```

> 安装完成后请**重启 DSH**，使宿主半新注册的工具、Skill 与 RPC 端点生效。若界面未出现「测试专家」Tab，请检查目标 profile 的 `package.json` 中 `dsh.profile.bundles` 是否包含 `"dsh-plugin-pro-tester"`。

### 方式三：离线安装包（跨平台免 npm）

适合分发给未配置 `dsh` CLI 或无外网环境的同事：

```bash
npm run pack:installer
```

会在 `dist/` 下产出 `dsh-plugin-pro-tester-<version>-安装包.zip` 与 `SHA256SUMS.txt`。对方解压后在目录内运行：

```bash
node install.mjs                              # 默认安装至 ~/.dsh/profiles/desktop
node install.mjs --profile /path/to/profile   # 指定 profile 目录
node install.mjs --dry-run                    # 预演安装步骤，不写磁盘
```

安装器纯 Node.js 实现（零外部依赖，支持 macOS / Linux / Windows），会自动备份 `package.json`、解包并补全 `dsh.profile.bundles`，执行后**重启 DSH** 即可。

### 方式四：本地源码开发安装

```bash
pnpm install
npm run install:profile
```

随后重启 DSH 即可加载最新构建产物（客户端半支持 HMR 热更新，宿主半改动需重启；未重启时面板顶部会自动提示「宿主半是旧代码」）。

### 权限与数据隐私说明

- **无安装期脚本**：不含 `postinstall` 钩子，不触发安装拦截警告。
- **本地存储与只读采集**：运行状态仅保存在本机 `~/.agent-mesh/pro-tester/`（按会话隔离）；git 检查仅执行只读子命令（`rev-parse` / `status` / `branch` / `log` / `diff` / `check-ignore`）。
- **无未鉴权独立 HTTP 端口**：面板通信全部通过 DSH 官方 `@deepseek-ai/dsh-client-connection` RPC 通道（`/pro-tester`），不暴露绕过宿主鉴权的外部 HTTP 路由。
- **联网核对严格可选**：不内置 API Key，仅在用户主动配置 `ALIYUN_IQS_API_KEY` 或 `iqs.key` 时发送纯技术查询词，不外传任何仓库源码。

---

## 工作流总览

```text
选择测试入口（按提交记录 / 按描述 / 治理测试套件）→ 勾选分析方向 → 开始执行
  │
  ├─ 1. 宿主前置采集：按各方向采集客观事实（规模 / 依赖 / 重复 / 日志 / 句柄 / 安全 / 契约 / 套件…），归档为证据
  ├─ 2. 并行派发探针：将「方向方法论 + 事实证据 + 证据纪律 + JSON 契约」分发给多个独立子代理并发真跑
  ├─ 3. 证据回收分级：解析结构化交付物，自动校验证据引用与 .gitignore 门禁，区分「已验证」与「仅静态」
  ├─ 4. 行动清单闭环：
  │     ├─ 跑用例：一键落盘真跑发现附带的测试代码，按 4 态判词归档证据
  │     ├─ 人工裁决：对「需人工确认」条目直接点「确认要修 / 已解决 / 不修」并可附说明
  │     ├─ 开始修复：将工单索引 + 报告路径投递到主会话并唤醒，可选逐条监督直至全部落定
  │     └─ 校验完成情况：分批自动派发复核子代理按原证据重跑，只回答「还在不在」
  └─ 5. 报告与收尾：渲染 Markdown 报告落盘至 <repo>/.pro-tester/reports/<runId>.md，自动清理临时草稿与探针子会话
```

> 当宿主未安装 `subagents` 提供方或当前会话无法拉起子代理时，插件不会静默失败或伪造空探针，而是如实在面板与时间线中说明原因。

---

## 分析方向（5 大维度 · 14 项策略）

「按提交记录 / 按描述」模式默认启用全部 **11 个代码与行为探测方向**；「治理测试套件」模式默认启用 **3 个测试治理方向**。收窄方向后，报告会显式标注未执行的方向。

| 维度 | 策略 ID | 关注重点 | 宿主前置事实 |
| --- | --- | --- | --- |
| **结构与设计** | `architecture` | 分层边界、依赖方向、循环依赖、超大文件、目录组织 | `size`、`deps`、`structure` |
| 结构与设计 | `pattern` | 职责归属、分散条件分派、多所有者概念、过度/缺失抽象 | `patterns`、`size` |
| 结构与设计 | `duplication` | 重复实现、键集合一致的映射块、重名导出及已分叉逻辑 | `duplicates` |
| 结构与设计 | `deletable` | 不可达死代码、空转闭环、单实现无替身抽象、迁移残留 | `deletable` |
| **行为与契约** | `behavior` | 真实运行验证功能与声称行为是否一致、边界与异常处理 | 探针实跑产出 |
| 行为与契约 | `lifecycle` | 常驻句柄（定时器/监听/长连接/子进程）释放与干净退出 | `handles` |
| 行为与契约 | `contract` | 包导出面、版本范围与环境实装兼容性、协议与序列化契约 | `contracts` |
| **保障能力** | `test-gap` | 缺失覆盖的真实路径、零断言空壳测试、无测试引用的源码 | `tests` |
| 保障能力 | `logging` | 关键链路留痕、静默 `catch`、缺少上下文的日志、零日志 IO | `logs` |
| **非功能属性** | `performance` | 同步 IO、循环内 `await`/线性查找、无界容器、整文件解析与最佳实践 | `perf`、`size` |
| 非功能属性 | `security` | 危险 API、命令/路径拼接、硬编码秘密泄漏、危险默认配置 | `safety` |
| **测试治理与规范** | `suite-consolidate` | 盘点 `.pro-tester/cases/` 与既有测试重叠、合并碎片、去重断言 | `suite` |
| 测试治理与规范 | `suite-coverage` | 核对已确认核心场景的端到端覆盖闭环，实测 e2e ≥ 70% / 总覆盖 ≥ 85% | `suite`、`tests` |
| 测试治理与规范 | `suite-hygiene` | 检查 `e2e/` 与 `unit/` 分区、`@purpose` 注释、清理无效用例与残留 | `suite` |

### 可选联网时效核对

当探针需要核对框架最新版本最佳实践或底层 API 语义时，可调用随包附带的检索脚本 `skills/web-info-search/search.sh` 与 `readpage.sh`（基于阿里云 IQS）。

- **不内置密钥**：按 `ALIYUN_IQS_API_KEY` 环境变量 → `~/.agent-mesh/pro-tester/iqs.key`（首行，`chmod 600`）顺序读取；未配置时如实标记「未核对」，绝不编造来源。
- **仅发送技术查询词**：不会上传仓库源码；支持通过 `DSH_PRO_TESTER_WEB_SEARCH` / `DSH_PRO_TESTER_WEB_READ` 替换为自定义检索脚本。

---

## 界面与交互

安装后在 DSH 中提供两个清晰分工的界面位置：

1. **对话区「测试专家」Tab**（与「对话 / 轨迹」并列）：全部测试与治理工作区。
   - **新建测试向导**：两步完成「范围选择 → 分析方向配置」，点击「开始执行」直接并发派发。
   - **分析方向 / 发现 / 时间线**：三个核心页签 + 顶栏一行紧凑指标 + 一键「复制报告」（同时落盘）。
   - **发现页签**：提供四行独立筛选（状态 / 证据 / 类别 / 方向），每张卡片展示严重度、证据等级、复核状态、可执行用例代码与「跑用例」按钮、根因、改法、完整证据与人工裁决/移除恢复操作；详细解释收在全局 `ⓘ` 弹窗中。
   - **场景与套件基线抽屉**：顶栏随时打开，一览 4 项核心指标（场景数 / 场景覆盖率 / 端到端覆盖率 / 总覆盖率），支持逐条拍板「这条要做 / 不需要」并一键发起套件治理。
2. **DSH 设置 →「测试专家」**：轻量偏好表单，即时切换各项开关、查看配置来源（环境变量 / 开关文件 / 默认）、状态路径与宿主诊断日志。

### 面板预览

> 以下截图均由 `npm run screenshots` 在临时仓库中真实执行采集、复现、修复、复核与用例运行后，通过最新 v0.3.0 真实 React 组件与无头 Chrome 渲染生成。

| 新建测试（三合一统一入口） | 分析方向（按组覆盖与一键补跑） |
| --- | --- |
| ![新建测试](docs/assets/panel-new.png) | ![分析方向](docs/assets/panel-directions.png) |

| 发现清单（四行筛选与人工裁决） | 展开可执行用例并真跑 |
| --- | --- |
| ![发现页签](docs/assets/panel-findings.png) | ![展开可执行用例](docs/assets/panel-case.png) |

| 场景与套件基线抽屉（覆盖率门禁） | 执行时间线与展开详情 |
| --- | --- |
| ![场景与套件基线](docs/assets/panel-baseline.png) | ![执行时间线](docs/assets/panel-process.png) |

<details>
<summary>查看更多：全局说明弹窗</summary>

![说明弹窗](docs/assets/panel-help.png)

</details>

---

## 提供的 Skill 与工具（Agent 侧接口）

除可视化面板外，插件向宿主注册了 1 份方法论 Skill 与 9 个 `tester_*` 工具，模型可直接编排测试流程：

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `pro-tester` | Skill | 测试开发方法论总纲：证据纪律、问题分类、工作流与报告规范 |
| `tester_run` | Tool | 创建或读取当前测试 run（支持 `git` / `describe` / `governance` 三种模式） |
| `tester_targets` | Tool | 扫描工作区 git 仓库，列出未提交改动、分支与最近提交 |
| `tester_strategies` | Tool | 列出全部 14 个分析方向的方法论摘要与前置事实工具 |
| `tester_dispatch` | Tool | 并行派发探针（默认按模式全派；支持指定 `strategies`、自定义 `tasks` 或 `checks` 复核） |
| `tester_finding` | Tool | 记录一条发现（强制根因，证据等级由宿主依据真实命令输出自动计算，支持附带可执行 `case`） |
| `tester_coverage` | Tool | 管理核心端到端场景（`proposed` / `confirmed` / `rejected`）、受管用例与带实跑命令的覆盖率 |
| `tester_resolve` | Tool | 将待检查清单条目的归宿（`fixed` / `wontfix` / `manual`）写回 run |
| `tester_status` | Tool | 查看当前 run 进度、跨方向汇总、待检查清单统计与下一步建议 |
| `tester_report` | Tool | 将完整 Markdown 报告写入 `<范围根>/.pro-tester/reports/<runId>.md`，仅返回精简回执以保护上下文 |

### 工具调用示例

```text
tester_targets   {}
tester_run       { targets: [{ repo: "/path/to/repo", kind: "uncommitted" }] }
tester_dispatch  {}                                          # 默认并发运行全部代码与行为探测方向
tester_dispatch  { strategies: ["security", "contract"] }    # 显式收窄（报告会标出未执行方向）
tester_dispatch  { checks: ["f_12345678"] }                  # 对指定条目执行只读复核
tester_resolve   { outcomes: [{ id: "f_12345678", status: "fixed" }] }
tester_report    {}
```

---

## 测试套件治理与 `.pro-tester/` 规范

为解决长期探测导致测试文件散落、重复断言与覆盖率退化，插件在被测仓库内约定清晰的分层目录：

```text
<你的仓库>/.pro-tester/
├── governance.json          # 核心业务场景基线与覆盖率记录（建议入库）
├── config.json              # 可选仓库级阈值与测试/覆盖率命令配置（建议入库）
├── cases/
│   ├── e2e/*.test.{mjs,ts}  # 端到端核心场景用例（带 @purpose / @scenario 注释，建议入库）
│   └── unit/*.test.{mjs,ts} # 按模块合并的单元测试（带 @purpose 注释，建议入库）
├── reports/<runId>.md       # 历次测试生成的完整 Markdown 报告（按需入库或忽略）
├── results/<runId>/         # 探针交付前的自校草稿（批次结束自动清理，建议 .gitignore）
└── tmp/<runId>/             # 发现附带用例的临时执行落点（清空时自动清理，建议 .gitignore）
```

### 仓库级可选配置（`<repo>/.pro-tester/config.json`）

```json
{
  "ignoreDirs": ["generated", "third_party"],
  "maxFileLines": 500,
  "duplicateMinLines": 6,
  "defaultStrategies": ["architecture", "behavior", "security"],
  "testRunner": "pnpm vitest run {target}",
  "e2eCoverageCommand": "node --import tsx --test --experimental-test-coverage --test-coverage-include='src/**' test/e2e-*.test.ts .pro-tester/cases/e2e/*.test.ts",
  "coverageCommand": "node --import tsx --test --experimental-test-coverage --test-coverage-include='src/**' test/*.test.ts .pro-tester/cases/e2e/*.test.ts .pro-tester/cases/unit/*.test.ts",
  "probeTimeoutMs": 600000,
  "probeIdleTimeoutMs": 180000
}
```

---

## 插件配置与环境变量

插件全局配置存于 `~/.agent-mesh/pro-tester/config.json`（推荐在 **DSH 设置 → 测试专家** 中直接切换，下一次派发即生效，无需重启）。环境变量优先级高于开关文件（仅识别 `'1'` / `'0'`）：

| 配置键（`config.json`） | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `fixLoop` | `DSH_PRO_TESTER_FIX_LOOP` | `true` | 点击「开始修复」后逐条推进监督，直至清单全部有归宿（发新消息或点停止即停） |
| `reuseChildren` | `DSH_PRO_TESTER_REUSE_CHILDREN` | `false` | 同一次测试内重跑同方向或再次复核同一条发现时续话复用子代理，复用上下文缓存 |
| `keepTemp` | `DSH_PRO_TESTER_KEEP_TEMP` | `false` | 批次结束后保留 `.pro-tester/results/` 中间草稿，用于问题排查 |
| `keepProbeSessions` | `DSH_PRO_TESTER_KEEP_PROBE_SESSIONS` | `false` | 收尾时保留探针子会话记录 |
| `autoRunCases` | `DSH_PRO_TESTER_AUTO_RUN_CASES` | `false` | 探针回收附带 `case` 的发现后自动落盘真跑并回写判词 |
| `capProbeEffort` | `DSH_PRO_TESTER_CAP_PROBE_EFFORT` | `false` | 主会话为 `high` / `xhigh` / `max` 时将并发探针思考档位封顶为 `medium` 以提速 |

其他环境变量：

- `MESH_PRO_TESTER_HOME`：覆盖插件状态根目录（默认 `~/.agent-mesh/pro-tester/`，各会话运行态存于 `runs/<sessionId>.json`）。
- `ALIYUN_IQS_API_KEY` / `ALIYUN_IQS_SEARCH_URL` / `ALIYUN_IQS_READ_URL`：联网检索密钥与自定义端点。
- `DSH_PRO_TESTER_WEB_SEARCH` / `DSH_PRO_TESTER_WEB_READ`：覆盖内置检索 / 读页脚本路径。

---

## 开发与架构

代码严格按单向依赖分层，并由 `test/architecture.test.ts` 与 `test/architecture-docs.test.ts` 在每次测试中自动校验（依赖方向、无环检查、客户端零宿主依赖、单文件 500 行预算、文档与磁盘一致）：

```text
src/
├── index.ts                # 宿主入口
├── client.tsx              # 客户端入口（对话区 Tab + 设置页 + 状态条/Dock 挂载）
├── pro-tester/
│   ├── domain/             # 零依赖纯领域模型（证据纪律、策略、清单、端点契约、修复监督、治理）
│   ├── method/             # 方法论唯一源（总纲 + 14 方向 Skill + 契约自检 + 时效核对）
│   ├── analysis/           # 客观事实采集器、.gitignore 过滤、仓库配置、套件盘点
│   ├── persistence/        # 按会话隔离的原子落盘、日志、治理与偏好存储
│   ├── git/                # 只读 git 扫描与提交目标展开
│   ├── dispatch/           # 并行探针调度池、结果吸收/兜底、用例真跑、自动复核队列
│   ├── reporting/          # Markdown 报告渲染、跨方向聚类与摘要回执
│   ├── tools/              # 9 个 tester_* 工具实现
│   ├── panel-rpc/          # /pro-tester 通道路由与 19 个 RPC 端点
│   ├── panel/              # React 工作区、向导、发现卡片、基线抽屉与偏好表单
│   └── host/               # Cordis 装配层、主会话与模型路由同步、修复监督中间件、IO 边缘适配器
└── utils/                  # 自包含 vendored 共享工具集
```

详细分层规则与设计决策见 [`docs/architecture.md`](docs/architecture.md) 与 [`docs/design.md`](docs/design.md)。

### 常用开发命令

```bash
npm run build             # 构建宿主产物（lib/index.js）与客户端产物（lib/client.js）
npm run dev               # 监听源码变更并增量构建
npm run typecheck         # TypeScript 严格类型检查（tsc --noEmit）
npm test                  # 构建并运行全量单测、架构守卫、契约与端到端测试
npm run check             # typecheck + test 全量门禁
npm run install:profile   # 打包并安装到本机当前 DSH desktop profile
npm run pack:installer    # 构建 dist/ 离线分发安装包（tgz + zip + SHA256SUMS）
npm run screenshots       # 真实跑一遍流程并重新生成 docs/assets/ 面板截图
```

---

## 能力边界

- **结构类语义判断**：事实工具可机械产出规模、依赖、重复、句柄、安全线索等证据，但业务语义层面的错层或分叉判断仍依赖探针实际执行与模型推理。
- **跨仓库目标不归并**：一次勾选多个 git 仓库时按仓库分别展开记录，不会跨仓库合并变更集。
- **跨探针去重粒度**：目前按「标题 + 位置」去重，尚未做跨探针语义聚类合并。
- **单会话单当前 run**：每个会话维护一份当前活跃 run（历史报告已保留在 `<repo>/.pro-tester/reports/` 中，但面板暂不提供历史 run 切换列表）。
- **报告交付通道**：报告自动落盘为 Markdown 并支持一键复制，暂未内置自动发表 PR 评论的外部集成。

---

## License

[MIT](LICENSE)
