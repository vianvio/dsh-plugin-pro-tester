#!/usr/bin/env bash
# pro-tester 自带的读整页（阿里云 IQS readpage）。检索结果只有摘要、而结论要靠正文时用它。
#
# 用法：
#   readpage.sh "<url>" [--max-chars 6000]
#
# 密钥：**不内置**——内置的那把会随包发到每个人手上，等于把额度公开（真发现）。
#       按顺序取：① 环境变量 ALIYUN_IQS_API_KEY；② 密钥文件 <MESH_PRO_TESTER_HOME 或
#       ~/.agent-mesh/pro-tester>/iqs.key 的第一行（建议 chmod 600）。
#       两个都没有就**如实报"没配密钥"**并退出 127（= 没跑起来），不假装"查不到"。
# 换服务时覆盖 ALIYUN_IQS_READ_URL。
#
# 输出默认截到 6000 字符（宿主单条证据上限 8000）：整页正文动辄几万字，原样带出去
# 只会把上下文和证据一起冲掉——**截断并说明截了多少**比"看不全还在猜"诚实。
set -euo pipefail

API_URL="${ALIYUN_IQS_READ_URL:-https://cloud-iqs.aliyuncs.com/readpage/basic}"
KEY_FILE="${MESH_PRO_TESTER_HOME:-$HOME/.agent-mesh/pro-tester}/iqs.key"
API_KEY="${ALIYUN_IQS_API_KEY:-}"
if [ -z "${API_KEY}" ] && [ -f "${KEY_FILE}" ]; then
  API_KEY="$(head -n 1 "${KEY_FILE}" | tr -d '[:space:]')"
fi
if [ -z "${API_KEY}" ]; then
  echo "readpage.sh：没有检索密钥——设环境变量 ALIYUN_IQS_API_KEY，或把密钥写成一行存进 ${KEY_FILE}（chmod 600）。**如实写'未核对'，别编来源。**" >&2
  exit 127
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "readpage.sh：这台机器上没有 curl，读页做不了（如实写'未核对'）。" >&2
  exit 127
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "readpage.sh：这台机器上没有 jq，正文取不出来（如实写'未核对'）。" >&2
  exit 127
fi

URL="${1:-}"
if [ -z "$URL" ]; then
  echo '用法：readpage.sh "<url>" [--max-chars 6000]' >&2
  exit 1
fi
shift

MAX_CHARS=6000
while [ $# -gt 0 ]; do
  case "$1" in
    --max-chars)
      MAX_CHARS="${2:-}"
      [ -n "$MAX_CHARS" ] || { echo "--max-chars 后面要跟字符数" >&2; exit 1; }
      shift 2
      ;;
    *) shift ;;
  esac
done

BODY=$(jq -nc --arg url "$URL" '{url: $url, maxAge: 0}')

if ! RESPONSE=$(curl -sS --max-time 30 --location "$API_URL" \
  --header "Authorization: Bearer $API_KEY" \
  --header "Content-Type: application/json" \
  --data "$BODY"); then
  echo "readpage.sh：读取请求失败（网络不通或超时）——如实写'这一页没读到'。" >&2
  exit 1
fi

if ! printf '%s' "$RESPONSE" | jq -e . >/dev/null 2>&1; then
  echo "readpage.sh：返回的不是 JSON（原样带出，便于判断是网关还是配额）：" >&2
  printf '%s' "$RESPONSE" | head -c 500 >&2
  echo >&2
  exit 1
fi

# 截断交给 jq 做（**按字符**，不是 `head -c` 的按字节）：中文正文被按字节切断会留下半个字，
# 粘进报告里就是乱码。真实响应里正文在 `.data.markdown` / `.data.text`（2026-10 实测）。
CONTENT=$(printf '%s' "$RESPONSE" | jq -r --argjson max "$MAX_CHARS" '
  ((.data.content // .data.markdown // .data.text // .data.mainText
    // .content // .markdown // .text // "") | tostring) as $text
  | if ($text | length) > $max
      then $text[0:$max] + "\n\n…（正文共 \($text | length) 字符，这里截到 \($max)；要更多用 --max-chars 调大，但单条证据上限是 8000。）\n"
      else $text
    end
' 2>/dev/null || true)

# 源站状态码照实带出来：404/403 的页面也可能有正文（错误页），把错误页当成"官方文档这么说"
# 与编一条来源是同一类事故。真实响应里状态码在 `.data.statusCode`（2026-10 实测）。
STATUS=$(printf '%s' "$RESPONSE" | jq -r '.data.statusCode // .statusCode // empty' 2>/dev/null || true)
if [ -n "${STATUS}" ] && [ "${STATUS}" != "200" ]; then
  echo "readpage.sh：注意——源站返回 HTTP ${STATUS}，下面可能是错误页而不是正文。" >&2
fi

if [ -z "${CONTENT//[[:space:]]/}" ]; then
  echo "readpage.sh：没能取出正文（接口报错、页面类型不支持、或要登录）：" >&2
  # 与 search.sh 同一套字段名（鉴权/配额错误在 errorCode / errorMessage 上，见那边的注释）。
  printf '%s' "$RESPONSE" | jq -c '{requestId: (.requestId // null), code: (.errorCode // .code // .Code // null), message: (.errorMessage // .message // .Message // null)}' >&2 2>/dev/null || printf '%s' "$RESPONSE" | head -c 400 >&2
  echo >&2
  exit 1
fi

printf '%s\n' "$CONTENT"
