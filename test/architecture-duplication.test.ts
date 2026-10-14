/**
 * 重复与单源守卫：**同一条判据 / 同一张表只许有一份实现**。
 *
 * 从 `architecture.test.ts` 拆出来的：那个文件管"分层与依赖"，这里管"重复"——两件事的改动理由不同，
 * 而它们各自的守卫都够长（一起放会顶到 500 行文件预算）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { SRC, sourceFiles, sourceText, stripComments } from './helpers/source-scan.js';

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
  // 判据的家分别是 `domain/run.ts` 的 isTaskActive/hasActiveTasks 与 `domain/checklist.ts`（两个集合：
  // 要复核的 verifyTargets、要修复的 fixTargets——「场景已变」只进后者，口径是真反馈定的）。
  // 注意这份守卫**看不见同一个文件里的第二份**：fixRequestText 曾经就住在 checklist.ts 里自己筛一遍。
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
  scan(["'open'", "'unfixed'"], join('pro-tester', 'domain', 'checklist.ts'), '「要不要动手」的判据只有 domain/checklist.ts 一份（verifyTargets / fixTargets）：');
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
    /:\s*['"](?:queued|running)['"]/.test(line) || // 显示映射的值位（结局 → 展示状态）
    // **状态条容器的色调词汇**（`SegmentTone`）：那里的 `'running'` 是界面色调，不是"任务在跑"。
    // 按类型名精确放行——放宽成"任何 tone 行"就等于这道守卫没用了。
    /SegmentTone/.test(line);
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


test('用例字段的说明只有一份（探针 schema 与两个工具读同一份 `CASE_FIELD_DOC`）', async () => {
  // 真发现：同一句话在 `dispatch/schema.ts` / `tools/finding.ts` / `tools/plan.ts` 各写一遍，
  // 而且已经漂了——schema 那边什么也不说，工具那边写着默认落点。模型从两条路读到的"用例长什么样"
  // 不一样，写出来的用例就一半能跑一半跑不了。守卫按**那些句子本身**扫：出现第二次就是又抄了一遍。
  const { CASE_FIELD_DOC } = await import('../src/pro-tester/dispatch/schema.js');
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if (rel === 'pro-tester/dispatch/schema.ts' || rel === 'pro-tester\\dispatch\\schema.ts') continue; // 它自己就是那份定义
    const text = readFileSync(file, 'utf8');
    for (const [field, sentence] of Object.entries(CASE_FIELD_DOC)) {
      if (text.includes(sentence)) offenders.push(`${rel} 又抄了一遍 case.${field} 的说明`);
    }
  }
  assert.deepEqual(offenders, [], `用例字段的说明只有一份（dispatch/schema.ts 的 CASE_FIELD_DOC）：\n${offenders.join('\n')}`);
});

test('端点实现不许反向 import 注册表：共享形状住 `panel-deps.ts`（中立处）', () => {
  // 真发现：`HandlerDeps` / `PanelHandler` 原先定义在 `handlers.ts`（注册表）里，于是被注册表引用的
  // `read-handlers.ts` / `diagnostics.ts` 反过来 import 注册表——"读侧依赖写侧"，重构时就是循环依赖。
  // 现在注册表也只是形状的用户之一；这条守卫拦的是下一次"顺手从注册表 import 个类型"。
  const dir = join(SRC, 'pro-tester', 'panel-rpc');
  const allowed = new Set(['router.ts', 'handlers.ts', 'panel-deps.ts']);
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !allowed.has(name))
    .filter((name) => /from '\.\/handlers\.js'/.test(readFileSync(join(dir, name), 'utf8')))
    .map((name) => `panel-rpc/${name}`);
  assert.deepEqual(offenders, [], `端点实现只能从 panel-deps.ts 取共享形状，不许 import 注册表：\n${offenders.join('\n')}`);
});

test('证据等级的两句文案只有一份：`已验证` / `仅静态` 不许在别处再写成字面量', () => {
  // 真发现：发现卡片上那颗等级 chip 被后来加的「用例」chip 挤掉之后，单看一条发现已经看不出它有多硬；
  // 而这两个词当时在别处还各写了一遍（报告里一行三元、筛选里一张表）。文案住 domain/evidence.ts，
  // 面板卡片 / 筛选标签 / 报告都从那里取——这条守卫拦的是下一次"顺手再写一遍"。
  const home = join('pro-tester', 'domain', 'evidence.ts');
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if (!rel.startsWith('pro-tester/') || rel === home) continue;
    stripComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        // 只认**当字符串用的那两个字**（单引号包裹的整词）：中文说明里带引号的"仅静态"（双引号）是正常措辞，
        // 拦的是 `{ verified: '已验证', static: '仅静态' }` / `? '已验证' : '仅静态'` 这种又抄一张表的形状。
        if (!/'(?:仅静态|已验证)'/.test(line)) return;
        offenders.push(`${rel}:${index + 1} ${line.trim().slice(0, 90)}`);
      });
  }
  assert.deepEqual(offenders, [], `等级文案取 domain/evidence.ts 的 EVIDENCE_LEVEL_LABEL / evidenceLevelLabel()：\n${offenders.join('\n')}`);
});

