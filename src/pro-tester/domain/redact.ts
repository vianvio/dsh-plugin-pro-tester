/**
 * 抹掉**会落到交付物里的密钥**。
 *
 * 为什么要有第二份（第一份在 vendored 的 `src/utils/diag.ts`）：诊断报告那一路早就抹了，但
 * **证据归档与报告渲染那两路漏着**（真发现）——`curl -H "Authorization: Bearer sk-…"` 的输出
 * 原样进了 `run.evidence`、又原样进了导出的 Markdown。一条命令的输出里带 token 太常见了
 * （鉴权排查、配额排查、`env` 打屏），而报告是会被复制转发的。
 *
 * 为什么不能直接 import vendored 那份：`src/utils/` 是上游同步过来的共享代码（见 VENDOR.json），
 * 它不能反过来依赖这个插件；而 `persistence` / `reporting` 这两层按架构守卫拿不到 `utils`。
 * `domain` 是大家都能依赖的最底层，且这里是纯文本规则（无 IO），正好住这里。
 *
 * **两份必须同行为**：规则一模一样，`test/redaction.test.ts` 拿同一批样本逐字对比两份的输出，
 * 漂了就红。改这里记得看一眼那边（反之亦然）。
 */

/** 报告里必须抹掉的东西。规则与 `src/utils/diag.ts` 的 `redactSecrets` 保持一致。 */
export function redactSecrets(text: string): string {
  return (
    text
      // **先处理 Bearer**：`authorization: Bearer <token>` 里如果先跑 key 规则，`Bearer` 这个词会被
      // 当成"值"吃掉，后面那句 Bearer 规则就再也匹配不到，**令牌反而原样留下**。
      .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer <redacted>')
      // key 名要连变形一起认：`x-api-key`、`api_key`、`apikey`、`access_token`、`authorization`
      // 都是同一种东西的不同拼法。判据不写在调用点，只在这里——它是**兜底**，而兜底漏一种写法
      // 就等于没兜（真发现：`curl -H "x-api-key: …"` 原样进了报告）。
      .replace(/([\w-]*(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]*"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, '$1<redacted>')
      .replace(/\bendpoint_[A-Za-z0-9._-]{8,}\b/g, 'endpoint_<redacted>')
      .replace(/(sup_[a-z0-9]{6,32})/g, (match) => match) // 供给 id 是公开标识，留着好对账
      .replace(/(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, 'dsh-auth-<redacted>')
  );
}
