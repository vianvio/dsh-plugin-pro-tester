/**
 * 两个新方向的事实层：**安全线索**（`safety`）与**对外契约**（`contracts`）。
 *
 * 它们各自对应一次真实盲区：
 *
 * * 安全——9 个方向里从前没有一个在问"会不会被利用/泄密"（`注入`/`越权`/`权限`/`secret` 在方向
 *   正文里出现 0 次）。事实只摆形状，**结论要可控输入**（`exec(` 本身不是漏洞）；
 * * 契约——那次「兼容性」测试里 peer 范围冲突（`cordis 4.0.2` vs `~4.0.4` → ERESOLVE）、被删的
 *   事件、被改的钩子全是各方向顺手碰到的（`兼容`/`peer`/`迁移` 出现 0 次）。事实要把"声明 vs 实装"
 *   对一遍。
 *
 * 夹具同样按"正反面各一条"摆：**读环境变量不算内置密钥**、**argv 数组不算拼命令**——
 * 这两条是这份事实信噪比的关键（噪声一大，探针就不看了）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safetyFacts } from '../src/pro-tester/analysis/facts/safety.js';
import { contractFacts } from '../src/pro-tester/analysis/facts/contracts.js';

function repo(files: Record<string, string>): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'safety-facts-'));
  const paths: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    paths.push(full);
  }
  return { root, files: paths };
}

const outputOf = (facts: { command: string; output: string }[], needle: string): string => facts.find((fact) => fact.command.includes(needle))?.output ?? '';

test('安全事实：危险 API / 拼出来的命令 / 内置密钥 / 危险默认值各点到行，且**不误报正确写法**', async () => {
  const { root, files } = repo({
    'src/danger.ts': "export const run = (code: string) => eval(code);\nexport const build = (name: string) => new Function('return ' + name)();\n",
    // 拼命令（真线索）与 argv 数组（正确写法，不算线索）
    'src/exec.ts': "import { exec, execFile } from 'node:child_process';\nexport const bad = (file: string) => exec(`cat ${file}`);\nexport const good = (file: string) => execFile('cat', [file]);\n",
    // 内置密钥（真线索） vs 读环境变量（正确写法）
    'src/secrets.ts': "export const inline = 'sk-abcdefghijklmnopqrstuvwxyz012345';\nexport const apiKey = 'abcdef0123456789abcd';\nexport const fromEnv = process.env.API_KEY;\n",
    // 危险默认值 + 日志里打敏感值
    'src/server.ts': "import { createServer } from 'node:net';\nexport const listen = () => createServer().listen(8080, '0.0.0.0');\nexport const log = (token: string) => console.log('token', token);\n",
    'src/tls.ts': "export const agent = { rejectUnauthorized: false };\n",
    'src/perms.ts': "import { chmodSync } from 'node:fs';\nexport const open = (path: string) => chmodSync(path, 0o777);\n",
  });

  const facts = await safetyFacts.collect({ root, repoRoot: root, files });
  const counts = facts[0]!.output;
  const dangerous = outputOf(facts, '把数据变成代码');
  const built = outputOf(facts, '拼出来的命令');
  const secrets = outputOf(facts, '像密钥的长字面量');
  const defaults = outputOf(facts, '危险的默认值');

  assert.match(dangerous, /danger\.ts:1: eval\(把数据变成代码/);
  assert.match(dangerous, /danger\.ts:2: new Function\(把数据变成代码/);
  assert.match(built, /exec\.ts:2: exec\( 的参数里有插值/, '模板串拼命令是线索');
  assert.doesNotMatch(built, /exec\.ts:3/, 'execFile + argv 数组是正确写法，不许列进来（信噪比）');
  assert.match(secrets, /secrets\.ts:1: 字面量像密钥（前缀 sk-a…，共 \d+ 位）/, '前缀匹配：只留前 4 位与长度（证据里不抄密钥原文）');
  assert.match(secrets, /secrets\.ts:2: 长字面量赋给/, '名字像密钥的长字面量也要报');
  assert.doesNotMatch(secrets, /secrets\.ts:3/, '读 process.env 不是内置密钥');
  assert.match(secrets, /server\.ts:3: 日志调用里出现敏感标识/);
  assert.doesNotMatch(secrets, /abcdef0123456789abcd/, '事实本身不许把疑似密钥原文抄进证据');
  assert.match(defaults, /server\.ts:2: .*0\.0\.0\.0/);
  assert.match(defaults, /tls\.ts:1: .*rejectUnauthorized/);
  assert.match(defaults, /perms\.ts:2: .*7{3}/);
  assert.match(counts, /把数据变成代码 2 处/, '计数要能被别人复算');
  assert.match(counts, /起进程 2 处（其中参数带插值\/相加 1 处）/);
});

test('契约事实：对外面、版本范围 vs 实装、导出面、弃用与版本副本', async () => {
  const { root, files } = repo({
    'package.json': JSON.stringify(
      {
        name: 'demo',
        version: '1.2.3',
        main: 'lib/index.js',
        files: ['lib', 'README.md'],
        exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' } },
        peerDependencies: { cordis: '~4.0.4' },
        engines: { node: '>=22' },
      },
      null,
      2,
    ),
    'node_modules/cordis/package.json': JSON.stringify({ name: 'cordis', version: '4.0.2' }),
    'src/index.ts': "export const VERSION = '1.2.3';\nexport const run = () => void 0;\n/** @deprecated 用 start() 代替 */\nexport const boot = () => void 0;\n",
    'schema/message.schema.json': JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' }),
  });
  const filesWithManifest = [...files, join(root, 'package.json')];

  const facts = await contractFacts.collect({ root, repoRoot: root, files: filesWithManifest });
  const face = outputOf(facts, '对外面');
  const ranges = outputOf(facts, '版本范围与实装');
  const exports = outputOf(facts, '公开导出面');
  const versioned = outputOf(facts, '弃用标记与版本号副本');

  assert.match(face, /name: demo  version: 1\.2\.3/);
  assert.match(face, /exports：\.\/lib\/index\.d\.ts/);
  assert.match(face, /files 里这些路径在磁盘上不存在\*\*：lib、README\.md/, 'files 指向磁盘上没有的东西要能看出来');
  assert.match(ranges, /cordis: 声明 ~4\.0\.4 \/ 实装 4\.0\.2 → \*\*实装低于下限\*\*/, 'ERESOLVE 那次事故的机械形状');
  assert.match(ranges, /engines: \{"node":">=22"\}/);
  assert.match(exports, /index\.ts:2: export/, '入口文件的导出面要列出来（跨版本 diff 的底稿）');
  assert.match(versioned, /@deprecated/);
  assert.match(versioned, /index\.ts:1: 1\.2\.3/, '版本号在常量里也写了一遍 → 要能对出漂移');
});

test('契约事实：没有 exports 字段时要说清"所有文件都是公开面"（这是最常被漏的破坏性变更来源）', async () => {
  const { root, files } = repo({ 'package.json': JSON.stringify({ name: 'demo', version: '0.0.1', main: 'index.js' }), 'index.js': 'export const a = 1;\n' });
  const facts = await contractFacts.collect({ root, repoRoot: root, files: [join(root, 'package.json'), ...files] });
  const face = outputOf(facts, '对外面');
  assert.match(face, /没有 exports 字段 → 所有文件都是事实上的公开面/);
  assert.match(face, /没有 files 字段 → 默认发布全部/);
});
