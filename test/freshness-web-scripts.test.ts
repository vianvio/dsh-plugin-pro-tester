/**
 * 自带检索脚本的两条硬承诺（真发现 f_5d0a8135 的收尾）：**每次现算**、**默认条数就是提示词说的那个数**。
 *
 * 为什么单开一组：这两条都拿"进程内改环境变量"和"桩服务"当真，跟 freshness.test.ts 里那些读源码
 * 的静态检查不是一类东西（那边钉"有没有这一步"，这边钉"这一步真跑起来是什么行为"）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveWebScripts, webRecipeNow, WEB_READ_ENV, WEB_SEARCH_ENV } from '../src/pro-tester/analysis/web-scripts.js';
import { stripComments } from '../src/pro-tester/analysis/imports.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('时效性正文**每次派探针现算**：改环境变量立刻生效，不是 import 时冻住的常量', () => {
  // 真发现 f_5d0a8135：`dispatch/prompt.ts` 从前在模块顶层算这段正文（`webCheckRecipe(resolveWebScripts())`），
  // 于是"import 这个模块"就等于"去碰一次文件系统"，而且进程内改了环境变量再也不生效（模块只求值一次）。
  // 现在解析发生在**分派那一刻**：宿主把函数（不是字符串）递下去，`dispatch/pool.ts` 每次派探针现调一次。
  const previous = { search: process.env[WEB_SEARCH_ENV], read: process.env[WEB_READ_ENV] };
  try {
    process.env[WEB_SEARCH_ENV] = '/opt/a/search.sh';
    const first = webRecipeNow();
    process.env[WEB_SEARCH_ENV] = '/opt/b/search.sh';
    const second = webRecipeNow();

    assert.match(first, /\/opt\/a\/search\.sh/, '第一次取的应当是当时环境变量指的那一份');
    assert.match(second, /\/opt\/b\/search\.sh/, '改了环境变量之后必须跟着变（冻住的话这里还是 a）');

    // 派探针那条路读的是**函数**（`DispatchDeps.webRecipe`），不是求过一次的字符串。
    const pool = stripComments(readFileSync(join(REPO, 'src/pro-tester/dispatch/pool.ts'), 'utf8'));
    assert.match(pool, /deps\.webRecipe\(\)/, '分派时现调一次：`webRecipe` 是口子，不是快照');

    // 拼提示词的这一层是**纯函数**：它只收现成的正文，自己不许碰磁盘（碰了就等于又把解析冻在自己身上）。
    const promptSource = stripComments(readFileSync(join(REPO, 'src/pro-tester/dispatch/prompt.ts'), 'utf8'));
    assert.doesNotMatch(promptSource, /resolveWebScripts|existsSync|process\.env/, '提示词层不许在 import 期或拼装期做宿主 IO');
  } finally {
    if (previous.search === undefined) delete process.env[WEB_SEARCH_ENV];
    else process.env[WEB_SEARCH_ENV] = previous.search;
    if (previous.read === undefined) delete process.env[WEB_READ_ENV];
    else process.env[WEB_READ_ENV] = previous.read;
  }
});

test('自带检索脚本的默认条数 = 提示词对探针的承诺（5 条），输出留在单条证据上限内', async () => {
  // 真发现 f_3471611a：从前"这台机器上的检索命令"有两份实现（插件自带 + 本机 pi-skills 兜底），
  // 同一输入下默认条数一个 5 一个 20、输出 444 vs 21047 字符——提示词说"--count 默认 5"，
  // 探针却可能跑到另一份。兜底那份已经删掉（见上面那条测试），这条把**剩下的那份**钉在承诺上：
  // 用桩服务固定响应，不依赖网络与配额。
  const scripts = resolveWebScripts();
  if (!scripts.search) return;
  const items = Array.from({ length: 5 }, (_, index) => ({
    title: `结果 ${index + 1}`,
    link: `https://example.com/${index + 1}`,
    snippet: `摘要 ${index + 1}`,
    publishedTime: `2026-01-0${index + 1}T00:00:00+08:00`,
    rerankScore: 1 - index / 10,
    mainText: '正文'.repeat(2000),
  }));
  const bodies: string[] = [];
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { MAX_OUTPUT_CHARS } = await import('../src/pro-tester/domain/types.js');
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => {
      raw += chunk;
    });
    request.on('end', () => {
      bodies.push(raw);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ requestId: 'req-stub', pageItems: items }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/search/unified`;
  try {
    // 同步的 execFileSync 会占住事件循环，桩服务的响应永远发不出去——必须异步。
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile('bash', [scripts.search!.path, 'node:test'], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ALIYUN_IQS_API_KEY: 'stub-key', ALIYUN_IQS_SEARCH_URL: url } }, (error, out, err) => (error ? reject(new Error(`${out}${err}`)) : resolve(out)));
    });
    assert.equal(bodies.length, 1, '默认就该打一次检索接口');
    const sent = JSON.parse(bodies[0]!) as { advancedParams?: { numResults?: number } };
    assert.equal(sent.advancedParams?.numResults, 5, '提示词说"`--count` 默认 5"：脚本的默认值必须就是它');
    assert.ok(stdout.length <= MAX_OUTPUT_CHARS, `输出要在单条证据上限内（实际 ${stdout.length}，超了会被截断，后面的条目就看不见了）`);
    assert.match(stdout, /结果 1/, '字段映射要按真实响应（标题取 title）');
    assert.match(stdout, /https:\/\/example\.com\/1/, '链接取 link');
  } finally {
    server.close();
  }
});
