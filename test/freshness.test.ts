/**
 * 时效性核对：**每个方向都有这一步**，而且探针拿到的是一条**真能跑的命令**。
 *
 * 为什么值得专门一组测试——这条链路有三个会悄悄断掉的地方：
 *
 * 1. **只挂在 performance 上**：框架最佳实践与底层 API 语义的问题，落在 implementation/architecture/
 *    pattern/logging/test-gap/duplication 上的比落在性能上的多，光有性能方向那一处等于没覆盖；
 * 2. **纪律里写"用 web_search"，而桌面宿主没有这个工具**：探针手里只有 bash，于是每个探针都走了
 *    "没有这类工具就如实写未核对"那个分支——历史 run 的证据里 0 次联网检索，这一步名存实亡；
 * 3. **脚本随插件走，但 `package.json` 的 `files` 没带 `skills/`**：仓库里测试全绿、装到 profile
 *    里就没有脚本（"改好了但面板还是旧行为"的同一类事故，只是换了个环节）。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { webCheckRecipe, type WebScripts } from '../src/pro-tester/method/freshness.js';
import { fileURLToPath } from 'node:url';

import { childPrompt } from '../src/pro-tester/dispatch/prompt.js';
import { contractCheckRecipe } from '../src/pro-tester/method/contract-check.js';
import { resolveWebScripts, WEB_READ_ENV, WEB_SEARCH_ENV } from '../src/pro-tester/analysis/web-scripts.js';
import { EVIDENCE_DISCIPLINE, FRESHNESS_DISCIPLINE, QUESTION_CLASSES, SKILL_BODY } from '../src/pro-tester/method/skill.js';
import { STRATEGY_SKILLS } from '../src/pro-tester/method/strategies.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { stripComments } from '../src/pro-tester/analysis/imports.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const BUNDLED_SEARCH = join(REPO, 'skills/web-info-search/search.sh');
const BUNDLED_READ = join(REPO, 'skills/web-info-search/readpage.sh');

const prompt = (recipe = webCheckRecipe(resolveWebScripts())): string =>
  childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' }, recipe, contractCheckRecipe({ resultPath: '/tmp/draft.json', kind: 'probe' }), '/tmp/draft.json');

test('每个方向的方法论里都有一条时效性核对（不是只挂在性能方向）', () => {
  const entries = Object.entries(STRATEGY_SKILLS);
  assert.equal(entries.length, STRATEGY_IDS.length, '方向清单只有一份：domain/strategy.ts 的 STRATEGY_IDS');
  for (const [id, text] of entries) {
    assert.match(text.skill, /时效性核对/, `方向 ${id} 的方法论里没有时效性核对这一步`);
  }
  // 逐方向说清"该核什么"——只写一句通用的"要联网核对"等于把判断留给了运气。
  assert.match(STRATEGY_SKILLS.behavior.skill, /官方文档/, '行为一致性方向要按官方文档核 API 语义');
  assert.match(STRATEGY_SKILLS['test-gap'].skill, /这一版|当前版本/, '测试缺口方向要核框架当前版本的默认值');
  assert.match(STRATEGY_SKILLS.performance.skill, /时效性核对/, '性能方向指向同一份做法，不另写一套工具说明');
});

test('纪律是"一份源、多个出口"：skill 正文与探针提示词读同一段', () => {
  assert.ok(EVIDENCE_DISCIPLINE.includes(FRESHNESS_DISCIPLINE), '纪律里嵌的是 freshness.ts 的那一段（不是另抄一份）');
  assert.ok(SKILL_BODY.includes(FRESHNESS_DISCIPLINE), 'skill 正文要带上它');
  assert.ok(prompt().includes(FRESHNESS_DISCIPLINE), '探针提示词要带上它（探针是全新会话，不会自己去加载 skill）');
  assert.match(QUESTION_CLASSES, /时效性核对/);

  // 四条底线各拦一类事故，缺一条都会让"核对"变成编证据的入口。
  assert.match(FRESHNESS_DISCIPLINE, /来源/, '要带来源');
  assert.match(FRESHNESS_DISCIPLINE, /版本\/日期|版本或日期/, '来源要带版本/日期（不然拿三年前的结论说今天）');
  assert.match(FRESHNESS_DISCIPLINE, /没检索到/, '检索不到就说检索不到');
  assert.match(FRESHNESS_DISCIPLINE, /不能替代实测/, '检索不替代实测');
  assert.match(FRESHNESS_DISCIPLINE, /敏感/, '不许把仓库的敏感内容当查询词');
});

test('探针拿到的是能跑的命令（绝对路径），不是"用 web_search 试试"', () => {
  const scripts = resolveWebScripts();
  const text = prompt();

  assert.match(text, /## 时效性核对/, '提示词里有这一节');
  assert.ok(text.includes(webCheckRecipe(scripts)), '提示词里的正文与 freshness.ts 渲染的是同一份');
  assert.match(text, /未核对/, '"没工具"的那条路也要写清楚：如实写未核对，别编来源');

  if (scripts.search) {
    assert.ok(scripts.search.path.startsWith('/'), '提示词里给的是绝对路径（探针的工作目录不一定是仓库）');
    assert.ok(text.includes(`bash "${scripts.search.path}"`), '检索命令要能直接复制去跑');
  }
  if (scripts.read) assert.ok(text.includes(`bash "${scripts.read.path}"`));
  assert.equal(scripts.search?.source, 'bundled', '仓库里跑测试时解析到的应当是插件自带的那份');
});

test('脚本路径可以用环境变量覆盖（装在别处、或换内部检索服务）', () => {
  const scripts = resolveWebScripts({
    env: { [WEB_SEARCH_ENV]: '/opt/iqs/search.sh', [WEB_READ_ENV]: '/opt/iqs/read.sh' },
    exists: () => false,
  });
  assert.deepEqual(scripts.search, { path: '/opt/iqs/search.sh', source: 'env' });
  assert.deepEqual(scripts.read, { path: '/opt/iqs/read.sh', source: 'env' });

  // 没有覆盖、自带脚本不在 → 如实留空（调用方渲染"没有可用工具"）。
  const none = resolveWebScripts({ env: {}, exists: () => false });
  assert.equal(none.search, undefined);
  assert.equal(none.read, undefined);
  assert.match(webCheckRecipe(none), /没有可用的联网工具/);
});

test('只有一份检索实现：本机另有一份 pi-skills **也不再兜底**（两份实现=跑的是哪一份说不清）', () => {
  // 真发现：同一件事在两台机器上是两份脚本，探针跑了哪一份取决于磁盘上恰好有什么，而那份旧副本的
  // 字段映射与错误处理都可能是旧的。现在解析器只有两个来源（环境变量 / 插件自带）。
  const scripts = resolveWebScripts({
    env: {},
    // 模拟"本机有 pi-skills、仓库里没有自带脚本"：解析器不认识这个路径。
    exists: (path) => path.startsWith('/home/someone/.local/share/pi-skills/web-info-search'),
  });
  assert.equal(scripts.search, undefined, '本机那份不再参与解析');
  assert.equal(scripts.read, undefined);
  // 代码里（剥掉注释）不该再出现那条路径：注释里提一句历史没关系，能被解析到的只有两个来源。
  const source = stripComments(readFileSync(join(REPO, 'src/pro-tester/analysis/web-scripts.ts'), 'utf8'));
  assert.doesNotMatch(source, /pi-skills|\.local\/share/, '解析器里不该再有第三条来源');
  assert.doesNotMatch(source, /homedir/, '也不该再读 home 目录去找脚本');
});

test('只找到一半检索脚本：缺哪一步就如实说缺哪一步（真发现：这一支零覆盖）', () => {
  // 只找到检索、没有读页：提示词要给出检索命令，同时明说"读页脚本没找到"——探针拿到半套工具
  // 时，不能以为自己什么都有（"检索到了摘要、想读整页"是常见下一步）。
  const onlySearch = webCheckRecipe({ search: { path: '/p/search.sh', source: 'bundled' } });
  assert.match(onlySearch, /\/p\/search\.sh/);
  assert.match(onlySearch, /宿主在这台机器上没有找到：读页脚本/, '缺读页脚本要说出来');
  assert.doesNotMatch(onlySearch, /宿主在这台机器上没有找到：[^）]*检索脚本/, '找到的那个不许也列进缺失');
  // 反向：只有读页、没有检索。
  const onlyRead = webCheckRecipe({ read: { path: '/p/readpage.sh', source: 'env' } });
  assert.match(onlyRead, /\/p\/readpage\.sh/);
  assert.match(onlyRead, /宿主在这台机器上没有找到：检索脚本/, '缺检索脚本要说出来');
  // 两个都没有：整段换成"本机没有可用的联网工具"，而不是画两条跑不了的空命令。
  const none = webCheckRecipe({});
  assert.match(none, /既没找到 web 工具、也没找到检索脚本/);
  assert.doesNotMatch(none, /--count 5/, '没有脚本就不许给一条跑不了的命令');
});

test('自带脚本在包里、语法过、字段映射对着真实响应写', () => {
  for (const file of [BUNDLED_SEARCH, BUNDLED_READ]) {
    assert.ok(existsSync(file), `${file} 要在仓库里`);
    assert.doesNotThrow(() => execFileSync('bash', ['-n', file]), `${file} 语法要能过`);
  }

  const search = readFileSync(BUNDLED_SEARCH, 'utf8');
  // 真实响应里结果数组在**顶层** `pageItems`（早期按 `.data.items` 写，于是每次吐出的都是原始大 JSON，
  // 发现里引不到"哪条结果说了什么"——这就是那次真事故的形状）。
  assert.match(search, /\.pageItems/, '字段映射要按真实响应（顶层 pageItems）');
  assert.match(search, /link/, '链接字段是 link');
  assert.match(search, /max-time/, '检索要自带超时，别把探针挂死');
  assert.match(search, /\$\{ALIYUN_IQS_API_KEY:-\}/, '密钥从环境变量读');
  assert.match(search, /iqs\.key/, '没设环境变量时读插件 home 下的密钥文件（与 persistence/home.ts 同一个约定）');
  assert.doesNotMatch(search, /Bearer [A-Za-z0-9_-]{16,}/, '**不许内置密钥**：内置的那把会随包发给每个人（等于把额度公开）');
  assert.match(search, /errorCode/, '接口报错的字段名要对着真实响应写（errorCode/errorMessage，写 code/message 只会打印两个 null）');
  assert.match(search, /\[0:400\]/, '摘要要截断（单条证据上限 8000 字符）');
  assert.doesNotMatch(search, /head -c "\$COUNT"/, '别按字节切多字节正文');

  const read = readFileSync(BUNDLED_READ, 'utf8');
  assert.match(read, /\.data\.markdown/, '读页优先取 markdown（真实响应在 .data.markdown）');
  assert.match(read, /statusCode/, '源站状态码要照实带出来（错误页不是官方文档）');
  assert.match(read, /\$\{ALIYUN_IQS_API_KEY:-\}/, '密钥从环境变量读');
  assert.doesNotMatch(read, /Bearer [A-Za-z0-9_-]{16,}/, '**不许内置密钥**（与 search.sh 同一条）');
});

test('接口报错要退出非零：`// []` 的兜底让"结果是不是数组"恒真，于是鉴权/配额错误被当成"查不到"', async (t) => {
  const scripts = resolveWebScripts();
  if (!scripts.search) return t.skip('这台机器上没有自带脚本');
  // 拿一个假的密钥去打真接口：接口一定会回 errorCode（鉴权失败）。**要点是脚本必须非零退出**——
  // 从前 `(.data.pageItems // … // []) | type == "array"` 永远成立，这条错会被当成"没有结果"。
  try {
    execFileSync('bash', [scripts.search.path, 'node:test', '--count', '1'], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, ALIYUN_IQS_API_KEY: 'definitely-not-a-valid-key' },
    });
    assert.fail('鉴权失败必须以非零退出码结束（否则探针会把它当成"检索不到"）；这台机器没网时这条会跳过');
  } catch (error) {
    const detail = `${(error as { stdout?: string }).stdout ?? ''}${(error as { stderr?: string }).stderr ?? ''}`;
    if (!/errorCode|InvalidAPIKey|鉴权|Unauthorized|Forbidden/.test(detail)) {
      return t.skip(`这次没连上接口（网络不可用？）：${detail.slice(0, 200)}`);
    }
    assert.match(detail, /没有返回结果数组/, '要如实说"接口没给结果数组"，而不是"查不到"');
    assert.match(detail, /InvalidAPIKey|errorCode/, '带出接口自己的错误码，排查时不用猜');
  }
});

test('package.json 的 files 带上 skills（不然装到 profile 里没有脚本）', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { files?: string[]; dsh?: { permissions?: string } };
  assert.ok(pkg.files?.includes('skills'), 'files 要包含 skills');
  assert.match(pkg.dsh?.permissions ?? '', /联网|网络/, '权限说明要写明探针会发起联网检索');
});

test('自带的检索脚本真能检索（没配密钥/没网就如实跳过，接口报错不算跳过）', async (t) => {
  const scripts: WebScripts = resolveWebScripts();
  if (!scripts.search) return t.skip('这台机器上没有自带脚本');
  // 密钥不再内置，所以"没配密钥"是这台机器的状态，不是脚本坏了——那一条单独跳过并说清楚。
  if (!process.env.ALIYUN_IQS_API_KEY && !existsSync(join(process.env.MESH_PRO_TESTER_HOME || join(process.env.HOME ?? '', '.agent-mesh', 'pro-tester'), 'iqs.key'))) {
    return t.skip('这台机器没配检索密钥（ALIYUN_IQS_API_KEY 或插件 home 下的 iqs.key）');
  }

  let output = '';
  try {
    output = execFileSync('bash', [scripts.search.path, 'node:test runner concurrency default', '--count', '3'], {
      encoding: 'utf8',
      timeout: 45_000,
    });
  } catch (error) {
    const detail = `${(error as { stdout?: string }).stdout ?? ''}${(error as { stderr?: string }).stderr ?? ''}`;
    // 鉴权/配额/参数错误的形状是接口自己的 JSON（`code`/`message`）：那是脚本或凭据坏了，必须失败。
    if (/"code"\s*:/.test(detail) || /Unauthorized|Forbidden|鉴权/.test(detail)) {
      assert.fail(`检索被接口拒绝（脚本或凭据坏了，不是没网）：${detail.slice(0, 400)}`);
    }
    return t.skip(`这次没检索成（网络不可用？）：${detail.slice(0, 200)}`);
  }

  assert.match(output, /https?:\/\//, '检索结果里要有可引用的链接（发现要靠它写来源）');
  assert.ok(output.length <= 8000, `默认条数下输出要留在单条证据上限内（实际 ${output.length} 字符）`);
  t.diagnostic(output.split('\n').slice(0, 4).join('\n'));
});

test('只找到检索脚本 / 只找到读页脚本：提示词要点名缺的那一步', () => {
  const onlySearch = webCheckRecipe({ search: { path: '/opt/iqs/search.sh', source: 'env' } });
  assert.match(onlySearch, /宿主在这台机器上没有找到：读页脚本/, '缺读页脚本要写明');
  assert.match(onlySearch, /bash "\/opt\/iqs\/search.sh"/, '有的那一条照旧给出来');

  const onlyRead = webCheckRecipe({ read: { path: '/opt/iqs/read.sh', source: 'env' } });
  assert.match(onlyRead, /宿主在这台机器上没有找到：检索脚本/, '缺检索脚本要写明');
  assert.match(onlyRead, /bash "\/opt\/iqs\/read.sh"/);
});
