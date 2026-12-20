/**
 * 事实：**测试套件治理面**（供 `suite-consolidate` / `suite-coverage` / `suite-hygiene` 三个治理方向共用）。
 *
 * 一次机械盘点给出四份客观现场，探针拿着事实做整合、补缺口与清理，不再靠猜：
 * 1. `.pro-tester/cases/` 正式套件盘点（e2e/unit 分布、目的、场景绑定、用例/断言数、行数、依赖模块）；
 * 2. 场景基线与覆盖率核验（已确认/待确认场景、缺失覆盖的场景、覆盖率门槛与上次实测快照）；
 * 3. 重复与碎片合并候选（同源码模块分散覆盖、标题撞车、超小碎片文件）；
 * 4. 规范与残留卫生（缺 `@purpose` 头、零断言用例、`.pro-tester/` 下未受控野生脚本）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COVERAGE_TARGETS,
  EMPTY_GOVERNANCE,
  normalizeGovernance,
  percent,
  scenarioCoverRefs,
  scenarioStats,
} from '../../domain/governance.js';
import { governanceVerdicts } from '../../domain/governance-verdicts.js';
import { GOVERNANCE_FILE, caseScenarioIds } from '../../domain/governance-cases.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { loadRepoConfig } from '../repo-config.js';
import { scanManagedSuite } from '../suite-scan.js';
import type { Fact, FactProvider } from '../types.js';

function readBaseline(repoRoot: string): { state: ReturnType<typeof EMPTY_GOVERNANCE>; bad: boolean; error?: string } {
  const file = join(repoRoot, GOVERNANCE_FILE);
  if (!existsSync(file)) return { state: EMPTY_GOVERNANCE(repoRoot), bad: false };
  try {
    return { state: normalizeGovernance(JSON.parse(readFileSync(file, 'utf8')), repoRoot), bad: false };
  } catch (error) {
    return { state: EMPTY_GOVERNANCE(repoRoot), bad: true, error: error instanceof Error ? error.message : String(error) };
  }
}

export const suiteFacts: FactProvider = {
  id: 'suite',
  label: '测试套件治理面：.pro-tester/cases/ 真实盘点、场景覆盖、重复碎片与规范残留',
  async collect(scope, source: SourceAccess = createSourceAccess()): Promise<Fact[]> {
    const repo = scope.repoRoot;
    const scan = scanManagedSuite(repo, source);
    const { state: baseline, bad: baselineBad, error: baselineError } = readBaseline(repo);
    const repoCfgLoaded = loadRepoConfig(repo);
    const repoCfg = repoCfgLoaded.config;
    const stats = scenarioStats(baseline, scan.cases);
    const verdicts = governanceVerdicts(baseline, scan.cases);

    const inventoryLines = scan.cases.length
      ? scan.cases.slice(0, 80).map((c) => {
          const flags = [
            c.missingHeader ? '缺@purpose' : '',
            c.missingScenario ? '缺@scenario' : '',
            c.invalidScenarios?.length ? '无效@scenario' : '',
            c.zeroAsserts ? '零断言' : '',
            c.weakAsserts ? '疑似弱断言' : '',
            c.misplaced ? '未分区' : '',
            c.fragment ? '碎片' : '',
          ].filter(Boolean);
          const scIds = caseScenarioIds(c);
          const sc = scIds.length ? ` [场景:${scIds.join('、')}]` : '';
          const badSc = c.invalidScenarios?.length ? ` [无效场景:${c.invalidScenarios.join('、')}]` : '';
          const mods = c.modules.length ? ` → 盯 ${c.modules.slice(0, 3).join('、')}` : '';
          return `${c.path} (${c.kind}, ${c.tests}用例/${c.asserts}断言/${c.lines}行${flags.length ? `, ${flags.join('/')}` : ''})${sc}${badSc}：${c.purpose}${mods}`;
        })
      : ['（.pro-tester/cases/ 下还没有正式用例文件）'];
    if (scan.cases.length > 80) inventoryLines.push(`… 共 ${scan.cases.length} 个文件，仅列前 80 个`);

    const scenarioLines: string[] = [
      `目标门槛：已确认场景 100% 覆盖 · 端到端 ≥ ${percent(COVERAGE_TARGETS.e2e)} · 总覆盖 ≥ ${percent(COVERAGE_TARGETS.total)}`,
      `当前判词：场景=${verdicts.scenario.text} ｜ 端到端=${verdicts.e2e.text} ｜ 总覆盖=${verdicts.total.text}`,
    ];
    if (baselineBad) scenarioLines.push(`⚠️ 警告：.pro-tester/governance.json 解析失败（${baselineError ?? '坏 JSON'}），当前按空基线核验，修复前请勿直接覆盖`);
    if (repoCfgLoaded.error) scenarioLines.push(`⚠️ 警告：.pro-tester/config.json 解析失败（${repoCfgLoaded.error}），自定义覆盖率/运行器配置未生效`);
    if (repoCfg.e2eCoverageCommand) scenarioLines.push(`配置的端到端覆盖率命令：${repoCfg.e2eCoverageCommand}`);
    if (repoCfg.coverageCommand) scenarioLines.push(`配置的总覆盖率命令：${repoCfg.coverageCommand}`);
    if (baseline.coverage) {
      scenarioLines.push(`最近一次实测命令：${baseline.coverage.command}（e2e ${percent(baseline.coverage.e2e)} / total ${percent(baseline.coverage.total)}）`);
    }
    if (baseline.scenarios.length) {
      scenarioLines.push('', '场景清单：');
      // 磁盘为 `.pro-tester/cases/` 唯一真相：过滤掉 governance.json 里已失效的 `.pro-tester/cases/` 悬空条目。
      const externalCases = baseline.cases.filter((c) => {
        if (c.status === 'dropped') return false;
        const target = (c.target ?? '').replace(/^\.\//, '');
        if (target.startsWith('.pro-tester/cases/')) return false;
        return Boolean(target && existsSync(join(repo, target)));
      });
      for (const sc of baseline.scenarios) {
        const refs = scenarioCoverRefs(sc, [...scan.cases, ...externalCases]);
        const stateTag = sc.status === 'confirmed' ? (refs.length ? '已确认·已覆盖' : '已确认·缺口') : '待确认';
        scenarioLines.push(`- [${stateTag}] ${sc.id}「${sc.name}」步骤：${sc.steps.join(' → ') || '（无）'}${refs.length ? ` ｜ 覆盖：${refs.join('、')}` : ''}`);
      }
    } else {
      scenarioLines.push('（尚未记录核心业务场景：请先梳理仓库对外承诺的主链路，提议候选场景与用户确认）');
    }

    const overlapLines = scan.overlaps.length
      ? scan.overlaps.map((g, idx) => `${idx + 1}. ${g.why}（锚点：${g.anchor}）\n   文件：${g.files.join('、')}\n   建议：${g.suggestion}`)
      : ['机械扫描未发现同模块多文件分散覆盖或标题撞车（仍请结合语义核对）。'];

    const strayTotal = scan.strayTotal ?? scan.strayFiles.length;
    const missingScenarioCount = scan.missingScenarios ?? 0;
    const invalidScenarioCount = scan.invalidScenarios ?? 0;
    const misplacedCount = scan.misplaced ?? 0;
    const weakCount = scan.weakAsserts ?? 0;
    const staleTmp = scan.staleTmp ?? [];
    const hygieneLines: string[] = [
      `汇总：正式用例 ${scan.cases.length} 个（e2e ${scan.e2e} / unit ${scan.unit}）· 缺规范头 ${scan.missingHeaders} · 缺 @scenario ${missingScenarioCount} · 无效 @scenario ${invalidScenarioCount} · 零断言 ${scan.zeroAsserts} · 疑似弱断言 ${weakCount} · 未分区 ${misplacedCount} · 碎片 ${scan.fragments} · 野生残留 ${strayTotal} · tmp 散落 ${staleTmp.length}`,
    ];
    const missingHdr = scan.cases.filter((c) => c.missingHeader);
    if (missingHdr.length) hygieneLines.push(`缺 @purpose 规范头（${missingHdr.length}）：${missingHdr.slice(0, 20).map((c) => c.path).join('、')}`);
    const missingSc = scan.cases.filter((c) => c.missingScenario);
    if (missingSc.length) hygieneLines.push(`端到端缺 @scenario 绑定（${missingSc.length}）：${missingSc.slice(0, 20).map((c) => c.path).join('、')}`);
    const invalidSc = scan.cases.filter((c) => c.invalidScenarios?.length);
    if (invalidSc.length) {
      hygieneLines.push(
        `无效或未登记 @scenario（${invalidSc.length}）：${invalidSc.slice(0, 20).map((c) => `${c.path}（${c.invalidScenarios!.join('、')}）`).join('、')}`,
      );
    }
    const zeros = scan.cases.filter((c) => c.zeroAsserts);
    if (zeros.length) hygieneLines.push(`零断言或空测试（${zeros.length}）：${zeros.slice(0, 20).map((c) => c.path).join('、')}`);
    const weaks = scan.cases.filter((c) => c.weakAsserts);
    if (weaks.length) hygieneLines.push(`疑似弱断言（${weaks.length}）：${weaks.slice(0, 20).map((c) => c.path).join('、')}`);
    const misplaced = scan.cases.filter((c) => c.misplaced);
    if (misplaced.length) hygieneLines.push(`未按 e2e/unit 分区归位（${misplaced.length}）：${misplaced.slice(0, 20).map((c) => c.path).join('、')}`);
    if (scan.strayFiles.length) {
      const suffix = strayTotal > scan.strayFiles.length ? ` …（已截断，共 ${strayTotal} 项）` : '';
      hygieneLines.push(`.pro-tester/ 下未受控野生文件/目录（${strayTotal}，规范目录仅限 cases/、reports/、tmp/、results/、config.json、governance.json）：${scan.strayFiles.join('、')}${suffix}`);
    }
    if (staleTmp.length) {
      hygieneLines.push(`.pro-tester/tmp/ 滞留非 run_* 散落项（${staleTmp.length}）：${staleTmp.slice(0, 20).join('、')}${staleTmp.length > 20 ? ` …（共 ${staleTmp.length} 项）` : ''}`);
    }
    if (stats.pending.length) hygieneLines.push(`待用户确认的候选场景（${stats.pending.length}）：${stats.pending.map((s) => s.name).join('、')}`);

    return [
      {
        command: `pro-tester:facts/suite（.pro-tester/cases/ 正式套件盘点：共 ${scan.cases.length} 个文件，e2e ${scan.e2e} / unit ${scan.unit}）`,
        output: inventoryLines.join('\n'),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/suite（核心业务场景与覆盖率基线核验）',
        output: scenarioLines.join('\n'),
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/suite（重复与碎片整合候选：${scan.overlaps.length} 组）`,
        output: overlapLines.join('\n'),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/suite（规范头、零断言与 .pro-tester/ 野生残留盘点）',
        output: hygieneLines.join('\n'),
        exitCode: 0,
      },
    ];
  },
};
