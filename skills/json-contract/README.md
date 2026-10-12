# json-contract：把「结构化结果」变成可自检的东西

这个目录是跟着插件一起发布的**契约资产**：两份 draft-07 的 schema + 一支零依赖的校验器。
探针（方向分析）与复核子代理在**交回结果之前**自己跑一遍校准，改到过为止——不必等宿主在事后发现
"这段 JSON 根本没法用"。

## 为什么要有它

结构化结果是靠一次工具调用（`structured_output`）交回的：整份 JSON 要作为一个 `arguments` 字符串
交回来。这条路会以两种方式坏掉，而两种都很贵：

1. **JSON 不合法**——一个没转义的 ASCII 双引号就够了。provider 侧 `JSON.parse(arguments)` 失败，
   整条流以 `MALFORMED_RESPONSE` 结束：工具调用**根本没成立**，宿主既拿不到结果也拿不到文本。
   真事故：一个探针跑了 80 步 / 100 条命令、6 分钟，最后 23 KB 的 JSON 里 `"没改就不写"的短路`
   这一处引号没转义，整轮白跑。
2. **形状不合契约**——少必填、类型不对、多写字段。宿主会拒收或降级，而模型往往不知道自己错在哪。

有了这份资产，子代理可以在**自己的会话里**（上下文还在、工具还在）把结果写成文件、校一遍、看违规、
改、再校——这是"重新打字"，不是"重新干活"。

## 目录里有什么

| 文件 | 作用 |
| --- | --- |
| `probe.result.schema.json` | 探针（方向分析）结果的契约：`summary` / `commandsRun` / `findings[]`（含 `case`） |
| `check.result.schema.json` | 复核结果的契约（**封闭**：没有 `findings`，只能回答一条待检查项还在不在） |
| `validate.mjs` | 校验器：`node validate.mjs <结果文件> --kind probe\|check` |

## 怎么用

```sh
node <插件目录>/skills/json-contract/validate.mjs <你写的那个结果文件> --kind probe
```

- 退出码 **0**：通过（打印 `OK …`）。
- 退出码 **1**：**结果**有问题——不是合法 JSON（会指出位置，并提示"多半是双引号没转义"），
  或不合契约（逐条列出 JSON 路径，例如 `result.findings[0].cause 是必填的（没有这一项）`）。
- 退出码 **2**：**用法或 schema** 有问题（少了 `--kind`、文件路径写错、schema 用了子集之外的关键字）。
  这一档不是"你的结果错了"。

**通过之前不要交回。** 交回那一步只做一次；宿主还会用同一份 schema 再校一遍（两道保险）。

## 支持的写法（与宿主逐字相同的一个子集）

约束关键字只有：`type` / `oneOf` / `properties` / `required` / `additionalProperties` / `items` /
`enum` / `const`；注解有：`$schema` / `$id` / `title` / `description` / `default` / `examples`。

出现子集之外的关键字（`maxLength`、`pattern`、`format`…）时校验器报 **2** 并点名那个关键字：
宁可说清"这份 schema 我用不了"，也不要静默放过——那会让"校过了"变成一句空话。

## 写结果时的几条纪律（正文也写在提示词里）

- 字符串里不要出现没转义的 ASCII 双引号：中文引号用 「」，需要强调用 **。
- 代码/命令里的换行写成 `\n`，反斜杠写成 `\\`。
- 字段写短：`cause` / `fix` / `test` / `observed` 各 ≤ 300 字，`case.code` ≤ 30 行。
- 长度没有用 schema 表达（宿主支持的子集里没有 `maxLength`），所以它是纪律，不是校验项。
