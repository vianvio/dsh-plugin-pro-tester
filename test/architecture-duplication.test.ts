/**
 * 重复与单源守卫：**同一条判据 / 同一张表只许有一份实现**。
 *
 * 从 `architecture.test.ts` 拆出来的：那个文件管"分层与依赖"，这里管"重复"——两件事的改动理由不同，
 * 而它们各自的守卫都够长（一起放会顶到 260 行预算）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { stripComments } from '../src/pro-tester/analysis/imports.js';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_NAMES } from '../src/pro-tester/tools/index.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const walk = (dir: string): string[] => {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
};

const sourceFiles = (): string[] => walk(SRC).filter((file) => /\.(ts|tsx)$/.test(file));

test('同一张表只有一份定义：类别 / 严重度 / 阶段', () => {
  const files = sourceFiles();
  const count = (pattern: RegExp): string[] => files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => relative(SRC, file));
  assert.equal(count(/const KIND_LABEL\b/).length, 1, '类别标签表只能有一份（domain/finding.ts）');
  assert.equal(count(/const SEVERITY_LABEL\b/).length, 1, '严重度标签表只能有一份（domain/finding.ts）');
  assert.equal(count(/export const PHASES\b/).length, 1, '阶段表只能有一份（method/skill.ts）');
  assert.equal(count(/const COLORS\s*=/).length, 1, '配色只能有一份（panel/theme.ts）');
  // 按**形状**再查一遍：重复的标签表只要改个名字（`KIND_LABELS` vs `KIND_LABEL`），
  // 就能绕开按名字的检查。
  assert.equal(count(/\bbug\s*:\s*['"]/).length, 1, '类别标签表只能有一份（按形状查，改名也算重复）');
  assert.equal(count(/\bblocker\s*:\s*['"]/).length, 1, '严重度标签表只能有一份（按形状查）');

  const homes = (pattern: RegExp): string[] => files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => relative(SRC, file));
  // 通用文件系统策略：git（执行层）与 analysis（事实层）都读它——家必须是最底层的 domain，
  // 否则 git 要横穿到事实层去取一份与事实无关的目录名单（真发现 f_6950884d）。
  assert.deepEqual(homes(/export const SKIP_DIRS\b/), [join('pro-tester', 'domain', 'skip-dirs.ts')], '跳过目录清单只有一份（domain/skip-dirs.ts）');
  // 面板端点名单：客户端半不许 import panel-rpc，所以它也只能住在 domain；两边读同一份名单
  // （真发现 f_5bab8eb2：从前客户端写死字面量、宿主自己一张表，写错一个字母只在运行时炸）。
  assert.deepEqual(homes(/export const PANEL_ENDPOINTS\s*=/), [join('pro-tester', 'domain', 'panel-endpoints.ts')], '面板端点名单只有一份（domain/panel-endpoints.ts）');
});

test('同一条判据不许两处实现：「在跑」与「要动手的集合」', () => {
  // 两条都被真发现点过：`state === 'queued'/'running'` 散过 7 处；「待检查 + 仍未修复」在 4 个文件里各写一遍
  // （domain 的 verifyTargets、fixRequestText、panel-rpc 的 fix 端点、面板自己算的 todo）。
  // 判据的家分别是 `domain/run.ts` 的 isTaskActive/hasActiveTasks 与 `domain/checklist.ts` 的 verifyTargets。
  const scan = (needles: string[], home: string, detail: string): string[] => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const rel = relative(SRC, file);
      if (rel === home) continue;
      stripComments(readFileSync(file, 'utf8'))
        .split('\n')
        .forEach((line, index) => {
          if (!needles.every((needle) => line.includes(needle))) return;
          if (!/===|!==|\.some\(|\.filter\(/.test(line)) return; // 只看比较/筛选形状（类型联合放行）
          offenders.push(`${rel}:${index + 1} ${line.trim().slice(0, 90)}`);
        });
    }
    assert.deepEqual(offenders, [], `${detail}\n${offenders.join('\n')}`);
    return offenders;
  };
  scan(["'queued'", "'running'"], join('pro-tester', 'domain', 'run.ts'), '"在跑"的判据只有 domain/run.ts 的 isTaskActive / hasActiveTasks 一份：');
  scan(["'open'", "'unfixed'"], join('pro-tester', 'domain', 'checklist.ts'), '「要动手的集合」只有 domain/checklist.ts 的 verifyTargets 一份实现：');
});

test('「在跑」的判据形状无关化：queued/running 字面量做判断一律拦下（byState 计数也拦）', () => {
  // 旧守卫只在同一行同时出现两个状态字面量、且带比较形状时才报——`byState('running') + byState('queued')`
  // 这种计数形状整条绕过（真发现 f_8ea3b8a8）。现在规则是：非 domain 文件里出现这两个字面量做**判断**
  // 就红；只有三种合法位置放行：写状态、类型/合法状态清单、显示映射的键或值。
  const allowed = (line: string): boolean =>
    /state\s*[:=]\s*['"](?:queued|running)['"]/.test(line) || // 写状态（mutations / worker）
    /^\s*type\s/.test(line) || // 类型联合（`type DirectionState = 'ok' | 'running' | …`）
    /Record<|TaskState\[\]|readonly TaskState/.test(line) || // 状态类型与合法状态清单
    /^\s*(?:queued|running)\s*:/.test(line) || // 文案/颜色表的键
    /taskColor\(\s*['"](?:queued|running)['"]/.test(line) || // 颜色映射
    /:\s*['"](?:queued|running)['"]/.test(line); // 显示映射的值位（结局 → 展示状态）
  const offenders: string[] = [];
  const domainDir = `${join('pro-tester', 'domain')}/`;
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if (rel.startsWith(domainDir)) continue;
    stripComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        if (!/['"](?:queued|running)['"]/.test(line)) return;
        if (allowed(line)) return;
        offenders.push(`${rel}:${index + 1} ${line.trim().slice(0, 90)}`);
      });
  }
  assert.deepEqual(offenders, [], `"在跑"的判据只有 domain/run.ts 的 isTaskActive / taskOutcome；别处不许用状态字面量做判断：\n${offenders.join('\n')}`);
});

test('文档与注释不许和磁盘打架：tabs 清单、工具张数', () => {
  // 这两条都被真发现点过：架构文档列了不存在的 `tabs/checks.tsx`、`tabs/report.tsx`；
  // 注释里写"七个工具"而 `TOOL_NAMES` 是 8 个。手写清单没有守卫就会烂，所以钉成机制。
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


test('host/ 是装配层：直接起子进程/落盘只许在边缘适配器 plan-io.ts 里', () => {
  // 真发现 f_29ae1256：host 从前对"塞什么都不会红"——runPlanItem（落盘 → spawn bash → 归档证据）
  // 整个用例就长在 host/run-plan.ts 里。现在用例搬到 dispatch/，IO 原语集中在 plan-io.ts 注入；
  // 这条守卫把"装配层不该出现的形状"钉住：别的 host 文件里再长出执行/落盘就是用例逻辑回流。
  const patterns: [RegExp, string][] = [
    [/\b(?:spawn|execFile|execFileSync|execSync|fork)\s*\(/, '直接起子进程'],
    [/\b(?:writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|mkdtempSync)\s*\(/, '直接落盘'],
  ];
  const hostDir = `${join('pro-tester', 'host')}/`;
  const edge = `${hostDir}plan-io.ts`;
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if ((!rel.startsWith(hostDir) && rel !== 'index.ts') || rel === edge) continue;
    stripComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        for (const [pattern, what] of patterns) {
          if (pattern.test(line)) offenders.push(`${rel}:${index + 1} ${what}：${line.trim().slice(0, 80)}`);
        }
      });
  }
  assert.deepEqual(offenders, [], `用例住在 dispatch/；host/ 只做装配与注入（IO 边缘适配器只有 plan-io.ts）：\n${offenders.join('\n')}`);

  // 只查"直接执行/落盘"还不够：把移走的用例本体（io 注入式编排：默认命令、超时语义、证据归档）
  // 整份放回 host/run-plan.ts，形状守卫是绿的（复核实测）。所以再钉两条**结构**规则：
  //   · host/ 的文件清单是固定的——多一个文件就是多一份逻辑，必须先登记并说清它不是用例；
  //   · 单个装配文件有行数上限——把用例塞进已有文件会顶破它。
  const HOST_MAX_LINES = 140;
  const hostAbs = join(SRC, 'pro-tester', 'host');
  const allowed = ['agents.ts', 'diagnostics.ts', 'install.ts', 'notify.ts', 'plan-io.ts', 'services.ts'];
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
  // 守卫就会烂。端点数按名单核；模块地图按"每个源文件的 basename 至少出现一次"核。
  const doc = readFileSync(resolve(SRC, '..', 'docs', 'architecture.md'), 'utf8');
  const { PANEL_ENDPOINTS } = await import('../src/pro-tester/domain/panel-endpoints.js');
  // 两份文档都会写端点张数：都核一遍（design.md 写的是"12 个端点"，architecture.md 同理）。
  for (const file of ['architecture.md', 'design.md']) {
    const content = readFileSync(resolve(SRC, '..', 'docs', file), 'utf8');
    const counts = [...content.matchAll(/(\d+)\s*个端点/g)].map((match) => Number(match[1]));
    assert.ok(counts.length >= 1, `${file} 要写端点张数（写了才会有人改）`);
    for (const count of counts) assert.equal(count, PANEL_ENDPOINTS.length, `${file} 写「${count} 个端点」，实际 ${PANEL_ENDPOINTS.length} 个`);
  }

  const proTester = sourceFiles().filter((file) => relative(SRC, file).startsWith(`${join('pro-tester')}/`));
  const bases = new Map<string, number>();
  for (const file of proTester) {
    const base = file.split('/').pop()!;
    bases.set(base, (bases.get(base) ?? 0) + 1);
  }
  const missing = [...bases.entries()].filter(([base, seen]) => seen === 1 && !doc.includes(base)).map(([base]) => base);
  assert.deepEqual(missing, [], `这些源文件没出现在架构文档的模块地图里（新增文件要登记，否则文档就烂了）：\n${missing.join('\n')}`);
});
