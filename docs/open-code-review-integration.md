# 把 alibaba/open-code-review 的能力集成进 DSH

> 调研对象：<https://github.com/alibaba/open-code-review>（下称 OCR）
> 调研时间：2026-10-14 · 本机 `ocr` v1.13.0 · 本文每条结论都带跑过的命令与输出
> 这份文档是**调研 + 集成方案**，不是实现记录。落地形态见第 4/8 节，待定项见第 9 节。

---

## 0. 结论速览

1. **OCR 不是一个提示词，是一个 Go CLI 加一套确定性工程资产。** 真正难以自造的不是"让模型看 diff"，
   而是它那套**决定"评什么、按什么标准评、什么绝对不能送出去"的确定性逻辑**——54 篇分语言评审规则
   （247 KB）、97 条默认排除、115 个受支持扩展名、10 条密钥路径硬排除。这部分与模型无关，白拿。
2. **它有两条互斥的用法，我们该走"delegation"那条。** delegation 模式下 OCR **不调用任何 LLM**，
   只输出"该评哪些文件 + 每个文件适用什么规则"，评审本身由宿主（DSH）的模型做。**不需要 API key**，
   不产生第二份账单，且与 DSH 已有的子代理/证据纪律天然对齐。
3. **全链路已在本机跑通**（第 6 节）：`delegate preview` → `delegate rule` → `git diff` → 按规则评审。
   顺带用它审 pro-tester 自己的 `HEAD~1..HEAD`，**捞出一条真问题**（`writeConfigFlag` 非原子写 +
   `readConfig` 静默吞坏文件 → 开关被悄悄重置，第 6.3 节有可复现实验）。
4. **不建议走 ACP。** 虽然有 `acp/` 适配器，但它 experimental、只能从源码编译、要 Go 1.23+
   （本机**没装 go**），且仍然需要 OCR 侧配 LLM。
5. **落点建议：新起一个 `dsh-plugin-code-review`，而不是塞进 pro-tester。** 评审与测试是两件事，
   但两者共用同一套"证据纪律"设施（见第 5 节）。

---

## 1. 这个仓库到底是什么

| 项 | 值 | 证据 |
| --- | --- | --- |
| 语言 / 形态 | Go CLI，单文件自包含二进制 | `go.mod`；`npm/*/package.json` 按平台发二进制 |
| 安装 | `npm i -g @alibaba-group/open-code-review` → `ocr` | 本机已装 |
| 本机版本 | `open-code-review v1.13.0 (1672852) darwin/arm64` | `ocr --version` |
| 规则数据 | `go:embed system_rules.json rule_docs/*` —— **编进二进制** | `internal/config/rules/system_rules.go:89` |
| 规模 | 506 个 `.go`，24 MB | `git ls-files` 统计 |
| 许可 | Apache-2.0 | `LICENSE` |

顶层命令面（`ocr --help`）：

```
auth  completion  config  delegate  help  llm  review  rules  scan  session  version  viewer
```

两条互斥的运行模式：

* **managed（`ocr review` / `ocr scan`）**：OCR 自己调用配置好的 LLM 端点，跑它那套经过生产数据
  调优的提示词 + 工具集 + 定位/反思模块。**需要 `ocr config provider` + `ocr config model`。**
* **delegation（`ocr delegate`）**：OCR 只做确定性工程（选文件、配规则），**全程不碰 LLM**，
  评审交给宿主。`ocr delegate --help` 原文：*"Output review spec for host-agent delegation (no LLM required)"*。

**本机现状**：managed 模式当前**跑不了**——`ocr llm test` 报
`provider "dashscope" has no api_key ... configured`（`~/.opencodereview/config.json` 里只有
`provider: dashscope` / `model: glm-5.2`，没有 key；`DASHSCOPE_API_KEY` 等环境变量也都没设）。
`~/.opencodereview/sessions/` 下有 8 月以来的历史会话，说明以前配好过，现在 key 没了。
**这正好把 delegation 变成唯一无摩擦的入口。**

---

## 2. 值得集成的能力（按"DSH 没有 / 难自造"排序）

### 2.1 分语言评审规则库 —— 最值钱的一块

54 篇 Markdown 规则，共 247,592 字节，按语言/文件类型组织：

```
arkts astro bicep build_gradle c capnp cargo_toml composer_json cpp default elm freemarker
fsharp github_config github_workflows go graphql handlebars_mustache haskell java jinja json
jsonnet julia kotlin mapper_dao_xml matlab nim nix objc ocaml package_json php po pom_xml pot
prisma properties protobuf pug python r rego rust solidity swift terraform thrift
ts_js_tsx_jsx verilog vhdl vyper yaml zig
```

匹配靠一张**有序**的 glob 表（先命中先赢，54 条），落在
`internal/config/rules/system_rules.json`：

```json
{
  "default_rule": "default.md",
  "path_rule_map": {
    "**/*.{ts,js,tsx,jsx,mjs,cjs}": "ts_js_tsx_jsx.md",
    "**/*.go": "go.md",
    "**/pom.xml": "pom_xml.md",
    "...": "..."
  }
}
```

规则内容不是泛泛而谈，是**可执行的检查项**。以 TS 为例（`rule_docs/ts_js_tsx_jsx.md`，实跑输出节选）：

* 死代码：永不执行的分支、声明未读的变量、大段注释掉的代码
* 禁止 `var`；禁止 `==`/`!=`；禁止 `any`（除非注释说明）；禁止嵌套三元
* React：Hooks 规则、useEffect 依赖与清理、禁止在 render 里做副作用、禁止组件内声明组件
* 异步：必须错误处理；独立异步用 `Promise.all`；循环里区分独立/依赖
* 安全：XSS、`innerHTML`、禁止 `eval`/`Function()`/字符串形式 `setTimeout`、原型链污染

外加一个**内容嗅探**兜底：`.m` 同时是 MATLAB 和 Objective-C，`internal/config/rules/sniffer.go`
读首行非空内容判定，是 ObjC 就换 `objc.md`（只装饰 system 层，用户规则仍然压得住它）。

### 2.2 确定性文件选择（`delegate preview`）

一次调用给出：模式（workspace/range/commit）、refs、`merge_base`、可评文件清单、被排除文件清单
**及排除理由**。排除理由是一个封闭枚举（`internal/model/preview.go:11-24`）：

| 理由 | 含义 | 能被 include 规则救回来吗 |
| --- | --- | --- |
| `unsupported_ext` | 扩展名不在 115 个白名单里 | 能（用户 include） |
| `default_path` | 命中 97 条默认排除（测试/夹具/快照/生成物/lockfile/缓存目录） | 能 |
| `user_exclude` | 用户 `--exclude` 或 `rule.json` 的 exclude | — |
| `secret_exclude` | **密钥路径硬排除**（`.ssh/`、`id_rsa`、`.npmrc`、`.env*`…） | **不能**，无豁免 |
| `provider_directory` | `vendor/` `node_modules/` `target/` `.idea/` 等 12 个 | **不能**，无豁免 |
| `deleted` | 删除的文件（保留在清单里，但不下发） | — |
| `binary` | 二进制 | — |
| `too_large` | 单文件 diff 超过 token 上限 | — |

`secret_exclude` 这条在 agent 流程里是**安全边界**：不管宿主怎么配 include，凭据文件都不会被读出、
更不会被送进模型。`internal/config/allowlist/default_secret_patterns.json` 共 10 条，
另有 `.env` / `.env.*` 前缀判定，但 `.env.example` `.env.sample` `.env.template` 例外放行。

### 2.3 规则分层与合并

四层，先命中先赢（`internal/config/rules/system_rules.go:290-293`）：

1. `--rule <path>`（custom，最高）
2. `<repo>/.opencodereview/rule.json`（project）
3. `~/.opencodereview/rule.json`（global）
4. 内嵌 system（最低）

`rule.json` 的 schema 很干净（`ProjectRuleEntry`，同文件 `:205`）：

```json
{
  "rules": [
    { "path": "internal/llm/providers.go", "rule": "……检查项……", "merge_system_rule": true }
  ],
  "include": ["**/*.ts"],
  "exclude": ["**/generated/**"]
}
```

`merge_system_rule: true` 表示"我的规则**追加**在系统规则之上"，而不是替换。OCR 仓库自己就用了这招
（`.opencodereview/rule.json` 给 `providers.go` 加了一条很详细的一致性规则）。

### 2.4 其余能力

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 全文件扫描 | `ocr scan [--path a,b] [--preview]` | 不依赖 diff，审计陌生代码库 |
| 规则调试 | `ocr rules check <path>` | 看某个路径最终命中哪条规则 |
| 会话 | `ocr session list/show/comments/compare/export/rm` | JSONL 存 `~/.opencodereview/sessions/<cwd-slug>/`；`export` 出单文件 HTML |
| 查看器 | `ocr viewer` | WebUI 回放会话 |
| SARIF | `ocr review -f sarif` | CI 里对接代码扫描平台 |
| MCP | `internal/mcp/` | 给 OCR 自己的评审 agent **加**外部工具 |
| 基准 | AACR-Bench | 50 仓库 / 200 PR / 10 语言 / 1505 条人工标注 |
| 编辑器/CI | `extensions/{idea,vscode}`、`examples/{github_actions,gitlab_ci,gerrit,codeup,bitflic}` | — |

**内部流水线**（managed 模式，`internal/`）：`diff`（取 diff、解析 hunk、处理 CRLF/引号路径/跨文件迁移）
→ `agent.selection`（选文件）→ 打包分组 → `config/rules` 配规则 → `llmloop` 并发跑子任务
→ 定位 + 反思 → `output`（text/json/sarif）→ `session` 落盘。

### 2.5 managed 模式的 JSON 形状（留给将来接 managed 时用）

`cmd/opencodereview/output.go:318-337` 的 `jsonOutput`：

| 字段 | 说明 |
| --- | --- |
| `status` | `"success"` |
| `llm` | `{provider, model}` —— **记进证据，否则不知道这条结论是谁下的** |
| `trace_id` | 链路追踪 |
| `message` | 无发现时是 `"No comments generated. Looks good to me."` |
| `summary` | `files_reviewed` / `comments` / 各类 token 计数 / `elapsed` / `budget_exceeded` |
| `tool_calls` | 总数、按工具分布、失败数与失败详情 |
| **`comments`** | **发现数组，元素就是上面的 `LlmComment`** |
| `groups` | 文件分组信息 |
| **`warnings`** | **部分失败在这里，不在退出码里**（见第 7 节） |
| `project_summary` | 整体结论 |
| `resume` / `session_id` / `manifest` | 续跑与运行清单（`run manifest` 里有 `rule_config_sha256`） |
| `retry_report` | LLM 重试报告（首跑成功时不出现，保证字节级兼容） |

---

## 3. 集成机制（四种，逐条给验证过的命令）

### 机制 A：Delegation —— **推荐**

OCR 出"评什么 + 按什么标准"，DSH 出智能。**不需要 LLM key。**

```bash
# ① 选文件
ocr delegate preview --format json [--from main --to feat] [-c <sha>] [--exclude '...'] [--repo <dir>]
# ② 配规则（把 ① 里的可评文件路径原样传进来，按规则内容分组返回）
ocr delegate rule --format json <path1> <path2> ...
# ③ 取 diff（用 ① 回给的 mode/refs 拼）
git --no-pager diff --no-ext-diff --no-textconv --no-color <merge_base>..<to> -- "<path>"   # range
git --no-pager show --no-ext-diff --no-textconv --no-color <commit> -- "<path>"             # commit
git --no-pager diff --no-ext-diff --no-textconv --no-color HEAD -- "<path>"                 # workspace
cat "<path>"                                                                                # 未跟踪文件
```

实跑（pro-tester 自己的 `HEAD~1..HEAD`）验证过 ①②③ 全通，输出见第 6 节。

### 机制 B：Managed —— 质量最高，但要配 key

```bash
ocr review --audience agent --format json --output result.json
ocr scan   --audience agent --format json --path src/foo.ts
ocr llm test          # 连通性自检
```

`--audience agent` = 只出 summary、不出进度行（给 agent 吃的形态）。这条路能拿到 OCR 那套
经生产验证的提示词/工具集/定位反思模块，以及它宣称的"比通用 agent 精度更高、token 约 1/9"。
代价：**第二份模型账单、密钥要落在这台机器上、过程对 DSH 不透明**。

### 机制 C：把规则当数据直接取

`rule_docs/*.md` + `system_rules.json` + 三份 allowlist JSON 都是 Apache-2.0，可以直接 vendor
（约 260 KB）。好处是零二进制依赖、离线、可版本钉；坏处是**丢失文件选择逻辑、更新会漂移**
（规则库显然在演进）。建议只在"没装 `ocr`"时当降级路径，不做主路径。

### 机制 D：ACP —— 不推荐

`acp/` 是一个独立 Go module 的 ACP v1 stdio 适配器，把 OCR 暴露成 ACP agent server
（`/review`、`/scan` 命令）。但：*"experimental and currently unstable… available only for local
compilation from source"*，要 Go 1.23+（编 OCR CLI 本体要 Go 1.25.5+），**本机没装 go**，
而且它仍然需要 OCR 侧配 LLM。排除。

---

## 4. 三种落点形态

| 形态 | 是什么 | 优点 | 缺点 |
| --- | --- | --- | --- |
| **① 新插件 `dsh-plugin-code-review`**（推荐） | 复制 pro-tester 的三段装配（skill + tools + 面板通道），换一套评审语义 | 职责单一；评审与测试互不拖累；可独立发版 | 需要新起一个包，装配代码有重复 |
| ② 并进 `dsh-plugin-pro-tester` | 在现有插件里加一个"评审模式" | 复用装配、状态、面板骨架 | 插件定位模糊；`pro-tester` 的 skill 描述会变成"测试+评审"两件事 |
| ③ 只做 skill（零代码） | 把 OCR 自带的 `skills/open-code-review-delegate/SKILL.md` 装成 DSH skill，靠模型自己跑 bash | 今天就能用；零维护 | 没有机械保证——覆盖率、排除理由、密钥边界全靠模型自觉，**跑没跑、跑全没跑看不出来** |

**建议 ①**。核心理由：OCR 最硬的纪律是"**preview 列出的每个文件都必须以 reviewed 或 skipped
收场，skipped 必须给理由，最后报 `coverage_rate`**"。这条纪律只有在**工具体系**里才钉得住
（形态 ③ 里它只是一句提示词，模型跳过三个文件你无从发现）。而"钉得住"恰好是 DSH 插件的强项。

**形态 ② 的额外代价（调研中发现，容易低估）**：pro-tester 有一整套**架构守卫测试**在跑——
每个源文件 ≤ 500 行（`test/architecture.test.ts:23,197-210`）、`host/` 目录文件清单固定且 ≤ 140 行
（`architecture-docs.test.ts:44-87`）、新增源文件必须在 `docs/architecture.md` 里**按层登记**
（`:106-115`）、层的依赖方向不许反向、`host/` 里只有 `case-io`/`report-io`/`temp-clean` 允许
spawn 与写盘（`:44-69`）、面板端点必须既有实现又有面板侧调用方否则测试失败
（`test/client-entry.test.ts:143-155`）。往里面加一个评审子系统，等于要同时满足所有这些约束，
还要把 `docs/design.md`（已经滞后：写着"80 条测试"实际 95 个、写着三个 tab 实际两个、
工具表列 7 个实际 9 个）一起对齐。**独立插件可以把这些守卫按自己的形态重写一遍，不必迁就既有的分层命名。**

---

## 5. 推荐的 DSH 架构

### 5.1 装配三段（与 pro-tester 同构，已核对到行）

参照 `src/pro-tester/host/install.ts`：

* **skill**：`install.ts:78` `const skills = readService<{register?...}>(ctx,'skills')` →
  `install.ts:80-90` `ctx.effect(() => skills.register?.({name, description, whenToUse, content, source:'runtime'}), '…unregister…')`。
  **必须用 `ctx.get('skills')` 而不是 `ctx.skills`**——后者对没声明 inject 的服务会抛
  `cannot get property "skills" without inject`，而这一句抛出去会让**后面两步全都不执行**
  （症状是"插件装了但什么都没有"）。
* **工具**：`install.ts:104` `for (const tool of goodTesterTools(toolDeps)) ctx.tools.register(tool)`
* **面板通道**：`install.ts:107-126` `installRpcChannel({ctx, channel:'/pro-tester', dispatch})`；
  底层是 `webServer.register({kind:'prefix', path: channel, handler})`（`utils/rpc-channel.ts:108`），
  用 `connection.requestRejection` 当信任闸（`:100`）。

新插件照抄这三段，通道换 `/code-review`。

### 5.1.1 工具定义的确切形状

`defineTool` 来自 `@deepseek-ai/dsh-tools`，范式文件是 `src/pro-tester/tools/run.ts:15-116`：

```ts
import { defineTool } from '@deepseek-ai/dsh-tools';

export function reviewTool(deps: ToolDeps) {
  return defineTool({
    name: 'review_preview',
    description: '…纪律写在这里…',           // description 被当作契约，纪律会重复写进去
    parameters: { target: { type: 'string', description: '审哪块', required: true } },
    output: text,                              // shared.ts:51 的 {schema, render}，返回**字符串**
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));   // exec.agent.session.id
      deps.log('review_preview：调用', { … });          // traced() 包装，见 tools/index.ts:61-76
      return JSON.stringify(payload, null, 2);         // 工具返回的是字符串
    },
  });
}
```

**两条硬约束**（照抄时要遵守，否则会撞上仓库自己的架构守卫）：

1. **工具文件里不许 `import 'node:'`。** pro-tester 的所有 IO 都是注入进去的
   （`ToolDeps`：`subagents()` / `reportFile` / `signalFor` / `log`…，见 `tools/shared.ts:20-48`），
   spawn 与写盘只允许出现在 `host/case-io.ts`、`host/report-io.ts`、`host/temp-clean.ts`。
   所以调 `ocr` 必须做成一个**注入的 seam**（照 `caseIo` / `reportFileIo` 的样子），
   不能直接在 `tools/review.ts` 里 `spawn`。
2. **每个源文件 ≤ 500 行**、`host/` 下的文件清单固定且 ≤ 140 行，新增源文件要在
   `docs/architecture.md` 的模块图里**按层登记**——`test/architecture.test.ts` 与
   `test/architecture-docs.test.ts` 会拦（文件预算 `architecture.test.ts:23,197-210`，
   模块图 `architecture-docs.test.ts:106-115`，host 清单 `:44-87`）。

### 5.2 工具面（建议 5 个）

| 工具 | 干什么 | 关键点 |
| --- | --- | --- |
| `review_preview` | 包 `ocr delegate preview --format json` | 返回值里同时给出**覆盖率义务清单**（每项 `(path,status)`），后续提交必须逐项交代 |
| `review_rules` | 包 `ocr delegate rule --format json <paths>` | 按规则内容分组返回；**按组分派子代理**的天然边界 |
| `review_submit` | 收 findings，校验后落盘 | **硬校验**：① 每个 preview 项都已交代；② 每条 finding 有 `path` + `content`；③ `start_line/end_line` 落在 diff 的新行范围内；④ 行号不在改动范围内的降级为"文件级评论" |
| `review_report` | 出报告（写文件，回执只给路径+计数） | 抄 `tester_report` 的形状：报告进文件，对话里只留回执 |
| `ocr_review`（可选） | 包 `ocr review --audience agent --format json` | managed 模式；**默认不启用**，检测到 `ocr llm test` 通过才暴露 |

`review_submit` 的校验是这个插件存在的理由——它把 OCR 的覆盖率纪律从"提示词"变成"绕不过去的门"。

### 5.3 复用 pro-tester 已有的设施（不要重写）

| 需要的东西 | pro-tester 里的现成实现 | 位置 |
| --- | --- | --- |
| 只读 git 执行 + 并发上限 4 + `core.quotePath=false` | `gitRead()` / `mapPool()` | `src/pro-tester/git/exec.ts:60,79,95` |
| 子进程监督（detached + 进程组 SIGTERM→SIGKILL + 4 MB 输出上限 + 超时码 124 / 未起来 126,127） | `runCommand` + `caseIo` 适配器 | `src/pro-tester/host/case-io.ts:64-116` |
| 面板 RPC 通道 | `installRpcChannel` | `src/utils/rpc-channel.ts:108` |
| 诊断留痕 | `diag.info/warn` | `src/utils/diag.ts` |
| 原子写 / 文件锁 | `writeFileAtomic` / `withFileLock` | `@deepseek-ai/dsh-atomic-write`（已用于 `run-journal.ts:18`） |
| 报告落盘（写文件、回执只给路径+计数） | `reportFileIo` | `src/pro-tester/host/report-io.ts:32-116` |
| 把结论推回主会话 | `notifyMainSession`（发**用户**消息的清单） | `src/pro-tester/host/notify.ts:46-75` |
| 子代理续话/回收 | `resident.ts` / `agents.ts` | `host/resident.ts:23-69`、`host/agents.ts:61-84` |

`git/exec.ts:8-10` 那条注释值得原样继承：**`core.quotePath=false` 不关掉，非 ASCII 路径会被 git
输出成 C 引号串，改动的文件被静默丢掉**——评审场景下这是"少了文件却看起来正常"。

`host/case-io.ts:37-39` 还有一条同样值得继承的细节：跑用户命令前会**剥掉 `NODE_TEST*` 环境变量**，
避免外部配置污染结果。

### 5.4 子代理分派策略

OCR 的 `delegate rule` 已经把文件**按规则内容分组**了，这就是现成的分派边界：

```
preview → N 个可评文件
rule    → M 个规则组（M ≪ N，同语言同规则归一组）
对每个组：git diff 组内每个文件 → 交给一个子代理（干净的上下文 + 该组规则）→ 回收 findings
```

与 pro-tester 的"默认把全部方向并行放出去"是同一套哲学：**覆盖面是默认值，收窄要显式**。

### 5.5 skill 内容

`code-review` skill 承载方法论（可大量借鉴 OCR 自己的
`skills/open-code-review-delegate/SKILL.md`）：覆盖率义务、只看改动行（`+` 行）、严重度分级
（critical/high 必报，medium 带上下文，low 除非明显有价值否则**静默丢弃**）。

**finding 的字段照抄 `model.LlmComment`（`internal/model/review.go:7-21`），不要自创。**
理由：delegation skill 里描述的输出结构只是它的**子集**，照抄之后产出的东西与 OCR 自家的
session / viewer / SARIF 是同一套形状，将来要落盘、要导出、要"一键套用建议"都不用再做转换。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `path` | 是 | 相对仓库根 |
| `content` | 是 | 问题描述 |
| `start_line` / `end_line` | 是（结构体里非 omitempty） | 新文件里的行号 |
| `category` | 否 | bug / security / performance / maintainability / test / style / documentation / other |
| `severity` | 否 | critical / high / medium / low |
| `existing_code` | 否 | 被替换的代码 |
| `suggestion_code` | 否 | 建议替换成的代码——**有它才能"套用修复"** |
| `thinking` | 否 | 模型的分析过程 |

### 5.6 证据纪律（把 pro-tester 的规矩搬过来）

pro-tester 的核心规矩是"**发现的等级由证据本身推**：跑过的命令 + 观察到的输出才算已验证，
只读代码就是仅静态"。评审场景要加一条**代码评审特有的**：**行号的可验证性**——
finding 声称的行号必须真的落在该文件的 diff 新行范围内，落不进去就降级为"文件级"，
不允许出现"位置漂移"（OCR 自己在 README 里把 position drift 列为通用 agent 的头号毛病）。

---

## 6. 已跑通的端到端证据

### 6.1 环境

```
$ ocr --version
open-code-review v1.13.0 (1672852) darwin/arm64   built at: 2026-10-13T09:57:51Z
```

### 6.2 三步链路（在 pro-tester 仓库上实跑）

```bash
$ ocr delegate preview --from HEAD~1 --to HEAD --format json
{
  "schema_version": "1",
  "mode": "range",
  "from": "HEAD~1", "to": "HEAD",
  "merge_base": "7b758ba2ae6f791f95cb83c71a7b36be502f8b88",
  "total_files": 11, "reviewable_count": 6, "excluded_count": 5,
  "reviewable_files": [
    { "path": "src/client.tsx", "status": "modified", "insertions": 10, "deletions": 7 },
    { "path": "src/pro-tester/panel-rpc/settings-handlers.ts", "status": "added", "insertions": 58, "deletions": 0 },
    ... 4 more
  ],
  "excluded_files": [
    { "path": "docs/architecture.md", "exclude_reason": "unsupported_ext", ... },
    { "path": "test/panel-rpc.test.ts", "exclude_reason": "default_path", ... },
    ... 3 more
  ]
}

$ ocr delegate rule --format json <那 6 个路径>
{ "schema_version": "1", "groups": [ {
    "group_id": 1, "source": "system",
    "pattern": "**/*.{ts,js,tsx,jsx,mjs,cjs}",
    "files": [ ...6 个... ],
    "rule": "#### Obvious Typos or Spelling Errors … #### React Best Practices … #### Code Security Checks …"
} ] }
```

注意两件有意思的事：**11 个改动文件里只有 6 个进评审**——`docs/*.md` 因为扩展名不在白名单
（`unsupported_ext`），`test/*.test.ts` 因为命中默认排除（`default_path`）；而 6 个 TS 文件
**共享同一组规则**，所以 `rule` 只回了一段 3263 字符，而不是 6 份。

### 6.3 用这套流程审 pro-tester 自己 → 捞到一条真问题

按 OCR 规则里的《Correctness / Test Coverage / Code Quality》逐条查
`src/pro-tester/persistence/config.ts` 的新增代码，发现：

**`writeConfigFlag()` 用非原子写，而 `readConfig()` 把坏文件静默当空对象——两者叠加会让"写到一半"
变成"其余开关全部悄悄重置"。**

* 根因 1：`config.ts:93` `writeFileSync(path, …)` —— `writeFileSync` 先截断再写，进程在中间被杀
  就留下半截 JSON。
* 根因 2：`config.ts:78-80` `readConfig()` 的 `catch { return {} }` —— 坏文件被**静默**降级成空配置，
  不抛、不报、面板上看不出来。
* 根因 3：`writeConfigFlag` 的 read-modify-write **没有加锁**，两次并发保存（面板连点两下、
  两个窗口）会丢一次更新。
* 对照：**这个代码库自己已经在用原子写** —— `run-journal.ts:18` 导入了
  `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic`，该模块还同时导出 `withFileLock`。
  所以这不是"缺依赖"，是漏用了自家约定。

可复现实验（`node --import tsx`，用 `MESH_PRO_TESTER_HOME` 指到临时目录）：

```
健全文件 -> {"reuseChildren":true,"keepTemp":true}
  reuseChildren = true
  keepTemp      = true

被截断的文件内容 -> "{\n  \"reuseChildren\": tr"
readConfig() -> {}   <-- 静默吞掉，当成空配置
  reuseChildren = false  <-- 用户设的 true 没了
  keepTemp      = false  <-- 一起没了

@deepseek-ai/dsh-atomic-write 可用: withFileLock,writeFileAtomic
```

**改法**：`writeConfigFlag` 换成 `writeFileAtomic`，read-modify-write 用 `withFileLock` 包住；
`readConfig` 至少要区分"文件不存在"（真的是空配置）与"文件存在但解析失败"
（**坏了**，该抛或至少在面板上报警），否则数据丢失永远是静默的。

这条发现的意义不只是"有个 bug"——它证明**这条集成路线真的能产出可复现、可落地的问题**，
而不是"读了一遍觉得这里可能有问题"。

---

## 7. 坑与对策

| 坑 | 现象 / 证据 | 对策 |
| --- | --- | --- |
| **二进制找不着** | 本会话真实踩到：同一台机器上 `command -v ocr` 时有时无（当时 `npm i -g` 正在替换符号链接，版本从 v1.11.7 跳到 v1.13.0）。DSH 是 macOS GUI 应用，**不继承 shell 环境** | 解析顺序：配置项 → `DSH_OCR_BIN` 环境变量 → `PATH` → 常见安装位（`~/.nvm/versions/node/*/bin/ocr`、`/opt/homebrew/bin/ocr`、`/usr/local/bin/ocr`）；找不到就给一条**能照着做的**安装指令，不要报 ENOENT 了事 |
| **版本门** | `delegate --format json` 需要 **≥ v1.9.0**；`--audience agent` 是后加的；`ExcludeBinary`/`ExcludeTooLarge` 也是后加的枚举值 | 启动时取一次 `ocr --version` 记进证据；`unknown flag: --format` 要专门识别（OCR 自己的 skill 就是这么处理的） |
| **`--background` 双限制** | 原文件 ≤ 1 MiB，且清洗后 ≤ 8000 字符，超了直接失败 | 超长背景**先摘要再传**，绝不静默截断；且**不要**把摘要文本拼进双引号 shell 模板（`$()`/反引号仍会被求值），用临时文件 + `--background-file`（OpenCode 插件就是这么做的：`mkdtemp` + `0600` + `wx`） |
| **大 diff** | 一次性读进对话会撑爆上下文 | 加 `--output="<绝对路径，仓库外>"`，读完删掉；分块读 |
| **ref 注入** | `--from`/`--to`/`--commit` 会被拼进 git 命令 | OCR 侧已有 `validateReviewRefs` 兜底；宿主侧也**不要**用 `shell: true`，一律 argv 数组（OpenCode 插件用 `shell:false`） |
| **非 ASCII 路径** | git 默认 C 引号串 | 所有 git 调用带 `-c core.quotePath=false`（`git/exec.ts:64` 已有此约定） |
| **输出上限** | 大仓库 preview 可能很大 | 抄 OpenCode 插件的 10 MiB 安全上限 + 超限即杀进程组 |
| **退出码** | "有 findings" 与"跑失败"必须分得开 | **不要用退出码当"有无问题"的信号**。OCR 的聚合语义是"**只要有任何一组成功就退 0**，只有全军覆没才非 0"（`pages/src/content/docs/en/faq.md:235-240`），部分组失败只体现在 JSON 的 `warnings` 数组里（text 模式在 stderr）；`--max-tokens-budget` 又是另一套（超预算的部分结果照样退 0）。**一律以解析 JSON + 读 `warnings` 为准。** |
| **进程组清理** | OCR 会起 git 子进程；杀父不杀孙会留孤儿 | `detached:true` + `process.kill(-pid)`，超时后 SIGTERM→3s→SIGKILL（`case-io.ts:70` 与 OpenCode 插件同款） |
| **别假装跑了** | 最坏的一种失败：OCR 没装上/超时，却报"评审完成" | 抄 pro-tester 的规矩：派不出去就**如实写进时间线**，覆盖率分母照实算 |

---

## 8. 分阶段落地

| 阶段 | 内容 | 产出 | 依赖 |
| --- | --- | --- | --- |
| **P0 冒烟**（0 代码） | 把 OCR 的 `skills/open-code-review-delegate/SKILL.md` 内容手工喂给 DSH，跑一次真实评审 | 确认流程与产出形态符合预期 | 无（`ocr` 已装） |
| **P1 只读工具 + skill** | `review_preview` / `review_rules` + `code-review` skill | 选文件与配规则机械化；覆盖率仍靠自觉 | 无 |
| **P2 提交面与硬校验** | `review_submit`（覆盖率 + 行号校验）+ `review_report` | **覆盖率与行号钉死**；这就是插件的立身之本 | P1 |
| **P3 子代理分派** | 按规则组并行派探针 | 大 changeset 可扩展 | P2 |
| **P4 面板** | `/code-review` 通道：范围、覆盖率进度、findings（严重度/类别筛选）、一键修复 | 可视 | P3 |
| **P5 managed 模式**（可选） | `ocr_review` 工具，检测到 `ocr llm test` 通过才暴露 | 想要 OCR 那套调优过的流水线时可用 | 需要 LLM key |
| **P6 规则层接入** | 从 DSH 侧写 `.opencodereview/rule.json`（把项目约定注入评审） | 评审能吃到项目自己的规矩 | P2 |

P0/P1 一两天，P2 是关键路径，P3–P4 是大头。

---

## 9. 待定（需要你拍板）

1. **落点**：新起 `dsh-plugin-code-review`（建议），还是并进 `dsh-plugin-pro-tester`？
2. **模式**：只做 delegation（不要 key，建议），还是同时把 managed 也接上（要配 `ocr` 的
   provider/model + key）？
3. **范围**：只做"改动评审"，还是把 `ocr scan`（全文件审计）也纳进来？
4. **本机 `ocr` 的 key**：managed 模式目前因为没 key 跑不了。要不要顺手配一下
   （或者干脆确认只走 delegation，把这条彻底排除）？

---

## 附：本次调研跑过的命令

```bash
# 仓库获取（HTTPS 被墙，走 SSH）
git clone --depth 1 git@github.com:alibaba/open-code-review.git

# 能力盘点
ls internal/config/rules/rule_docs/ | wc -l          # 54
cat internal/config/rules/rule_docs/*.md | wc -c     # 247592
node -e "…supported_file_types/default_exclude_patterns/default_secret_patterns…"
                                                     # 115 / 97 / 10

# 链路验证（在 pro-tester 仓库）
ocr delegate preview --from HEAD~1 --to HEAD --format json
ocr delegate rule --format json <6 个可评文件>
git --no-pager diff --no-ext-diff --no-textconv --no-color <merge_base>..HEAD -- "<path>"
git --no-pager show HEAD:src/pro-tester/persistence/config.ts
git --no-pager blame --no-textconv -L 1,3 -- src/pro-tester/persistence/config.ts

# 模式与配置
ocr --version            # v1.13.0
ocr llm test             # 报 provider dashscope 没有 api_key
ocr delegate --help / ocr review --help / ocr scan --help / ocr session --help

# 发现的复现
node --import tsx /tmp/probe-torn-write.mts
```
