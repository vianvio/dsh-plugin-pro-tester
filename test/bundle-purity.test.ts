/**
 * 产物分层：**浏览器里跑的那份不许带探针的提示词正文与检索脚本**。
 *
 * 真发现：面板 import `method/` 的那几条边，把探针提示词正文整体拖进了 `lib/client.js`
 * （当时它 27.1% 是那段文本，本次改动让它从 154,884 涨到 172,711 字节）。这不是"大一点"的问题：
 * 客户端半每次 HMR 都要重新解析它，而且提示词正文是宿主半的职责，漂出去没人会注意到。
 * 现在元数据下沉到 `domain/`，"怎么派探针"的正文只留在宿主半——这条守卫拿**真产物**核对。
 *
 * 产物不在就跳过：单测不该依赖"先构建过"，构建那份由 `npm run build` / `pretest` 负责。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string): string | undefined => {
  try {
    return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  } catch {
    return undefined;
  }
};

test('真产物：探针提示词与检索脚本只在宿主半，客户端半一个字节都不带', (t) => {
  const client = read('../lib/client.js');
  const host = read('../lib/index.js');
  if (!client || !host) {
    t.skip('还没构建（lib/ 不在）：先 npm run build');
    return;
  }
  // 两个标记各代表一条边：`现象被抓住` 来自提示词/方法论正文，`web-info-search` 来自检索脚本路径。
  assert.match(host, /现象被抓住/, '宿主半必须带着探针提示词正文（它是派探针的那一半）');
  assert.match(host, /web-info-search/, '宿主半要能找到检索脚本');
  assert.doesNotMatch(client, /现象被抓住/, '客户端半不许带提示词正文：面板只读 run，不派探针');
  assert.doesNotMatch(client, /web-info-search/, '客户端半不许带检索脚本的路径');
  assert.doesNotMatch(client, /iqs\.key/, '客户端半不许知道检索凭据文件');
  assert.ok(statSync(fileURLToPath(new URL('../lib/client.js', import.meta.url))).size < statSync(fileURLToPath(new URL('../lib/index.js', import.meta.url))).size, '客户端半应当明显小于宿主半（反了就是把宿主的东西拖过去了）');
});
