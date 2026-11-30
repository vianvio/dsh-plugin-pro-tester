/**
 * 守卫：**磁盘与文档/装配纪律一致**。
 *
 * 三件事各自的错法都很安静：文档列了不存在的页签（读文档的人会去找它）、装配层里偷偷起了子进程
 * （分层纪律被绕过，而 `import` 看起来完全正常）、模块地图漏登记一个文件（新文件没人知道它属于哪层）。
 * 从 `architecture-duplication.test.ts` 拆出来：那边管"同一份东西写了两遍"，这里管"文档与磁盘对不对得上"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { TOOL_NAMES } from '../src/pro-tester/tools/index.js';
import { SRC, sourceFiles, stripComments } from './helpers/source-scan.js';

test('文档与注释不许和磁盘打架：tabs 清单、工具张数', () => {
  // 这两条都被真发现点过：架构文档列了不存在的 `tabs/checks.tsx`、`tabs/report.tsx`；
  // 注释里写"九个工具"而 `TOOL_NAMES` 是 8 个。手写清单没有守卫就会烂，所以钉成机制。
  const doc = readFileSync(resolve(SRC, '..', 'docs', 'architecture.md'), 'utf8');
  const listed = [...new Set([...doc.matchAll(/tabs\/([a-z-]+)\.tsx/g)].map((match) => match[1]!))].sort();
  const actual = readdirSync(join(SRC, 'pro-tester', 'panel', 'tabs'))
    .filter((file) => file.endsWith('.tsx'))
    .map((file) => file.replace('.tsx', ''))
    .sort();
  assert.deepEqual(listed, actual, '架构文档列出的页签文件必须与磁盘一致（列了不存在的文件，读文档的人会去找）');

  const CJK: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const expected = TOOL_NAMES.length;
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        const match = /([一二三四五六七八九十]|\d+)\s*个工具/.exec(line);
        if (!match) return;
        const raw = match[1]!;
        const count = /^\d+$/.test(raw) ? Number(raw) : CJK[raw];
        if (count !== expected) offenders.push(`${relative(SRC, file)}:${index + 1} 「${match[0]}」≠ ${expected}`);
      });
  }
  assert.deepEqual(offenders, [], `工具张数变了，注释跟着改（或干脆别写张数）：\n${offenders.join('\n')}`);
});


test('host/ 是装配层：直接起子进程/落盘只许在边缘适配器（case-io / report-io / temp-clean）里', () => {
  // 真发现 f_29ae1256：host 从前对"塞什么都不会红"——跑用例（落盘 → spawn bash → 归档证据）
  // 整个用例就长在 host/run-plan.ts 里。现在用例搬到 dispatch/run-case.ts，IO 原语集中在 case-io.ts 注入；
  // 这条守卫把"装配层不该出现的形状"钉住：别的 host 文件里再长出执行/落盘就是用例逻辑回流。
  //
  // 边缘适配器是**一份名单**（不是某一个文件）：跑用例的 IO（case-io）、报告落盘的 IO（report-io）、
  // 收尾清理的 IO（temp-clean）、**读交付文件的 IO**（result-file，真事故 2026-10-14 之后加的那条路）。
  // 名单挂在下面那句"host/ 的文件清单是固定的"上——多一个都要先登记。
  const patterns: [RegExp, string][] = [
    [/\b(?:spawn|execFile|execFileSync|execSync|fork)\s*\(/, '直接起子进程'],
    [/\b(?:writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|mkdtempSync)\s*\(/, '直接落盘'],
  ];
  const hostDir = `${join('pro-tester', 'host')}/`;
  const edges = [`${hostDir}case-io.ts`, `${hostDir}report-io.ts`, `${hostDir}temp-clean.ts`, `${hostDir}result-file.ts`];
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if ((!rel.startsWith(hostDir) && rel !== 'index.ts') || edges.includes(rel)) continue;
    stripComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        for (const [pattern, what] of patterns) {
          if (pattern.test(line)) offenders.push(`${rel}:${index + 1} ${what}：${line.trim().slice(0, 80)}`);
        }
      });
  }
  assert.deepEqual(offenders, [], `用例/落盘的逻辑住在 dispatch/ 或 reporting/；host/ 只做装配与注入（IO 边缘适配器：${edges.map((edge) => edge.split('/').pop()).join(' / ')}）：\n${offenders.join('\n')}`);

  // 只查"直接执行/落盘"还不够：把移走的用例本体（io 注入式编排：默认命令、超时语义、证据归档）
  // 整份放回 host/run-plan.ts，形状守卫是绿的（复核实测）。所以再钉两条**结构**规则：
  //   · host/ 的文件清单是固定的——多一个文件就是多一份逻辑，必须先登记并说清它不是用例；
  //   · 单个装配文件有行数上限——把用例塞进已有文件会顶破它。
  const HOST_MAX_LINES = 140;
  const hostAbs = join(SRC, 'pro-tester', 'host');
  // report-io.ts 与 case-io.ts 同类：都是"要碰磁盘的边缘适配器"，所以登记进来（路径判据在 domain/report-file.ts）。
  // model-selection.ts 是 DSH 模型选择投影的边缘适配器，不属于用例编排。
  const allowed = ['agents.ts', 'case-io.ts', 'diagnostics.ts', 'install.ts', 'notify.ts', 'report-io.ts', 'result-file.ts', 'services.ts', 'agent-run.ts', 'fix-loop.ts', 'panel-wiring.ts', 'resident.ts', 'reuse.ts', 'run-control.ts', 'temp-clean.ts', 'model-selection.ts', 'main-session.ts'];
  const present = readdirSync(hostAbs)
    .filter((file) => /\.tsx?$/.test(file))
    .sort();
  assert.deepEqual(present, [...allowed].sort(), 'host/ 是装配：新增文件要走"先登记"这一步（把用例放 dispatch/，别放这里）');
  for (const file of present) {
    const lines = readFileSync(join(hostAbs, file), 'utf8').split('\n').length;
    assert.ok(lines <= HOST_MAX_LINES, `${file} ${lines} 行超过装配层的 ${HOST_MAX_LINES} 行上限：用例请放 dispatch/`);
  }
});

test('架构文档与磁盘一致：端点张数、模块地图', async () => {
  // 真发现 f_ca299f4b：文档写"10 个端点"而实际 11 个、模块地图漏了 15/91 个文件——手写清单没有
  // 守卫就会烂。端点数按名单核；模块地图**按路径**核（见下）。
  const doc = readFileSync(resolve(SRC, '..', 'docs', 'architecture.md'), 'utf8');
  const { PANEL_ENDPOINTS } = await import('../src/pro-tester/domain/panel-endpoints.js');
  // 两份文档都会写端点张数：都核一遍（design.md 写的是"12 个端点"，architecture.md 同理）。
  for (const file of ['architecture.md', 'design.md']) {
    const content = readFileSync(resolve(SRC, '..', 'docs', file), 'utf8');
    const counts = [...content.matchAll(/(\d+)\s*个端点/g)].map((match) => Number(match[1]));
    assert.ok(counts.length >= 1, `${file} 要写端点张数（写了才会有人改）`);
    for (const count of counts) assert.equal(count, PANEL_ENDPOINTS.length, `${file} 写「${count} 个端点」，实际 ${PANEL_ENDPOINTS.length} 个`);
  }

  // **按路径核，不按文件名**（真发现 f_2b8f4c17）：从前只要求"这个 basename 在文档里出现过一次"，
  // 于是把 `domain/redact.ts` 只写进 `reporting/` 那一栏也照样绿——文档里的位置本身是信息（哪个文件
  // 属于哪一层），位置错了等于没登记。现在要求：`pro-tester/<层>/<余下路径>` 的**余下路径**必须出现在
  // 它那一层的块里。
  const proTester = sourceFiles().filter((file) => relative(SRC, file).startsWith(`${join('pro-tester')}/`));
  const blocks = mapBlocks(doc);
  const missing = proTester
    .map((file) => relative(SRC, file))
    .filter((rel) => {
      const [pkg, layer, ...rest] = rel.split('/');
      const inBlock = blocks.get(`${layer}/`);
      return !inBlock?.includes(rest.join('/'));
    });
  assert.deepEqual(missing, [], `这些源文件没登记到它**自己那一层**的模块地图里（新增文件要登记，光有同名文件不算）：\n${missing.join('\n')}`);
});

/**
 * 把架构文档里的模块地图切成"每层一块"：块头是一行**只有目录名**的行（`domain/`、`facts/`…），
 * 块体是它下面那些行。多文件挤一行的写法（`run.ts / targets.ts / …`）照旧算数——按路径核的粒度
 * 是"在不在自己那一栏"，不是"一行一个文件"。
 */
function mapBlocks(doc: string): Map<string, string> {
  const blocks = new Map<string, string>();
  let current = '';
  for (const line of doc.split('\n')) {
    const header = /^\s{0,6}([\w.-]+(?:\/[\w.-]+)*\/)\s*$/.exec(line);
    if (header) {
      current = header[1]!;
      if (!blocks.has(current)) blocks.set(current, '');
      continue;
    }
    if (current) blocks.set(current, `${blocks.get(current)}${line}\n`);
  }
  return blocks;
}

