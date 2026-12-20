/**
 * `.pro-tester/cases/` 正式测试套件的**实时磁盘盘点**（文件即唯一真相源）。
 *
 * 纪律：
 * 1. 所有文件读写经 `SourceAccess.read(file)`（自动受 20MB `MAX_FILE_BYTES` 保护并共享词法扫描缓存）；
 * 2. 测试文件识别复用 `analysis/fs.ts` 的 `TEST_FILE_NAME_RE`，模块依赖仅取掩码后 `source.relativeDeps`（跳过 `test/helpers/`）；
 * 3. `.pro-tester/` 顶层白名单复用 `domain/temp-files.ts` 的 `MANAGED_ROOT_ENTRIES`，报告真实 `strayTotal`、未分区 `misplaced` 与 `tmp/` 历史残留；
 * 4. 重复检测与改动映射均采用 Map 索引（O(C) / O(S+C)），且默认扫描按文件 mtime 签名短缓存避免 RPC 热路径反复全扫。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import {
  CASES_DIR,
  GOVERNANCE_DIR,
  GOVERNANCE_FILE,
  caseCommandOf,
  parseCaseHeader,
  type SuiteCaseInfo,
  type SuiteOverlapGroup,
  type SuiteScan,
} from '../domain/governance-cases.js';
import { normalizeGovernance } from '../domain/governance.js';
import { MANAGED_ROOT_ENTRIES, TEMP_RUNS_SUBDIR } from '../domain/temp-files.js';
import { TEST_FILE_NAME_RE } from './fs.js';
import { countAsserts, countCases, createSourceAccess, type SourceAccess } from './imports.js';
import { loadRepoConfig } from './repo-config.js';

const MANAGED_ROOT_SET = new Set<string>(MANAGED_ROOT_ENTRIES);
const TITLE_RE = /^\s*(?:test|it)(?:\.(?:only|skip|todo))?\(\s*(['"`])([^'"`\n]+)\1/gm;
const MAX_STRAY = 40;
const HELPER_PATH_RE = /(?:^|\/)test\/helpers\//;
const SOURCE_TEXT_READ_RE = /\breadFileSync\s*\(/;
const WEAK_ASSERT_RE = /\bassert\.(?:match|doesNotMatch|ok)\s*\([^)]*(?:src|source|code|text|content|readFileSync)\b/i;

const toPosix = (p: string): string => p.split(sep).join('/');
const normTitle = (text: string): string => text.replace(/[\s，。、：；！？"'`（）()【】\[\]—…·,.:;!?-]/g, '').toLowerCase();

function pushBucket<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

function walkSuiteFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSuiteFiles(full));
    else if (TEST_FILE_NAME_RE.test(entry.name)) out.push(full);
  }
  return out.sort();
}

function inferKind(relPath: string): 'e2e' | 'unit' {
  const posix = toPosix(relPath);
  const name = basename(posix).toLowerCase();
  if (posix.includes('/e2e/') || name.startsWith('e2e-') || name.startsWith('e2e_')) return 'e2e';
  return 'unit';
}

function isMisplaced(relPath: string): boolean {
  const posix = toPosix(relPath);
  return !posix.startsWith(`${CASES_DIR}/e2e/`) && !posix.startsWith(`${CASES_DIR}/unit/`);
}

function extractModules(repoRoot: string, file: string, source: SourceAccess): string[] {
  const found = new Set<string>();
  for (const dep of source.relativeDeps(file)) {
    const rel = toPosix(relative(repoRoot, dep));
    if (!rel.startsWith('..') && !rel.startsWith(`${GOVERNANCE_DIR}/`) && !HELPER_PATH_RE.test(rel)) {
      found.add(rel);
    }
  }
  return [...found].sort();
}

function extractTitles(maskedComments: string): string[] {
  const titles: string[] = [];
  TITLE_RE.lastIndex = 0;
  for (const match of maskedComments.matchAll(TITLE_RE)) {
    const t = normTitle(match[2] ?? '');
    if (t) titles.push(t);
  }
  return titles;
}

/** 粗筛弱断言：用例无模块 import（未调用生产代码）却通过读源码文本做正则断言。 */
function isWeakAssertCase(maskedCode: string, modules: string[], asserts: number): boolean {
  if (asserts <= 0 || modules.length > 0) return false;
  return SOURCE_TEXT_READ_RE.test(maskedCode) && WEAK_ASSERT_RE.test(maskedCode);
}

/** 扫描 `.pro-tester/` 根下野生项（返回截断展示列表 + 真实总数）及 `.pro-tester/tmp/` 下非 `run_*` 历史散落项。 */
export function scanStrayDetails(repoRoot: string): { entries: string[]; total: number; staleTmp: string[] } {
  const root = join(repoRoot, GOVERNANCE_DIR);
  if (!existsSync(root)) return { entries: [], total: 0, staleTmp: [] };
  const allStray: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || MANAGED_ROOT_SET.has(entry.name)) continue;
    allStray.push(`${GOVERNANCE_DIR}/${entry.name}${entry.isDirectory() ? '/' : ''}`);
  }
  const staleTmp: string[] = [];
  const tmpDir = join(root, TEMP_RUNS_SUBDIR);
  if (existsSync(tmpDir)) {
    try {
      for (const entry of readdirSync(tmpDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory() && /^run_[a-zA-Z0-9._-]+$/.test(entry.name)) continue;
        staleTmp.push(`${GOVERNANCE_DIR}/${TEMP_RUNS_SUBDIR}/${entry.name}${entry.isDirectory() ? '/' : ''}`);
      }
    } catch {
      /* tmp 目录不可读时不阻断盘点 */
    }
  }
  return { entries: allStray.slice(0, MAX_STRAY), total: allStray.length, staleTmp };
}

/** 扫描 `.pro-tester/` 下未受控的野生文件/目录（不递归深入已受控目录）。 */
export function scanStrayEntries(repoRoot: string): string[] {
  return scanStrayDetails(repoRoot).entries;
}

/** 扫描重复、同模块碎片与标题撞车候选（Map 索引 O(C)）。 */
export function detectSuiteOverlaps(entries: readonly { info: SuiteCaseInfo; titles: string[] }[]): SuiteOverlapGroup[] {
  const groups: SuiteOverlapGroup[] = [];
  const byTitle = new Map<string, string[]>();
  const byModule = new Map<string, string[]>();
  const infoByPath = new Map<string, SuiteCaseInfo>();

  for (const { info, titles } of entries) {
    infoByPath.set(info.path, info);
    for (const title of new Set(titles)) pushBucket(byTitle, title, info.path);
    for (const mod of info.modules) pushBucket(byModule, mod, info.path);
  }

  for (const [title, files] of byTitle) {
    if (files.length < 2) continue;
    groups.push({
      why: '标题完全撞车（规范化后相同）',
      anchor: title,
      files,
      suggestion: '保留覆盖面更全的主文件，把独有断言并过去后淘汰冗余文件，并复跑确认覆盖不掉。',
    });
  }

  const total = Math.max(1, entries.length);
  const narrowModules = [...byModule.entries()]
    .filter(([, files]) => files.length >= 2 && !(files.length >= 4 && files.length / total > 0.35))
    .sort((a, b) => b[1].length - a[1].length);

  const seenFilePairs = new Set<string>();
  for (const [mod, files] of narrowModules) {
    const key = [...files].sort().join('\u0000');
    if (seenFilePairs.has(key)) continue;
    seenFilePairs.add(key);
    let fragmentCount = 0;
    for (const f of files) if (infoByPath.get(f)?.fragment) fragmentCount += 1;
    groups.push({
      why: fragmentCount > 0 ? `同一源码模块被 ${files.length} 个文件分散覆盖（含 ${fragmentCount} 个碎片文件）` : `同一源码模块被 ${files.length} 个用例文件共同盯住`,
      anchor: mod,
      files,
      suggestion: '合并优先于新增：把同一模块的单元测试收拢进一个模块级文件（如 `.pro-tester/cases/unit/<模块>.test.mjs`）；若一份是 e2e、一份是单测，则在各自 `@purpose` 写清分工。',
    });
    if (groups.length >= 25) break;
  }

  return groups;
}

const scanCache = new Map<string, { sig: string; scan: SuiteScan }>();

function suiteSignature(repoRoot: string, files: string[]): string {
  const parts: string[] = [];
  for (const file of files) {
    try {
      const st = statSync(file);
      parts.push(`${file}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${file}:0`);
    }
  }
  const rootDir = join(repoRoot, GOVERNANCE_DIR);
  try {
    parts.push(`root:${statSync(rootDir).mtimeMs}`);
  } catch {
    parts.push('root:0');
  }
  const tmpDir = join(rootDir, TEMP_RUNS_SUBDIR);
  try {
    parts.push(`tmp:${statSync(tmpDir).mtimeMs}`);
  } catch {
    parts.push('tmp:0');
  }
  const cfgPath = join(rootDir, 'config.json');
  try {
    const st = statSync(cfgPath);
    parts.push(`cfg:${st.mtimeMs}:${st.size}`);
  } catch {
    parts.push('cfg:0');
  }
  const govPath = join(repoRoot, GOVERNANCE_FILE);
  try {
    const st = statSync(govPath);
    parts.push(`gov:${st.mtimeMs}:${st.size}`);
  } catch {
    parts.push('gov:0');
  }
  return parts.join('|');
}

function loadKnownScenarioIds(repoRoot: string, reader: SourceAccess): Set<string> | undefined {
  const govPath = join(repoRoot, GOVERNANCE_FILE);
  if (!existsSync(govPath)) return undefined;
  const read = reader.read(govPath);
  if (!read.ok) return undefined;
  try {
    const parsed: unknown = JSON.parse(read.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if (!Array.isArray((parsed as Record<string, unknown>).scenarios)) return undefined;
    const state = normalizeGovernance(parsed, repoRoot);
    return new Set(state.scenarios.map((s) => s.id));
  } catch {
    return undefined;
  }
}

/** 扫描 `<repoRoot>/.pro-tester/cases/` 正式套件与 `.pro-tester/` 野生残留（自动复用 mtime 缓存）。 */
export function scanManagedSuite(repoRoot: string, source?: SourceAccess): SuiteScan {
  const casesRoot = join(repoRoot, CASES_DIR);
  const files = walkSuiteFiles(casesRoot);
  const cacheKey = source ? undefined : repoRoot;
  const sig = cacheKey ? suiteSignature(repoRoot, files) : '';
  if (cacheKey) {
    const cached = scanCache.get(cacheKey);
    if (cached && cached.sig === sig) return cached.scan;
  }

  const reader = source ?? createSourceAccess();
  const testRunner = loadRepoConfig(repoRoot).config.testRunner;
  const knownScenarioIds = loadKnownScenarioIds(repoRoot, reader);
  const profiled: { info: SuiteCaseInfo; titles: string[] }[] = [];

  for (const file of files) {
    const read = reader.read(file);
    if (!read.ok) continue;
    const raw = read.text;
    const relPath = toPosix(relative(repoRoot, file));
    const header = parseCaseHeader(raw);
    const declaredIds = header.scenarioIds ?? [];
    const invalidSet = new Set<string>(header.invalidScenarios ?? []);
    if (knownScenarioIds) {
      for (const sid of declaredIds) {
        if (!knownScenarioIds.has(sid)) invalidSet.add(sid);
      }
    }
    const invalidScenarios = [...invalidSet];
    const kind = inferKind(relPath);
    const missingScenario = kind === 'e2e' && declaredIds.length === 0;
    const maskedComments = reader.comments(file);
    const maskedCode = reader.code(file);
    const tests = countCases(maskedCode);
    const asserts = countAsserts(maskedCode);
    const lines = raw.length === 0 ? 0 : raw.endsWith('\n') ? raw.split('\n').length - 1 : raw.split('\n').length;
    const titles = extractTitles(maskedComments);
    const modules = extractModules(repoRoot, file, reader);
    const id = basename(relPath).replace(TEST_FILE_NAME_RE, '');
    const purpose = header.purpose ?? (titles[0] ? `（缺 @purpose 头）${titles[0]}` : `（缺 @purpose 头）${basename(relPath)}`);
    const misplaced = isMisplaced(relPath);
    const weakAsserts = isWeakAssertCase(maskedCode, modules, asserts);
    const info: SuiteCaseInfo = {
      path: relPath,
      kind,
      purpose,
      missingHeader: !header.purpose,
      ...(declaredIds[0] ? { scenarioId: declaredIds[0] } : {}),
      ...(declaredIds.length ? { scenarioIds: declaredIds } : {}),
      ...(missingScenario ? { missingScenario: true } : {}),
      ...(invalidScenarios.length ? { invalidScenarios } : {}),
      command: header.command ?? caseCommandOf({ kind, id, target: relPath }, testRunner),
      lines,
      tests,
      asserts,
      modules,
      fragment: tests <= 2 && lines <= 80,
      zeroAsserts: tests === 0 || asserts === 0,
      ...(weakAsserts ? { weakAsserts: true } : {}),
      ...(misplaced ? { misplaced: true } : {}),
    };
    profiled.push({ info, titles });
  }

  const cases = profiled.map((entry) => entry.info);
  const stray = scanStrayDetails(repoRoot);
  const scan: SuiteScan = {
    cases,
    e2e: cases.filter((c) => c.kind === 'e2e').length,
    unit: cases.filter((c) => c.kind === 'unit').length,
    missingHeaders: cases.filter((c) => c.missingHeader).length,
    missingScenarios: cases.filter((c) => c.missingScenario).length,
    invalidScenarios: cases.filter((c) => (c.invalidScenarios?.length ?? 0) > 0).length,
    zeroAsserts: cases.filter((c) => c.zeroAsserts).length,
    fragments: cases.filter((c) => c.fragment).length,
    misplaced: cases.filter((c) => c.misplaced).length,
    weakAsserts: cases.filter((c) => c.weakAsserts).length,
    strayFiles: stray.entries,
    strayTotal: stray.total,
    staleTmp: stray.staleTmp,
    overlaps: detectSuiteOverlaps(profiled),
  };
  if (cacheKey) {
    if (scanCache.size > 16) scanCache.clear();
    scanCache.set(cacheKey, { sig, scan });
  }
  return scan;
}

/** 给定本次改动的源码文件（相对或绝对路径），按 Map 索引查出 `.pro-tester/cases/` 中已盯住它们的既有正式用例（O(S + C×M)）。 */
export function managedCasesForSources(repoRoot: string, changedFiles: readonly string[], source?: SourceAccess): { source: string; cases: SuiteCaseInfo[] }[] {
  if (!changedFiles.length) return [];
  const scan = scanManagedSuite(repoRoot, source);
  if (!scan.cases.length) return [];

  const byExact = new Map<string, SuiteCaseInfo[]>();
  const byStem = new Map<string, SuiteCaseInfo[]>();
  const stripExt = (p: string): string => p.replace(/\.[cm]?[jt]sx?$/, '');
  for (const c of scan.cases) {
    for (const mod of c.modules) {
      pushBucket(byExact, mod, c);
      pushBucket(byStem, stripExt(mod), c);
    }
  }

  const result: { source: string; cases: SuiteCaseInfo[] }[] = [];
  for (const raw of changedFiles) {
    const src = toPosix(raw.startsWith(repoRoot) ? relative(repoRoot, raw) : raw).replace(/^\.\//, '');
    const seen = new Set<SuiteCaseInfo>();
    for (const hit of byExact.get(src) ?? []) seen.add(hit);
    for (const hit of byStem.get(stripExt(src)) ?? []) seen.add(hit);
    if (seen.size) result.push({ source: src, cases: [...seen] });
  }
  return result;
}
