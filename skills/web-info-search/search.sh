#!/usr/bin/env bash
# pro-tester 自带的联网检索（阿里云 IQS 统一搜索）。探针用它核对"现在官方/业界怎么说"。
#
# 用法：
#   search.sh "查询词" [--count 5] [--engine Generic|LiteAdvanced|GenericAdvanced|Deep] [--timeRange OneDay|OneWeek|OneMonth|OneYear]
#
# 密钥：**不内置**——内置的那把会随包发到每个人手上，等于把额度公开（真发现）。
#       按顺序取：① 环境变量 ALIYUN_IQS_API_KEY；② 密钥文件 <MESH_PRO_TESTER_HOME 或
#       ~/.agent-mesh/pro-tester>/iqs.key 的第一行（建议 chmod 600）。
#       两个都没有就**如实报"没配密钥"**并退出 127（= 没跑起来），不假装"查不到"。
# 换检索服务时覆盖 ALIYUN_IQS_SEARCH_URL（要同样的请求/响应形状：`data.pageItems[]`）。
#
# 输出刻意压住：默认 5 条、每条摘要 400 字符。宿主单条证据的上限是 8000 字符
# （`domain/types.ts` 的 MAX_OUTPUT_CHARS），超了会被截断——被截断的证据比"看不全的结论"诚实，
# 但没必要主动撞上限。要更多就 --count（上限 20）。
#
# 为什么不直接让探针调 API：探针是全新会话，只该看到"一条能跑的命令 + 它真实吐出来的输出"，
# 拼 JSON、带 Authorization 头这些事每次都可能拼错，而拼错会被记成"检索没结果"。
set -euo pipefail

API_URL="${ALIYUN_IQS_SEARCH_URL:-https://cloud-iqs.aliyuncs.com/search/unified}"
KEY_FILE="${MESH_PRO_TESTER_HOME:-$HOME/.agent-mesh/pro-tester}/iqs.key"
API_KEY="${ALIYUN_IQS_API_KEY:-}"
if [ -z "${API_KEY}" ] && [ -f "${KEY_FILE}" ]; then
  API_KEY="$(head -n 1 "${KEY_FILE}" | tr -d '[:space:]')"
fi
if [ -z "${API_KEY}" ]; then
  echo "search.sh：没有检索密钥——设环境变量 ALIYUN_IQS_API_KEY，或把密钥写成一行存进 ${KEY_FILE}（chmod 600）。**如实写'未核对'，别编来源。**" >&2
  exit 127
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "search.sh：这台机器上没有 curl，联网检索做不了（如实写'未核对'）。" >&2
  exit 127
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "search.sh：这台机器上没有 jq，检索结果取不出来（如实写'未核对'）。" >&2
  exit 127
fi

QUERY="${1:-}"
if [ -z "$QUERY" ]; then
  echo '用法：search.sh "查询词" [--count 5] [--engine LiteAdvanced] [--timeRange OneWeek]' >&2
  exit 1
fi
shift

ENGINE="LiteAdvanced"
COUNT=5
TIME_RANGE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --engine)
      ENGINE="${2:-}"
      [ -n "$ENGINE" ] || { echo "--engine 后面要跟引擎名" >&2; exit 1; }
      shift 2
      ;;
    --count)
      COUNT="${2:-}"
      [ -n "$COUNT" ] || { echo "--count 后面要跟条数" >&2; exit 1; }
      shift 2
      ;;
    --timeRange)
      TIME_RANGE="${2:-}"
      [ -n "$TIME_RANGE" ] || { echo "--timeRange 后面要跟时间范围" >&2; exit 1; }
      shift 2
      ;;
    *) shift ;;
  esac
done

# 上限 20：再多会把一条证据撑过 8000 字符，截断后反而看不到后面的条目。
if [ "$COUNT" -gt 20 ] 2>/dev/null; then
  COUNT=20
fi

ADVANCED="\"numResults\": $COUNT"
if [ -n "$TIME_RANGE" ]; then
  ADVANCED="$ADVANCED, \"timeRange\": \"$TIME_RANGE\""
fi

BODY=$(jq -nc --arg query "$QUERY" --arg engine "$ENGINE" --argjson advanced "{$ADVANCED}" \
  '{query: $query, engineType: $engine, contents: {mainText: true, markdownText: false, summary: false, rerankScore: true}, advancedParams: $advanced}')

if ! RESPONSE=$(curl -sS --max-time 25 -X POST "$API_URL" \
  --header "Authorization: Bearer $API_KEY" \
  --header "Content-Type: application/json" \
  --data "$BODY"); then
  echo "search.sh：检索请求失败（网络不通或超时）——如实写'检索没成功'，别把它当成'查不到'。" >&2
  exit 1
fi

if ! printf '%s' "$RESPONSE" | jq -e . >/dev/null 2>&1; then
  echo "search.sh：检索返回的不是 JSON（下面原样带出，便于判断是网关还是配额）：" >&2
  printf '%s' "$RESPONSE" | head -c 500 >&2
  echo >&2
  exit 1
fi

# 接口报错要**如实抛出去**：把它当成"没有结果"会让探针写出"检索不到权威说法"，那是编证据的反面。
# 结果数组的位置按**真实响应**取：顶层 `pageItems`（`{"requestId":…,"pageItems":[…]}`）；
# `.data.*` 那几个分支留给形状不同的部署（第一版按 `.data.items` 写，于是每次都在这里报错）。
if ! printf '%s' "$RESPONSE" | jq -e '(.data.pageItems // .pageItems // .data.items // .items // null) | type == "array"' >/dev/null 2>&1; then
  echo "search.sh：检索接口没有返回结果数组（配额/鉴权/参数问题，不是'查不到'）：" >&2
  # 字段名按**真实响应**取：鉴权/配额错误是 `errorCode` / `errorMessage`（2026-10 实测：
  # `{"errorMessage":"Incorrect APIKey provided…","errorCode":"Retrieval.InvalidAPIKey"}`），
  # 早期只取 code/message，于是这条提示永远打印两个 null——等于没说清为什么失败。
  printf '%s' "$RESPONSE" | jq -c '{requestId: (.requestId // null), code: (.errorCode // .code // .Code // null), message: (.errorMessage // .message // .Message // null)}' >&2 2>/dev/null || printf '%s' "$RESPONSE" | head -c 300 >&2
  echo >&2
  exit 1
fi

# 变量一律写成 `${NAME}`：macOS 自带的 bash 3.2 会把紧跟其后的多字节字符开头那个字节
# 当成变量名的一部分（实测报 `QUERY?: unbound variable`），中文标点后面直接接 `$NAME` 就会中招。
echo "检索「${QUERY}」（引擎 ${ENGINE}，最多 ${COUNT} 条${TIME_RANGE:+，时间范围 ${TIME_RANGE}}）："

# 字段映射对着真实响应写：结果在 `pageItems[]`，字段是 link / snippet / rerankScore / publishedTime。
# 早期版本按 `.data.items[].url` 写，于是每次吐出的都是原始大 JSON——发现里引不到"哪条结果说了什么"。
printf '%s' "$RESPONSE" | jq -r '
  (.data.pageItems // .pageItems // .data.items // .items // []) as $items
  | if ($items | length) == 0 then
      "（没有结果：换个说法再搜一次，或用 --engine Deep / --timeRange OneYear 放宽。）"
    else
      ($items
        | to_entries
        | map(
            "\(.key + 1). \(.value.title // "（无标题）")\n"
            + "   \(.value.link // .value.url // "（无链接）")\n"
            + "   \(.value.publishedTime // "无日期")  相关度 \(.value.rerankScore // 0)\n"
            + "   \(((.value.snippet // .value.mainText // "") | gsub("\\s+"; " ") | .[0:400]))"
          )
        | join("\n\n"))
    end
'
