# REVIEW_FILTER 逐字剖析：一个保守到偏执的假阳性过滤器

> 这是 [open-code-review-source-analysis.md](open-code-review-source-analysis.md) 第 1 节第 6 步的展开。
> 对象是 OCR 的"反思"模块（`REVIEW_FILTER_TASK`），以及和它配套的"定位"模块。
> 全部结论带 `文件:行`。所有引用都是原文。

---

## 0. 先把它的位置摆对

很多人以为这是一个"最后统一过滤一遍"的后处理。**不是。** 它是**每组、每轮跑一次**的环节：

```go
// agent.go:1506-1510  —— 在第 N 轮主循环结束之后、算本轮新增发现之前
// Drain async comment workers before computing deltas.
if a.args.CommentWorkerPool != nil {
    a.args.CommentWorkerPool.AwaitKey(groupKey)
}
a.executeGroupReviewFilter(ctx, g, baseline)
```

这条调用位置决定了三件关键的事：

**(1) 一个 2 轮的评审，每组会过滤 2 次。** 不是攒到最后滤一次。

**(2) 它只看得到"本轮新增"的评论。** `baseline` 是每轮的 per-path 评论数快照：

```go
// agent.go:1815-1833
// Collect candidate comments with their true per-path indices.
for _, d := range g.Diffs {
    all := a.args.CommentCollector.CommentsForPath(d.NewPath)
    start := 0
    if from != nil {
        start = from[d.NewPath]      // ← 本轮起点
        ...
    }
    for i := start; i < len(all); i++ {
        candidates = append(candidates, filterCandidate{cm: all[i], pathIdx: i})
    }
}
```

**含义：已经被放行的评论永不复议。** 第 1 轮通过了的，第 2 轮的过滤器看不到它，也就无从"改主意"。
这条很重要——它把过滤器从"一个可以反复摇摆的判官"降级成"一次性的入场闸"，
消除了"同一批评论在不同轮次得到不同结论"的不确定性。

**(3) 每个失败路径都是 fail-open。** 见第 7 节——过滤失败**绝不删评论**。

还有一条容易被忽略的：`--no-filter` 可以整个关掉它（`shared_flags.go:220` → `review_cmd.go:242` →
`agent.go:1809-1813`）。一个精度模块能被一键关掉，说明作者清楚**它是有代价的**（多一次 LLM 调用，
而且是"删东西"的调用，有删错的风险）。

---

## 1. 同一套规则被写了三遍——这是刻意的

这是这个模块最容易被低估的地方。损失不对称、两条移除理由、保护清单，
在**三个不同位置**各写了一遍：

| 位置 | 载体 | 作用 |
| --- | --- | --- |
| ① 系统提示词 | `review_filter_task_system.md`（905 B） | 建立角色与价值取向 |
| ② 用户提示词 | `review_filter_task_user.md`（6,054 B） | 可执行的判据与有序步骤 |
| ③ **工具描述** | `agent.go:1567-1611` | **绕不过去的那一层** |

第 ③ 层是关键。`report_incorrect_comments` 的 description（`agent.go:1568-1571`）原文：

> Report review comments that this diff proves to be factually wrong: either the code they target is
> absent from the diff, or one diff line literally contradicts their central claim. For every id listed
> you must be able to name that line. **Do not use this for comments you merely find unconvincing,
> unverifiable, or low-value, nor for comments about memory safety, concurrency, linkage consistency,
> unused parameters, or behavioral changes.**

而 `approve_all_comments` 的 description（`agent.go:1605-1606`）：

> Keep every review comment. Call this whenever no comment clears the removal bar — including when
> comments look doubtful, cannot be verified from the diff alone, or seem minor.
> **This is the expected outcome for most files.**

**把纪律写进工具的参数与描述里，模型可以不加载 skill，但绕不过工具定义。**
这和 pro-tester 的 `install.ts:4-5` 是同一句话：*"纪律写在 skill 里模型可以不加载；
写进工具的参数与返回值里就绕不过去。"*

---

## 2. 损失不对称：为什么默认答案是"通过"

系统提示词全文只有 905 字节，核心就一段：

> You are a fact-checker for code review comments.
>
> These review comments come from an Agent that could invoke tools to read the full codebase.
> **You can see only the diffs of the files it reviewed together. Anything you cannot see,
> the Agent may well have seen.**
>
> Your task is narrow: **remove only the comments that this diff proves to be factually wrong.**
> You are not judging whether a comment is useful, well-prioritized, or worth a reviewer's time.
>
> The two mistakes available to you are not equally bad:
>
> - Keeping an incorrect comment costs a reviewer a few seconds of attention.
> - Removing a correct comment silently destroys a real finding. It never reaches anyone,
>   and nobody learns that it was dropped.
>
> So when your evidence falls short of proof, approve. "Suspicious", "I cannot verify this",
> "low value", "the flagged code looks fine to me", and "I would not have raised this" all mean approve.

逐句看，每一句都在堵一个具体的失败模式：

| 句子 | 堵住什么 |
| --- | --- |
| *"come from an Agent that could invoke tools to read the full codebase"* | 过滤器**信息更少**。不先声明这点，它会用自己的无知当证据。 |
| *"Anything you cannot see, the Agent may well have seen."* | 直接掐掉"我看不到所以是假的"这条推理。 |
| *"remove only … proves to be factually wrong"* | 门槛是 **prove**，不是"怀疑"。 |
| *"You are not judging whether a comment is useful, well-prioritized, or worth a reviewer's time."* | 把"价值判断"整个划出职权范围——**过滤器的职责是事实核查，不是分诊**。 |
| *"silently destroys"* / *"nobody learns that it was dropped"* | 点明第二种错误**不可观测**：没有反馈闭环，删错了永远不知道。 |
| *"'Suspicious', 'I cannot verify this', 'low value' … all mean approve"* | **预先命名**模型最可能用来搪塞的理由，并逐条判定为"通过"。这比抽象地说"不确定就通过"有效得多。 |

最后那句是整篇的技术核心：**不是告诉模型"要保守"，而是把它即将说出口的四种话提前翻译成"approve"。**

---

## 3. 两条移除理由，边界精确到可证伪

用户提示词把可移除的情况压到**两条**，并对每条给了典型形态和硬边界。

### Ground A — 评论针对的代码不在**它自己那个文件**的 diff 里

> The symbol, statement, or construct the comment describes appears nowhere in the `<file>` whose path
> the comment names. **This ground is judged against that file alone — the same construct appearing
> in a sibling file does not rescue the comment.**

关键限定是"against that file alone"。没有这句，模型会拿同组兄弟文件里的代码来"救"这条评论，
而 Ground A 想抓的恰恰是**评论挂错了文件**。给出的典型形态：

- 它在讨论某个函数体，而那个文件只声明或引用了这个函数 → **声明/实现分离**
- 它在讨论宿主语言逻辑，而那个文件是查询/构建/模板/配置 → **类型错配**
- 它声称某段代码被删了、某个错误被处理了，而该文件 diff 里根本没有这种改动

这三条形态全部来自真实误报的形状。

### Ground B — 有一行 diff **原文**直接反驳了评论的核心主张

> The comment asserts a concrete fact and the diffs show the opposite in plain text. Unlike Ground A,
> the contradicting line may sit in any `<file>` in the group … **The contradiction must be readable
> straight off the diff, not derived through a chain of reasoning.**

注意 Ground B 允许跨文件（一条说"这个标识符没被使用"的评论，只要**任何**文件用了它就是错的），
这是与 Ground A 相反的方向——因为这两条理由的**证据位置本来就不同**：
A 讲的是"评论对象在不在"，B 讲的是"评论主张对不对"。

硬边界是 **"not derived through a chain of reasoning"**。给出的形态：

- 说某标识符未被使用，而 diff 里它在被使用
- 说缺了某个检查/断言/分支，而 diff 里就有
- 说某个值是硬编码的，而 diff 里它是从变量读的
- 说某东西被声明了两次、遮蔽了外层名字，而 diff 里只有**一处**声明
- 陈述了一个 diff 原文自己就否掉的类型/条件关系

用户提示词还在方法部分重复加固了这条边界：

> **Step 5** — approve. **Reaching Step 4 and needing more than a single inferential step to reach
> the contradiction means there is none. Approve.**

> If you cannot point to the specific diff line that establishes Ground A or Ground B, approve the comment.

### 明确不算理由的（这一节和"算理由的"同样重要）

> - The comment is about style, formatting, naming, blank lines, the wording of a code comment, or
>   readability — **provided what it states is true**. Low value is not incorrectness, and filtering
>   by value is not your job.
> - The comment reasons about runtime behavior, business semantics, or code in files you cannot see.
>   The Agent had access you do not.
> - You disagree with its recommendation, or you consider the flagged code acceptable as written.
> - **You cannot confirm it. Unverifiable is not incorrect.**
> - It identifies a real problem but quotes a slightly wrong line or snippet.
>   **Judge the claim, not the citation.**
> - It is imprecise in passing while its central claim holds.

倒数第二条值得单独指出：*"Judge the claim, not the citation."*
它和 Step 4 末尾的加固是一对——

> Before concluding a contradiction in Step 4, search every `<file>` for what the comment describes —
> **not only the snippet it quoted**. A comment that cites the wrong line while describing something
> the diffs do contain is correct, and stays.

**引错行号 ≠ 评论是错的。** 这条特别重要，因为"引用的行对不上"恰恰是过滤模型最容易抓到的表面矛盾，
而它并不是 Ground B 意义上的矛盾。

---

## 4. 保护性否决：一份"你没资格自信"的清单

这是整个设计里最反直觉、也最见功力的一段。五类主题**在判对错之前**就否决：

> These are vetoes, applied before you judge correctness at all. Whatever you conclude about the
> comment, approve it if its subject is:
>
> - **Memory safety** — allocation size, buffer length, index bounds, off-by-one, use-after-free,
>   null dereference
> - **Concurrency** — locks and lock modes, atomics, data races, synchronization arguments that are
>   not honored
> - **Linkage and declaration consistency** — `static` versus non-`static`, a declaration that
>   disagrees with its definition, missing `extern`
> - **Behavioral or compatibility change** — a message, field, status, or default that the old code
>   produced and the new code no longer does; an altered error path; a counter whose update moved to
>   a different point in the lifecycle
> - **A parameter the function accepts and never uses**
>
> These are the categories where a wrongly removed comment is most expensive, and where your own
> confidence is least trustworthy — including confidence that the language, compiler, or runtime does
> not behave the way the comment claims. **On a protected subject you do not get to be confident. Approve.**

三个层次值得拆开：

**(1) 为什么是这五类？** 它们有共同特征：**跨文件、跨编译单元、跨运行时状态**。
前置声明只在一个头文件里、锁的语义要靠对整个调用链的理解、
`static` 的含义取决于别的翻译单元、行为变更要靠新旧对比。
——这些恰好都是**"只看 diff 会得出错误结论"的高发区**。过滤器手上只有本组 diff，天然没资格判。

**(2) "包括对语言/编译器/运行时不会那样表现的自信"** 这句尤其狠。
它堵的是模型的一种典型失败：*"Go 的 map 并发读写其实……"*、*"这个 `static` 在这里无所谓"*。
提示词直接剥夺了这类推理的资格——**不是说你错，是说你没资格在这个环节裁这个判。**

**(3) 否决的优先级高于证据。** 提示词把顺序写死了：

> **Step 1 — protected-subject veto.** … → **approve and stop.** Do not assess whether it is correct.
> **This veto outranks Ground A and Ground B**: a comment on a protected subject stays even when you
> are confident it is wrong.

**明知是错的也要留。** 这是刻意的成本选择：这类主题上，一个被误删的真发现的代价，
远大于留几条假阳性。**而且它把"我确信它错了"这个最危险的自信状态，从判据里直接移除了。**

---

## 5. 有序否决：为什么必须是步骤，不能是一张清单

方法部分（`review_filter_task_user.md`）规定成**五步、先命中先停、不许回头**：

> Run these steps in order for every comment. **Stop at the first step that applies — do not revisit
> a decision a later step would have made differently.**
>
> **Step 1 — protected-subject veto.** … → approve and stop. Do not assess whether it is correct.
> **Step 2 — value veto.** Is the comment about style, formatting, naming, blank lines, the wording of
> a code comment, or readability, and is what it states true of this diff? → approve and stop.
> **Step 3 — Ground A.** … → remove it.
> **Step 4 — Ground B.** … → remove it. Steps 3 and 4 are not optional: once a comment reaches them and
> qualifies, report it.
> **Step 5 —** approve.

设计要求"有序"和"不许回头"，是因为**如果不规定顺序，保护性否决就会被证据推翻**：
模型一旦先看到"这行 diff 明显反驳了评论"，保护清单就形同虚设。

而"不许回头"（do not revisit）防的是另一种抖动：模型先判"该删"，走到后面发现"哎这是并发问题"，
于是改判——但如果它被允许改判，它也会在相反方向改判，**结论就不可预测了**。
固定顺序 + 单调推进 = 结论可复现。

注意 Step 3/4 里那句 **"Steps 3 and 4 are not optional"** ——这是在堵模型"懒惰地一路 approve"：
前面给了太多"approve"的出口，必须补一句"走到这一步就得动手"。

---

## 6. 结构化输出：两个互斥工具，而且字段顺序是承重的

### 6.1 两个工具的设计

`agent.go:1561-1613`。注释第一句就点明：

```go
// filterTools defines the two mutually exclusive tools for the review filter.
// The model MUST call exactly one: either report incorrect comments, or approve all.
```

* `report_incorrect_comments`：**必填两个字段** ——
  `analysis`（数组，每个候选一条）与 `comment_ids`（数组，**"Must not be empty"**）。
* `approve_all_comments`：**无参数**。

为什么是"两个工具"而不是"返回一个 id 数组"？因为**让"全部通过"成为一个需要主动调用的动作**，
而不是"没输出"的默认结果。返回空数组和"忘了输出"在文本协议里无法区分；
两个工具就把它们分开了。

`analysis` 字段的 description 也承担纪律：

> Work through every candidate comment BEFORE deciding. One entry per candidate: its id, whether its
> subject hits the protected-subject veto (Step 1) or the value veto (Step 2), the exact diff line
> that refutes it if any, and your final call. **Only ids you conclude here as removable may appear
> in comment_ids.**

"逐条写、只能写你在这里判过的 id" ——把 Step 1/2 的否决**强制外化成文字**。

### 6.2 字段顺序是承重的 —— 全仓库最有价值的一段注释

`agent.go:1572-1579`：

```go
// Field order matters and is load-bearing. Go serializes these
// properties alphabetically, so "analysis" is emitted before
// "comment_ids" and the model reasons before it commits. With the
// order reversed it picks ids first and cannot retract them: replaying
// recorded sessions showed it writing "this is a protected subject, I
// should not remove it" in the later field while the id stayed in the
// earlier one. Do not rename these fields into a different relative
// order.
```

拆开看这段话有多重：

1. **这是一个被观测到的行为，不是猜测。** 证据来源写明了：*"replaying recorded sessions showed…"*
   ——他们是**回放录下来的会话**发现的。
2. **现象极其具体**：模型在后面的字段里写下 *"this is a protected subject, I should not remove it"*，
   而 id **仍然留在**前面的 `comment_ids` 里。
   ——**它自己得出了正确结论，却没能撤回已经提交的答案。**
3. **根因是 Go 的 map 序列化顺序**：`map[string]any` 按字母序输出，
   `analysis` < `comment_ids` 所以恰好"先想后答"。**这是运气，不是设计**——而他们发现后把它
   变成了**必须维持的约定**（"Do not rename these fields into a different relative order"）。

**对复刻的直接后果**：如果换语言/换实现，字段顺序不再由字母序保证，**必须显式保证
`analysis` 在 `comment_ids` 之前**。用 TS 对象字面量按 `{analysis, comment_ids}` 写就行，
但绝不能用 `JSON.stringify` 前的字典序重排工具，也不能把两个字段合并成一个对象再拆。
**这是个静默失效**：顺序错了不会报错，只会让保护清单开始漏。

### 6.3 过滤器看不到什么 —— 结构性保证

`buildGroupFilterCommentsJSON`（`agent.go:1925-1944`）发给过滤器的字段**只有四个**：

```go
type filterComment struct {
    ID           string `json:"id"`                        // c-0, c-1, ...
    Path         string `json:"path"`
    Content      string `json:"content"`
    ExistingCode string `json:"existing_code,omitempty"`
}
```

**没有 `severity`，没有 `category`，没有 `suggestion_code`，没有 `thinking`。**

这是个比提示词强得多的保证：提示词说"不要按价值过滤"，但模型**手上根本没有严重度字段**。
——**"过滤按价值"这件事在数据层面就不可能发生。**

这条设计可以直接抄：**想让一个环节不越权，最可靠的办法是不给它越权所需的输入。**

---

## 7. 实现层：每一个失败路径都是 fail-open

这是"损失不对称"从提示词落到代码的地方。逐个失败点看（`agent.go:1798-1923`）：

| 失败点 | 代码 | 行为 |
| --- | --- | --- |
| 模板没配 | `:1805-1807` | `return` —— 全部保留 |
| `--no-filter` | `:1809-1813` | `return` —— 全部保留 |
| 本轮没有候选评论 | `:1834-1836` | `return` |
| **LLM 调用失败** | `:1871-1879` | 记 telemetry + 打印 + `return` —— **全部保留** |
| 工具调用解析失败 | `:1961-1964` | `continue`，该次调用跳过 |
| 返回的 id 格式不对 | `:1970` | `Sscanf("c-%d")` 失败 → **忽略该 id** |
| 返回的 id 越界 | `:1970` | `idx >= 0 && idx < total` 失败 → **忽略该 id** |
| 文本兜底也解析不出来 | `:1984-1991` | 返回 `nil` → `len(indices) == 0` → 全部保留 |

**没有一个路径会导致"因为出错所以删掉一些"。** 全部失败都退化成"什么都不删"。

两个细节值得一提：

* **id 越界被忽略而不是报错**：模型编一个 `c-99`（不存在），结果就是那条不存在，不影响其他。
  ——把"模型的胡言乱语"隔离成无操作。
* **文本兜底解析**（`parseFilterResponse`，`:1981-2000`）：先试工具调用，没有工具调用才退回解析
  文本里的 JSON 数组，还要先 `StripMarkdownFences`（模型爱包 ```json```）。
  这是对"不是所有模型都可靠地支持工具调用"的兜底——和 `comment_args_repair.go` 是同一类务实。

---

## 8. 它明确不做什么

把边界列清楚，因为**这些"不做"和"做"一样是设计**：

| 不做 | 依据 |
| --- | --- |
| 不判价值/优先级/是否值得花时间 | 系统提示词："You are not judging whether a comment is useful, well-prioritized…" |
| 不判风格类评论的对错（只要陈述为真） | 不算移除理由第 1 条 |
| 不因为"看不到全貌"而下结论 | 系统提示词明说 Agent 可能看过更多 |
| 不因为"引用行号略错"而删 | "Judge the claim, not the citation." |
| 不复议已放行的评论 | 只看本轮新增（`baseline` 切片） |
| 不在保护性主题上判对错 | Step 1 否决优先于证据 |
| 不在失败时删任何东西 | 第 7 节全部路径 |

---

## 9. 要复刻，哪些必须照抄，哪些可以改

### 必须照抄（改了就会静默变差）

| # | 项 | 为什么不能自己发明 |
| --- | --- | --- |
| 1 | **`analysis` 在 `comment_ids` 之前** | 顺序反了模型会"先提交后反悔"，保护清单开始漏。**静默失效**（`agent.go:1572-1579`） |
| 2 | **保护性否决优先于证据**（Step 1 outranks Ground A/B） | 顺序一换，保护清单就形同虚设 |
| 3 | **五步有序 + 不许回头** | 可复现性来自单调推进 |
| 4 | **默认 approve，且把搪塞话预先翻译成 approve** | 这是整个模块的精度来源；抽象地说"要保守"没用 |
| 5 | **只给 `id`/`path`/`content`/`existing_code`** | 给了 severity 就等于允许按价值过滤 |
| 6 | **全部失败路径 fail-open** | 过滤器的 bug 不该表现为"发现消失" |
| 7 | **两步否决的硬边界**（Ground A 只看本文件 / Ground B 不许推理链） | 边界一松，误删率立刻上升 |

### 可以改（本地化适配）

| 项 | 怎么改 |
| --- | --- |
| 调用时机 | OCR 是"每组每轮"；若你的编排没有多轮，改成"每组一次"即可。**但"只滤新增、已放行不复议"这条要保留。** |
| 粒度 | 按规则组分批滤、或全部评论一次滤，都行；注意 token 预算 |
| `c-N` 的 id 形式 | 随便换，只要**稳定且有范围校验** |
| 保护清单条目 | 可以加（比如你所在领域的"数据一致性"），**但不要减** |
| 兜底解析 | 如果你的宿主模型工具调用很稳（DSH 应该没问题），文本兜底可以省，但**解析失败必须是 fail-open** |

---

## 10. 配套的"定位"模块：三级瀑布，而且第一级不能是 LLM

README 把"定位"和"反思"并列，它们确实是一对——**定位解决"指对了没有"，反思解决"说的是不是真的"**。
定位的实现同样是"确定性优先"，而且这里的教训更狠。

`llmloop/loop.go:708-729`，每条评论的定位是**三级瀑布，从免费到昂贵**：

```
① diff.ResolveComment(cm, d)                     ← 确定性：在评论自己那个文件的 diff 里找
② diff.RelocateAcrossFiles(cm, AllDiffs())       ← 确定性：跨全部变更文件字符串匹配
③ diff.ReLocateComment(...)                      ← 才轮到 LLM
```

第 ② 级的文档注释（`diff/resolver.go:75-91`）解释了这个顺序**为什么必须是这样**：

> The reviewing Agent reads related files through `file_read_diff`, so it can describe code from a file
> other than the one under review and still file the comment against the file under review — typically
> a declaration/implementation split, where the comment lands on the header and its code lives in the
> source file. `ResolveComment` then fails, and **the LLM re-location that follows is given only the
> wrong file's diff and a prompt that demands a code block back, so it answers with whatever token in
> that diff looks closest. That overwrites the one piece of evidence pointing at the real code, and the
> comment ends up looking located while pointing at an unrelated line.**
>
> So this runs first, and without a model: `ExistingCode` is a verbatim excerpt, which makes finding its
> true home **plain string matching** over the diffs that are already in memory. On a unique hit the
> comment is re-filed — **Path, StartLine and EndLine all move together** — and it returns that path.

这段话值得反复读，因为它说的是一个**反直觉的结论**：

> **天真地加一个 LLM 定位步骤，会让结果变差。**

原因有两层：
1. LLM 步骤的输入是**错的文件**的 diff，而提示词又要求它"必须回一个代码块"
   → 它**被迫**从错的 diff 里挑一个最像的，**不会说"这里没有"**。
2. 更糟的是它会**覆盖掉 `ExistingCode`** ——那是**唯一指向真实代码的证据**。
   于是评论变成"看起来定位成功了，实际指着一段无关的行"。

所以正确顺序是：**先用不需要模型的字符串匹配把"挂错文件"的评论改挂回去**
（`ExistingCode` 是逐字摘录，天生适合精确匹配），**再**考虑用 LLM 处理真正找不到的。

顺带两个实现细节：

* 第 ③ 级只在 `d != nil`（该文件在本轮 diff 里）时才跑——因为定位提示词需要 diff，
  没有 diff 就没法做。而第 ② 级**没有这个限制**，`d == nil` 也照跑
  （`loop.go:718-720`：*"it runs even when d is nil, since a comment filed against a path this run
  holds no diff for is exactly the case that search can still place"*）。
* 整个定位级联跑在**异步评论工作池**里（`loop.go:770-789`，`CommentWorkerPool.SubmitFor`），
  不阻塞主 agent 循环；每轮结束前 `AwaitKey` 收敛（`agent.go:1507-1509`）。

---

## 11. 一句话总结

这套过滤器的**精度不来自"让模型更聪明"，而来自一组刻意制造的不对称**：

* 两种错误的代价不对称 → 默认答案是"通过"
* 信息量不对称（过滤器比 Agent 看得少）→ 明说"你看不到不代表没有"
* 否决与证据的优先级不对称 → 保护性主题上，**确信也不能删**
* 字段顺序不对称（先分析后提交）→ 让模型有机会反悔
* 输入不对称（不给 severity）→ 让"按价值过滤"在数据层面不可能
* 失败方向不对称 → 所有出错路径都退化成"不删"

**要复刻它，别改这六条不对称中的任何一条；它们才是这个东西值钱的地方。**
