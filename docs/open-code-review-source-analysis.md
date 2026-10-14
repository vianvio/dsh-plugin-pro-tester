# alibaba/open-code-review 源码级剖析：它到底做了什么，能不能复刻

> 结论先行：**能复刻，而且这不是逆向工程，是移植。** 最难的东西——提示词、规则库、阈值、过滤判据——
> 全都开源躺在仓库里，加起来不到 300 KB。真正的壁垒不是代码也不是提示词，而是**在千万级真实缺陷上
> 迭代出来的那些阈值与判据**；但它们被**写下来了**。
> 一切结论带 `文件:行` 或跑过的命令。调研于本机 `ocr` v1.13.0 对应源码（clone 于 2026-10-14）。

---

## 0. 量级：复刻到底要多少代码

非测试 Go 行数（`find <dir> -name '*.go' ! -name '*_test.go' | xargs cat | wc -l`）：

| 包 | 行数 | 属于"评审引擎"吗 |
| --- | --- | --- |
| `internal/agent/` | 3,275 | ✅ 编排、选文件、分组、覆盖、预算 |
| `internal/llmloop/` | 1,621 | ✅ agent 循环、压缩、重试 |
| `internal/tool/` | 1,669 | ✅ 5 个工具 + 评论文本修复 |
| `internal/diff/` | 1,830 | ✅ git diff → 模型（最烦的一块） |
| `internal/gitcmd/` | 215 | ✅ git 子进程封装 |
| `internal/model/` | 127 | ✅ 数据结构 |
| **引擎小计** | **8,737** | |
| `internal/llm/` | 6,237 | ❌ 各家供应商适配（DSH 已有模型接入） |
| `internal/session/` | 3,544 | ❌ 会话/manifest 落盘 |
| `internal/viewer/` | 2,120 | ❌ WebUI 回放 |
| `internal/scan/` | 1,858 | ➖ 全文件扫描（另一条链） |
| `internal/chatgptauth/` | 1,359 | ❌ Sign in with ChatGPT |
| `internal/telemetry/` | 911 | ❌ OTel |
| `internal/mcp/` | 381 | ❌ MCP 客户端 |
| 其余零碎 | ~600 | |
| `cmd/opencodereview/` | 10,682 | ❌ CLI 命令面 |
| **全仓库** | **~36,000** | |

**要复刻的是左边那 8.7k 行。而且其中 agent loop、工具调用、并发调度这部分 DSH 已经有了**
（子代理 + 工具 + 并发池），所以真正需要新写的是**确定性编排 + 4 个 LLM 环节的判据**，量级会更小。

---

## 1. 它具体做了什么：七步流水线

### 第 1 步 · 取 diff → 逐文件模型（`internal/diff/`，1,830 行）

三种模式（`internal/diff/git.go:44-49`）：`ModeWorkspace`（暂存+未暂存+未跟踪）、`ModeCommit`（对父提交）、
`ModeRange`（`merge-base(from,to)..to`）。

把它单独成包且写了 4,003 行测试，是因为这里全是**看起来不重要、错了会静默丢文件**的活：

* 解析 unified diff 的 hunk（`parser.go`、`hunk.go`）
* CRLF 行尾（`crlf_test.go`）
* **git 的 C 引号路径**（`"src/\346\226\207.md"`）——`quotedpath.go`、`git_cquoted_test.go`；
  不处理就会 `existsSync` 落空，**改动的文件被静默丢掉，范围看起来正常其实少了文件**
* 跨文件重命名/迁移（`relocation.go`、`relocate_across_files_test.go`）
* 3 行上下文（`DiffContextLines = 3`，`git.go:26`）

### 第 2 步 · 选文件：7 道闸（`internal/agent/selection.go`，127 行）

`whyExcluded()`（`selection.go:70-103`）**顺序**执行，先命中先返回：

```
1. IsBinary                        → binary
2. IsSecretPath(Old or New)        → secret_exclude   ← 无豁免，任何 include 都救不回来
3. FileFilter.IsUserExcluded       → user_exclude
4. HasInclude && IsUserIncluded    → 直接放行（跳过 5、6）
5. !IsAllowedExt(ext)              → unsupported_ext   （115 个扩展名白名单）
6. IsExcludedPath(path)            → default_path      （97 条模式）
7. （在 selectFiles 里）token 超限 → too_large
```

`secret_exclude` 排在用户规则**之前**，注释写得很明白（`selection.go:80-82`）：
*"Ahead of both user rules: no include glob can admit a credential path, and no user exclude can claim it
under a different reason."* —— 密钥文件不是"默认不评"，是**评不了**。

`selectFiles()`（`selection.go:43-63`）是**纯函数**：无输出、无副作用、不碰 git、不碰 LLM。
注释解释了为什么（`selection.go:38-42`）：*"`--preview` 和真实运行消费的是同一个答案，而不是各自推导一份
——那正是让两者漂移的原因（#782）"*。**这是个可以直接抄的设计决策**：预览与执行必须共用同一个纯函数。

### 第 3 步 · 配规则（`internal/config/rules/`）

四层，先命中先赢（`system_rules.go:290-293`）：`--rule` → `<repo>/.opencodereview/rule.json` →
`~/.opencodereview/rule.json` → 内嵌 system。

system 层是一张 **54 条的有序 glob 表**（`system_rules.json`）指向 **54 篇规则文档（247,592 字节）**，
全部 `go:embed`（`system_rules.go:89`）。另有一个装饰器：`.m` 文件读首行内容判断是 MATLAB 还是
Objective-C，是 ObjC 就换 `objc.md`（`sniffer.go`）——而且**只装饰 system 层**，保证用户规则仍然压得住它。

### 第 4 步 · 分组（`internal/agent/grouping.go`，391 行）

`groupDiffs()`（`grouping.go:68`）：

* **文件数 ≥ 4 且改动总行数 ≥ 200** → 调一次 LLM（`GROUPING_TASK`），输出 JSON 数组，每组最多 10 个文件。
* 否则走 `groupWithoutLLM()`（`grouping.go:115`），策略二选一：`GroupingBundleAll`（全塞一组）
  或 `GroupingPerFile`（一文件一组）。
* 之后两道兜底阀门：`enforceMaxFilesPerGroup()`、`enforceGroupTokenBudget()`（组太大就退化成按文件分组）。

分组提示词的价值在一句话上（`grouping_task_system.md`）：

> Files in the same group typically: … Are i18n/config variants of the same resource
> (e.g. message_en.properties and message_zh.properties)

`message_en.properties` 和 `message_zh.properties` 要**一起看**——这个知识值得用一次 LLM 调用换。

### 第 5 步 · 每组一个子任务（`agent.go:executeGroupSubtask`，`:1379`）

外层并发（`dispatchSubtasks`，`agent.go:629`），默认 8 路（`--concurrency`），每组独立 `context.WithTimeout`
（超时 = 单任务超时 × 轮数，`agent.go:677`），**每组 `recover()` 兜 panic**（`agent.go:737-750`）：
一个组崩了只算它自己失败，其他组照常完成。

组内三步：

**(a) PLAN 阶段**（可选，`agent.go:1403-1430`）。触发条件 `Template.PlanRequired()`（`template.go:67-79`）：

```
单文件改动 ≥ 50 行           → 要 plan（抓一次大改写）
或 文件数 ≥ 2 且总改动 ≥ 100 行 → 要 plan（抓几个中等文件合起来需要结构化指引）
```

plan 提示词要求模型输出**结构化的风险清单**（`plan_task_system.md`）：每条给严重度 `[high|medium|low]`、
问题描述、以及 **计划调用哪些工具**（带参数与理由）。注意提示词里明确写着
*"Tools are for reference purposes only and must not be actually invoked"* ——
**这一步不真的调工具，只产出"打算怎么查"**，然后作为 `plan_guidance` 塞进主任务的提示词。

**(b) MAIN 多轮循环**（`agent.go:1451-1493`）。轮数 = `MAX_REVIEW_ROUNDS`，由 `--effort` 决定
（`effort.go:38-42`）：`low=1 / medium=2 / high=3`。有一条很关键的细节（`agent.go:1467-1471`）：

```go
// Round 2+ strips the plan to avoid it acting as a coverage ceiling.
roundPlan := planResult
if round > 1 {
    roundPlan = ""
}
```

**第二轮把 plan 摘掉**——否则模型会把第一轮那份计划当成"要看的就这些"，反而变成覆盖上限。
同时把"已确认的发现"回灌（`buildConfirmedCommentsBlock`）让它别重复报。

每轮内是一个标准 agent loop，最多 **100 次工具调用**（`MAX_TOOL_REQUEST_TIMES`）。工具集就 6 个
（`internal/tool/definitions.go:19-24`）：

| 工具 | 干什么 |
| --- | --- |
| `file_read` | 读完整文件（提示词里明说"diff 只显示改动，其他要用工具查"） |
| `file_read_diff` | 读别的变更文件的 diff |
| `code_search` | 全仓搜索 |
| `file_find` | 按名字找文件 |
| `code_comment` | **提交一条评审意见**（这就是产出） |
| `task_done` | 结束本组 |

工具集是被**裁剪过**的：README 说这是"分析大规模生产数据的工具调用链（调用频率分布、单工具重复率、
新工具对整条链的影响）后蒸馏出来的"。对照通用 agent 的几十个工具，6 个是刻意收窄的。

**(c) REVIEW_FILTER 阶段**（`agent.go:1798` `executeGroupReviewFilter`）。

### 第 6 步 · 后处理：定位 + 反思（这是 README 说的两个模块）

**定位（positioning）= `RE_LOCATION_TASK`**：当 `code_comment` 提交的 `existing_code` 在 diff 里
匹配不上时，把 diff + 评论一起给模型，让它**逐字**指出评论针对的最小连续代码段
（`re_location_task_user.md`：*"Copy the relevant lines VERBATIM from the diff"*，
*"Strip leading diff markers"*，*"Output ONLY a fenced code block"*）。
提示词里还带 `/no_think`（`re_location_task_system.md`）——一个很务实的推理模型适配。

**反思（reflection）= `REVIEW_FILTER_TASK`**：这一篇 `review_filter_task_user.md`（6,054 字节）
是整个仓库里**最值得逐字读**的东西。它的设计核心是**损失不对称**：

> The two mistakes available to you are not equally bad:
> - Keeping an incorrect comment costs a reviewer a few seconds of attention.
> - Removing a correct comment silently destroys a real finding. It never reaches anyone,
>   and nobody learns that it was dropped.
> So when your evidence falls short of proof, approve.

然后只有**两条**可以移除的理由：

* **Ground A** —— 评论说的是它**自己那个文件**的 diff 里根本没有的东西（同组兄弟文件里有不算数）
* **Ground B** —— diff 里有**一行原文**直接反驳了评论的核心主张（必须一眼可见，不能靠推理链）

再加一份 **protected subjects（永不移除）** 清单，而且它们在判对错**之前**就否决：

> **Memory safety** — allocation size, buffer length, index bounds, off-by-one, use-after-free, null dereference
> **Concurrency** — locks and lock modes, atomics, data races …
> **Linkage and declaration consistency** — `static` versus non-`static` …
> **Behavioral or compatibility change** — a message, field, status, or default that the old code produced
> and the new code no longer does …
> **A parameter the function accepts and never uses**
> These are the categories where a wrongly removed comment is most expensive, and where your own
> confidence is least trustworthy — including confidence that the language, compiler, or runtime does
> not behave the way the comment claims. **On a protected subject you do not get to be confident. Approve.**

方法还规定成**有序步骤、先命中先停**（Step 1 保护性否决 → Step 2 价值否决 → Step 3 Ground A →
Step 4 Ground B → Step 5 approve），并明确列出**不算移除理由**的东西（风格/低价值/无法确认/引用行号略错…）。

这一步就是"精度"的来源：不是让模型多报，而是**用一个保守到偏执的过滤器把假阳性摘掉**，
而且这个过滤器的默认答案是"通过"。

### 第 7 步 · 输出与覆盖（`cmd/opencodereview/output.go`）

`jsonOutput`（`output.go:318-337`）给 `comments` / `summary` / `warnings` / `manifest` / `session_id`。
聚合退出码是"**只要有任何一组成功就退 0**"（`pages/src/content/docs/en/faq.md:235-240`），
部分失败只体现在 `warnings` 数组里。

---

## 2. 全部"提示词工程"就是这 6 个文件，16.7 KB

`internal/config/template/prompts/`：

| 任务 | 文件 | 字节 | 何时跑 |
| --- | --- | --- | --- |
| `MAIN_TASK` | `main_task_system.md` + `_user.md` | 2550 + 512 | 每组每轮 |
| `REVIEW_FILTER_TASK` | `review_filter_task_system.md` + `_user.md` | 905 + 6054 | 每组一次 |
| `PLAN_TASK` | `plan_task_system.md` + `_user.md` | 2563 + 387 | 超阈值时，每组一次 |
| `MEMORY_COMPRESSION_TASK` | `memory_compression_task_system.md` + `_user.md` | 1760 + 12 | 上下文超 60%/80% 时 |
| `GROUPING_TASK` | `grouping_task_system.md` + `_user.md` | 905 + 209 | 变化集够大时一次 |
| `RE_LOCATION_TASK` | `re_location_task_system.md` + `_user.md` | 182 + 680 | 每条匹配失败的评论 |
| | **合计** | **16,719** | |

**16.7 KB。这就是全部。** 没有任何隐藏的、编译进二进制之外的提示词。

`main_task_user.md` 的模板变量也说清了主任务到底看到什么：

```
<other_changed_files>  {{change_files}}      ← 本组之外还改了什么（给跨文件判断用）
<review_files>         {{diffs}}             ← 本组文件的 diff（拼成 per-file XML）
### Requirement Background (Optional)  {{requirement_background}}
### Review Checklist                   {{system_rule}}        ← 第 3 步配出来的规则
### Review Plan                        {{plan_guidance}}      ← PLAN 阶段的产物
### Previously Confirmed Findings      {{confirmed_comments}} ← 上一轮已确认的（防重复）
```

`main_task_system.md` 里有一条值得单独抄出来的纪律：

> Before calling `task_done`, confirm you have given every `<file>` in <review_files> its own pass.
> Reviewing an implementation file does not cover its header, interface, or configuration counterpart
> — a file being the smaller or secondary member of the group is not a reason to skip it.

**这是在直接用提示词对抗"模型偷懒只挑大文件看"**——而且它同时由确定性代码兜底（覆盖分母，见第 4 节）。

---

## 3. 所有"调优出来的数"：壁垒在这里，但它公开

`internal/config/template/task_template.json`（1,403 字节）：

```json
"MAX_TOOL_REQUEST_TIMES": 100,
"PLAN_MODE_LINE_THRESHOLD": 50,
"PLAN_MODE_GROUP_LINE_THRESHOLD": 100,
"GROUPING_MIN_FILES": 4,
"GROUPING_BUNDLE_LINE_THRESHOLD": 200,
"MAX_REVIEW_ROUNDS": 2,
"MAX_TOKENS": 200000,
"MAX_COMPLETION_TOKENS": 16384
```

加上散落在代码里的：

| 参数 | 值 | 位置 |
| --- | --- | --- |
| 每组最多文件数 | 10 | `grouping_task_system.md` |
| 压缩软阈值 / 警告阈值 | 60% / 80% of `MAX_TOKENS` | `llmloop/compression.go:20-23` |
| `PromptTokenLimit` | 80% of `MAX_TOKENS` | `compression.go:26-30` |
| `--effort` → 轮数 | low=1 / medium=2 / high=3 | `template/effort.go:38-42` |
| diff 上下文行 | 3 | `diff/git.go:26` |
| 默认并发 | 8 | `agent.go:671-674` |
| 默认超时 | 15 分钟 | `ocr review --help` |
| `--max-tools` 下限 | 50 | `ocr review --help` |
| 支持扩展名 | 115 | `allowlist/supported_file_types.json` |
| 默认排除模式 | 97 | `allowlist/default_exclude_patterns.json` |
| 密钥路径 | 10 + `.env*` 逻辑 | `allowlist/default_secret_patterns.json`、`secret_path.go:63-71` |
| 无条件排除目录 | 12 | `diff/git.go:29-41` |
| 规则文档 | 54 篇 / 247,592 字节 | `config/rules/rule_docs/` |
| 基准 | 50 仓库 / 200 PR / 10 语言 / 1,505 条标注 | README（AACR-Bench，HuggingFace 公开） |

**这些数字就是"两年、数万开发者、数百万缺陷"的沉淀物。** 而它们全在仓库里，Apache-2.0。
复刻时不需要重新摸索它们——**抄就行**。这也是为什么我说这是移植而不是逆向。

---

## 4. 真正保证质量的是确定性工程，不是提示词

把这部分单独拎出来，因为**它最容易被忽略，却是最好复刻的**：

| 机制 | 做了什么 | 位置 |
| --- | --- | --- |
| **覆盖分母先冻结** | 在任何复用/并发分派**之前**把选中集合注册并封口；复用的也算进同一个分母 | `dispatchSubtasks` 一开始，`agent.go:635-647` |
| **预览/执行同源** | 选文件是纯函数，`--preview` 与真实运行消费同一个答案 | `selection.go:38-42` |
| **预算前瞻** | 拿信号量**之前**先估这组要花多少 token，超了就停止调度；已在飞行的组允许跑完，超支上界 = 并发数 | `agent.go:684-717` |
| **预算耗尽 ≠ 运行失败** | 超预算记 `SetPendingFailureCause` 而不是 `SetRunFailure`，终态仍由覆盖率推导 | `agent.go:703-714` |
| **每组隔离** | `recover()` 兜 panic，一个组崩了只算它失败 | `agent.go:737-750` |
| **评论 JSON 修复** | 291 行专门修模型漏转义的 JSON（`"content":` 计数校验、控制字符转义） | `tool/comment_args_repair.go` |
| **三区压缩** | `[冻结] + [摘要] + [活跃区]`，活跃区大小按预算算出来 | `llmloop/compression.go:104-145,220-289` |
| **工具失败连击检测** | 同一工具连续失败就介入 | `llmloop/tool_failure_streak.go` |
| **grace round** | 预算/轮数到了还给它最后一轮提交发现的机会 | `llmloop/loop.go:545-611` |
| **run manifest** | 把输入、规则配置、运行时配置各自哈希进清单（`rule_config_sha256` 等） | `agent.go:949-1113` |

`comment_args_repair.go` 值得单独说：它的存在本身就说明这个项目**在真实模型上跑过很多**。
文件头的注释解释了要修什么——*"a model occasionally serializes it into a string, which then needs one
more level of escaping than the model applied. The level it drops is almost always a double quote inside
prose, so the batch fails to parse and every comment is lost."*
**这种代码你只有在真实流量里踩过才会写。**

---

## 5. 逐块判定：能复刻吗

| 块 | 复刻难度 | 判定与做法 |
| --- | --- | --- |
| 54 篇规则文档 | **零** | 直接拿（Apache-2.0，247 KB）。或继续调 `ocr delegate rule` 拿（能跟随上游更新） |
| 115 扩展名 / 97 排除 / 10 密钥 / 13 目录 | **零** | 直接拿三份 JSON + 一个 `git.go` 里的数组 |
| 6 个提示词 | **零** | 直接拿。注意它们与代码有隐式耦合（模板变量名、工具名），要一起搬 |
| 阈值表 | **零** | 直接拿 `task_template.json` |
| 选文件 7 道闸 | **低** | ~130 行，逐条照抄顺序（顺序本身是设计） |
| 规则分层 + glob 匹配 | **低** | ~200 行；`doublestar` 语义 + 花括号展开 + 顺序敏感 |
| 分组（LLM + 确定性兜底） | **低** | ~390 行，两次阀门要照抄 |
| PLAN / FILTER / RE_LOCATION | **低** | 各是一次 LLM 调用 + 解析，判据在提示词里 |
| 覆盖分母 / manifest / 预算前瞻 | **中** | 机械但琐碎；**这部分是"看起来正常其实漏了"的高发区** |
| agent loop + 工具调用 + 并发 | **中** | **DSH 已有**（子代理 + 工具 + 并发池）→ 映射过去即可，不必重写 |
| diff 解析（hunk/引号路径/CRLF/跨文件迁移） | **中高** | **唯一建议不要复刻的一块**（见下） |

### 唯一不建议自己复刻的：diff 解析

`internal/diff` 1,830 行源码 + 4,003 行测试。它没有任何"聪明"的东西，全是边界条件：
git 的 C 引号路径、CRLF、hunk 行号映射、跨文件重命名、二进制、超大文件。
**自己写一遍只会把已经踩过的坑重新踩一遍**，而且踩的后果是"评审范围少了文件却看起来正常"——
最难发现的一类错误。

对策：要么继续让 `ocr` 出 diff（`ocr delegate preview` + `git diff`，反正 `preview` 已经把 mode/refs/
merge_base 都给你了），要么用 `git diff -U3` 的输出 + 一个**很薄的**解析器，并且把"每个 preview 文件
都取到了非空 diff"做成断言。

---

## 6. 那到底该"复刻"还是"调用"？

这不是二选一，因为 OCR 的能力天然分成两半：

```
┌─ 确定性那半 ─────────────────────────────┐   ┌─ 智能那半 ────────────────────────────┐
│ 选文件 / 排除 / 密钥边界                  │   │ MAIN 循环 + 6 个工具                  │
│ 规则匹配（247 KB，且在演进）              │   │ PLAN / FILTER / RE_LOCATION          │
│ diff 解析（1,830 行，全是坑）             │   │ 多轮 + 压缩 + 重试                    │
│ 覆盖分母 / manifest                       │   │                                       │
└──────────────────────────────────────────┘   └───────────────────────────────────────┘
         ↑ 建议继续调 CLI                              ↑ 建议自己编排（用 DSH 的模型）
```

* **确定性那半继续调 `ocr`**：规则库在演进（54 篇会变多），`diff` 的坑别人已经踩完了，
  而且 `ocr delegate preview` / `rule` **不需要任何 LLM 密钥**。自己 vendor 一份快照的唯一好处是
  离线，代价是永远停在 2026-10-14 的规则版本。
* **智能那半自己编排**：因为要用 DSH 自己的模型与子代理，而 OCR 那半的实现（`internal/llm` 6,237 行）
  是它自己的供应商接入层——**这层对我们毫无价值，直接丢掉**。

这样一来，"复刻"的实际工作量就缩小成：

1. 把 6 个提示词的模板变量接到 DSH 的子代理提示词上（**主要就是把 `main_task_user.md` 的 5 个变量填对**）
2. 把 `MAX_REVIEW_ROUNDS` / `PLAN_MODE_*` 的判据写进编排（几十行）
3. 把 `REVIEW_FILTER_TASK` 的提示词与它的**有序否决步骤**照搬（这是精度来源，不要自己发明）
4. 把覆盖分母、每组隔离、预算前瞻做成工具层的硬校验（pro-tester 的 `tester_finding`/`tester_coverage`
   已经是同一种东西，可以对着抄）

**换句话说：`delegate` 模式 + 自己实现 MAIN/FILTER 编排 = 一个 DSH 原生的 managed 模式。**
而且比接 managed 更好，因为模型是 DSH 的、过程对 DSH 透明、不产生第二份账单。

---

## 7. 诚实清单：复刻不了的

| 项 | 为什么 |
| --- | --- |
| **阈值的"为什么是 50 不是 40"** | 这些数是从生产轨迹里回归出来的。抄到的是**终点**，不是**推导过程**。换一个模型/语言分布，最优值可能不同，而你没有那套轨迹去重新回归。 |
| **模型特定行为** | `comment_args_repair.go` 修的是特定模型的漏转义习惯；`re_location_task_system.md` 里的 `/no_think` 是给推理模型的。换模型后这些适配是否还需要、是否够用，未知。 |
| **位置精度的实际效果** | README 把 position drift 列为通用 agent 的头号毛病，定位模块是它的解法。但"解法到底提升多少"只有跑基准才知道。 |
| **基准分数** | AACR-Bench 公开（50 仓库/200 PR/10 语言/1,505 条标注），所以**可以自己复现对比**——但那是另一件工作。 |
| **规则库的持续演进** | 你复刻的是快照。上游在加语言、修判据。 |

---

## 8. 一句话总结

**它的护城河不是"让模型看 diff"，是一套把"评什么、按什么标准评、什么绝不外传、什么绝不错杀"
写死的确定性工程 + 一份公开的、被生产流量打磨过的判据集。** 前者是可复刻的工程，
后者是可直接抄的数据。**它没有藏东西——`rule_docs/`、`prompts/`、`task_template.json` 全在仓库里，
加起来不到 300 KB。**

所以"能否复刻"的答案是：**能，而且比预想的容易得多；难的不是写代码，是有纪律地照抄判据、
以及忍住不要自己重新发明那些阈值。**

---

## 附：本次剖析跑过的命令

```bash
git clone --depth 1 git@github.com:alibaba/open-code-review.git   # HTTPS 被墙

# 量级
for d in internal/*/ cmd/opencodereview/; do
  find $d -maxdepth 1 -name '*.go' ! -name '*_test.go' -exec cat {} + | wc -l
done

# 提示词（全文通读，共 16.7 KB）
ls -la internal/config/template/prompts/
cat internal/config/template/prompts/*.md
cat internal/config/template/task_template.json

# 规则与白名单
cat internal/config/rules/system_rules.json
cat internal/config/allowlist/{supported_file_types,default_exclude_patterns,default_secret_patterns}.json
node -e "…统计 115 / 97 / 10 / 54 / 247592…"

# 编排
grep -n '^func ' internal/agent/agent.go
sed -n '629,760p'  internal/agent/agent.go   # dispatchSubtasks
sed -n '1379,1495p' internal/agent/agent.go  # executeGroupSubtask
sed -n '70,105p'   internal/agent/selection.go
sed -n '115,165p'  internal/agent/grouping.go
sed -n '826,855p'  internal/llmloop/loop.go
sed -n '1,45p'     internal/tool/comment_args_repair.go
```
