/**
 * `tester_coverage`：**测试方案治理**的两个记录口——场景（业务链路）与覆盖率数字。
 *
 * 为什么要有这个工具（用户拍的需求，起因是真实痛点）：反复探测会让用例越来越多，而"覆盖了什么"
 * 没人管。要治的是**覆盖度**，所以两件事必须能被记录、且记下来的东西要有证据：
 *
 * 1. **场景**：模型提的只是候选（`status: proposed`），**与用户确认过**的才算数（`confirmed`）；
 *    明确不要的记 `rejected`（下次别再提）。确认要做的必须全覆盖——`coveredBy` 就是覆盖它的用例；
 * 2. **覆盖率**：`e2e` 与 `total` 两个数字**必须带跑过的命令与输出**（输出按证据归档）——
 *    没有命令的覆盖率不是证据，这里的回执会明说。
 *
 * 回执里给的是**现状 + 缺口 + 判词 + 下一步**：治理是一个来回（提场景 → 问用户 → 补覆盖 → 量覆盖率），
 * 模型每记一次就知道还差什么，不用自己去算（判据只有一份，在 `domain/scenario.ts`）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { clipOutput } from '../domain/evidence.js';
import { redactSecrets } from '../domain/redact.js';
import {
  governanceSummary,
  normalizeRate,
  normalizeScenario,
  scenarioRateLabel,
  scenarioStats,
  type Scenario,
} from '../domain/governance.js';
import { governanceVerdicts } from '../domain/governance-verdicts.js';
import { applyScenarioRejection, caseScenarioIds, caseStats, isManagedCaseTarget, normalizeCaseItem, type CaseItem } from '../domain/governance-cases.js';
import { scanManagedSuite } from '../analysis/suite-scan.js';
import { loadRepoConfig } from '../analysis/repo-config.js';
import { mutateGovernance, saveGovernance, unlinkScenarioFromCaseFiles } from '../persistence/governance-store.js';
import { cwdOf, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

/**
 * 新场景的 id 兜底。
 *
 * **不能只用时间戳**：一次调用里记三条场景时，`Date.now()` 在同一毫秒里是同一个值，于是三条拿到同一个
 * id——面板上"这条要做 / 不需要"会点错行，更新时还会互相覆盖（真 bug，由 `e2e-governance-flow` 抓出来）。
 * 时间戳 + 进程内自增序号：跨进程也不会撞（时间戳不同），同一毫秒里也不会撞（序号递增）。
 */
let scenarioSeq = 0;
const nextScenarioId = (): string => `sc_${Date.now().toString(36)}_${(scenarioSeq += 1).toString(36)}`;
let caseSeq = 0;
const nextCaseId = (): string => `case_${Date.now().toString(36)}_${(caseSeq += 1).toString(36)}`;

const SCENARIO_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: '已有的场景 id（改状态 / 补覆盖时带上它；新场景不用给）。' },
    name: { type: 'string', description: '一句话说清这条业务链路（例：新用户下单到支付成功）。' },
    steps: { type: 'array', items: { type: 'string' }, description: '按顺序的步骤（面板画成流程）。' },
    expected: { type: 'string', description: '这条链路成立时应该看到什么（验收点）。' },
    status: { type: 'string', enum: ['proposed', 'confirmed', 'rejected'], description: 'proposed=待用户确认（默认）；confirmed=用户确认要做；rejected=用户明确不要。' },
    coveredBy: { type: 'array', items: { type: 'string' }, description: '覆盖它的端到端用例（命令 / 用例 id / 发现 id）。空 = 缺口。' },
    note: { type: 'string', description: '备注（为什么确认/不要、覆盖的边界在哪）。' },
  },
} as const;

const CASE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: '已有用例的 id（整合 / 淘汰 / 改目的时带上）。' },
    kind: { type: 'string', enum: ['e2e', 'unit'], description: 'e2e=端到端；unit=单测。' },
    purpose: { type: 'string', description: '**这条用例是干什么的**（一句话；单测卡片上会显示它）。' },
    code: { type: 'string', description: '用例代码（含断言）。会写到项目目录 .pro-tester/cases/ 下，要能真跑。' },
    scenarioId: { type: 'string', description: '它覆盖哪条场景（e2e 应该都有；单测可以没有）。' },
    scenarioIds: { type: 'array', items: { type: 'string' }, description: '共享模块覆盖的多条场景 id（各自独占一行 // @scenario <id>；兼容单值 scenarioId）。' },
    target: { type: 'string', description: '落点（相对仓库根；默认 .pro-tester/cases/<kind>/<id>.test.mjs）。' },
    command: { type: 'string', description: '跑它的命令（默认 `node --test <target>`）。' },
    status: { type: 'string', enum: ['new', 'kept', 'dropped'], description: 'new=探测刚新增；kept=治理评估后保留；dropped=淘汰（文件会被删掉）。' },
    note: { type: 'string', description: '淘汰 / 保留的理由（别让下一个人重新加一遍）。' },
  },
} as const;

export function coverageTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_coverage',
    description:
      '记录**端到端场景**与**覆盖率**（测试方案治理）。场景先只交候选（status=proposed）并在对话里与用户逐条确认——**用户确认的才算数**，确认要做的必须全覆盖；覆盖率必须带真跑过的命令与输出（e2e ≥70%、加单测 ≥85% 是硬指标）。回执给出缺口与下一步。',
    parameters: {
      scenarios: {
        type: 'array',
        items: SCENARIO_SCHEMA,
        description: '新增或更新场景（按 id / name 命中已有条目则更新）。**标成 rejected 的会被直接删掉**（不必要的场景不记录）。',
      },
      cases: {
        type: 'array',
        items: CASE_SCHEMA,
        description: '用例清单的更新（探测新增的用例也登记在这里）：整合、去重、按维护性评估后保留 / 淘汰。',
      },
      drop: { type: 'array', items: { type: 'string' }, description: '要淘汰的用例 id（写清理由走 cases 里的 note 更好）。' },
      e2e: { type: 'number', description: '端到端场景全跑过之后的代码覆盖率（0.7 或 70 都认）。' },
      total: { type: 'number', description: '加上单测之后的总覆盖率（0.85 或 85 都认）。' },
      command: { type: 'string', description: '跑覆盖率的那条命令（**逐字粘贴**，含完整路径与参数）。' },
      output: { type: 'string', description: '那条命令的输出（关键几行就够，会按证据归档）。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      // 治理是**按仓库**的：仓库 = 这次调用的工作区（`cwdOf` 的判据与 bash/fs 同源，别再猜一次）。
      const repo = cwdOf(exec, undefined, deps.sessionCwd).cwd;
      const wanted = args.scenarios ?? [];
      const hasRates = args.e2e !== undefined || args.total !== undefined;
      const hasCases = Boolean(args.cases?.length) || Boolean(args.drop?.length);
      if (!wanted.length && !hasRates && !hasCases) {
        throw new Error('这次没记任何东西：给 scenarios（场景）/ cases（用例）/ drop（淘汰）/ e2e+total（覆盖率）中的至少一项。');
      }
      if (hasRates && !String(args.command ?? '').trim()) {
        throw new Error('覆盖率必须带 command：跑的是哪条命令？没有命令的覆盖率不是证据（报告里也没法复现）。');
      }
      return mutateGovernance(repo, async ({ state, bad, error }) => {
        if (bad) deps.logWarn?.('治理状态读不出来，这次按空白开始（写完会覆盖）', { repo, error });
        const current = state;
        const added: string[] = [];
        const updated: string[] = [];
        const removed: string[] = [];
        const dropped: string[] = [];
        const rejectedUnlinks: { id: string; files: string[] }[] = [];
        const retainedCases = new Set<string>();
        const diskSnapshot = wanted.some((raw) => raw.status === 'rejected')
          ? scanManagedSuite(repo).cases.map((c) => ({ ...c, ...(c.scenarioIds ? { scenarioIds: [...c.scenarioIds] } : {}) }))
          : [];
        for (const raw of wanted) {
          const name = String(raw.name ?? '').trim();
          const existing = current.scenarios.find((item) => (raw.id ? item.id === raw.id : item.name === name));
          if (existing) {
            // **被标"不需要"的场景直接删掉**（用户拍的：没必要记录）——单场景受管用例一并淘汰，共享多场景文件仅解除绑定并保留。
            if (raw.status === 'rejected') {
              const plan = applyScenarioRejection(current, existing.id, diskSnapshot, nextCaseId);
              for (const disk of diskSnapshot) {
                const nextIds = caseScenarioIds(disk).filter((id) => id !== existing.id);
                disk.scenarioId = nextIds[0];
                if (nextIds.length) disk.scenarioIds = nextIds;
                else delete disk.scenarioIds;
              }
              if (plan.unlinkFiles.length) rejectedUnlinks.push({ id: existing.id, files: plan.unlinkFiles });
              for (const retained of plan.retainedCases) retainedCases.add(retained);
              removed.push(existing.name);
              continue;
            }
            // 更新：只覆盖显式给了的字段（"只把状态改成 confirmed"不该把 steps 清空）。
            if (name) existing.name = name;
            if (Array.isArray(raw.steps) && raw.steps.length) existing.steps = raw.steps.map((step) => String(step).trim()).filter(Boolean);
            if (typeof raw.expected === 'string' && raw.expected.trim()) existing.expected = raw.expected.trim();
            if (raw.status) existing.status = raw.status;
            if (Array.isArray(raw.coveredBy)) existing.coveredBy = raw.coveredBy.map((entry) => String(entry).trim()).filter(Boolean);
            if (typeof raw.note === 'string' && raw.note.trim()) existing.note = raw.note.trim();
            existing.at = Date.now();
            updated.push(existing.name);
            continue;
          }
          if (raw.status === 'rejected') continue; // 新提的候选又被标"不需要"：不记录
          const scenario = normalizeScenario({ ...raw, at: Date.now() }, nextScenarioId()) as Scenario | undefined;
          if (!scenario) throw new Error('每条场景都要有 name（一句话说清这条业务链路）。');
          current.scenarios.push(scenario);
          added.push(scenario.name);
        }
        // 用例清单：探测新增的登记进来、治理整合（改目的 / 改代码 / 认领场景）、淘汰（文件会被删掉）。
        for (const raw of args.cases ?? []) {
          const existing = raw.id ? current.cases.find((item) => item.id === raw.id) : undefined;
          const nextCode = typeof raw.code === 'string' && raw.code.trim() ? raw.code : existing?.code ?? '';
          const nextTarget = typeof raw.target === 'string' && raw.target.trim() ? raw.target.trim() : existing?.target;
          if (nextCode.trim() && nextTarget && !isManagedCaseTarget(nextTarget)) {
            throw new Error(`用例落点越界：带 code 的受管用例只允许落在 .pro-tester/cases/ 内（收到 ${JSON.stringify(nextTarget)}）。`);
          }
          if (existing) {
            if (typeof raw.purpose === 'string' && raw.purpose.trim()) existing.purpose = raw.purpose.trim();
            if (typeof raw.code === 'string' && raw.code.trim()) existing.code = raw.code;
            if (Array.isArray(raw.scenarioIds)) {
              const ids = caseScenarioIds({
                scenarioId: typeof raw.scenarioId === 'string' ? raw.scenarioId : undefined,
                scenarioIds: raw.scenarioIds.map((entry) => String(entry)),
              });
              existing.scenarioId = ids[0];
              if (ids.length > 1) existing.scenarioIds = ids;
              else delete existing.scenarioIds;
            } else if (typeof raw.scenarioId === 'string') {
              existing.scenarioId = raw.scenarioId.trim() || undefined;
              delete existing.scenarioIds;
            }
            if (typeof raw.target === 'string' && raw.target.trim()) existing.target = raw.target.trim();
            if (typeof raw.command === 'string' && raw.command.trim()) existing.command = raw.command.trim();
            if (raw.status) existing.status = raw.status;
            if (typeof raw.note === 'string' && raw.note.trim()) existing.note = raw.note.trim();
            existing.at = Date.now();
            if (existing.status === 'dropped') dropped.push(existing.id);
            else updated.push(existing.id);
            continue;
          }
          if (raw.status === 'dropped') continue; // 淘汰一条不存在的用例：没什么可做的
          const item = normalizeCaseItem({ ...raw, at: Date.now() }, nextCaseId()) as CaseItem | undefined;
          if (!item) throw new Error('每条用例都要有 purpose（这条是干什么的）与可执行的 code。');
          current.cases.push(item);
          added.push(`用例 ${item.id}`);
        }
        // 显式淘汰：支持按 id 或 `.pro-tester/cases/...` 相对路径标记（写清理由走 cases 里的 note 更好）。
        for (const idOrPath of args.drop ?? []) {
          const item = current.cases.find((entry) => entry.id === idOrPath || entry.target === idOrPath);
          if (item) {
            if (item.status === 'dropped') continue;
            item.status = 'dropped';
            item.at = Date.now();
            dropped.push(item.id);
            continue;
          }
          if (isManagedCaseTarget(idOrPath)) {
            current.cases.push({
              id: nextCaseId(),
              kind: idOrPath.includes('/e2e/') ? 'e2e' : 'unit',
              purpose: '治理淘汰',
              code: '',
              target: idOrPath,
              status: 'dropped',
              at: Date.now(),
            });
            dropped.push(idOrPath);
          }
        }
        let measured: { e2e: number; total: number } | undefined;
        if (hasRates) {
          const e2e = normalizeRate(args.e2e ?? current.coverage?.e2e);
          const total = normalizeRate(args.total ?? current.coverage?.total);
          if (e2e === undefined || total === undefined) throw new Error('e2e / total 要是 0~1 或 0~100 的数字（例：0.72 或 72）。');
          // 覆盖率也要**在入口抹密钥**（与 `recordEvidence` 同一条纪律：它照样会进交付物）。
          const command = redactSecrets(String(args.command).trim());
          const output = clipOutput(redactSecrets(String(args.output ?? '(命令没有输出)'))).text;
          current.coverage = { e2e, total, command, output, at: Date.now() };
          measured = { e2e, total };
        }
        current.updatedAt = Date.now();
        const repoCfg = loadRepoConfig(repo);
        if (repoCfg.error) deps.logWarn?.('仓库 .pro-tester/config.json 解析失败，已忽略自定义配置', { repo, error: repoCfg.error });
        const pruned = await saveGovernance(current, repoCfg.config.testRunner);
        if (pruned.errors.length) deps.logWarn?.('治理淘汰清理部分文件失败', { repo, errors: pruned.errors });
        const prunedSet = new Set(pruned.removed);
        const keptShared = [...retainedCases].filter((path) => !prunedSet.has(path));
        const unlinkErrors: { path: string; reason: string }[] = [];
        for (const item of rejectedUnlinks) {
          const res = await unlinkScenarioFromCaseFiles(repo, item.files.filter((path) => !prunedSet.has(path)), item.id);
          unlinkErrors.push(...res.errors);
        }
        if (unlinkErrors.length) deps.logWarn?.('拒绝场景解除共享用例绑定失败', { repo, errors: unlinkErrors });
        const suite = scanManagedSuite(repo);
        const stats = scenarioStats(current, suite.cases);
        const cases = caseStats(current);
        const verdicts = governanceVerdicts(current, suite.cases);
        deps.log('测试方案治理：记录', {
          repo,
          added: added.length,
          updated: updated.length,
          dropped: dropped.length,
          pruned: pruned.removed.length,
          retained: keptShared.length,
          ...(measured ? measured : {}),
        });
        return JSON.stringify(
          {
            repo,
            scenario: { total: stats.total, confirmed: stats.confirmed, covered: stats.covered, rate: scenarioRateLabel(stats) },
            added,
            updated,
            ...(removed.length ? { removedScenarios: removed } : {}),
            cases: { total: cases.total, e2e: cases.e2e, unit: cases.unit, fresh: cases.fresh, dropped: cases.dropped },
            suite: {
              files: suite.cases.length,
              e2e: suite.e2e,
              unit: suite.unit,
              missingHeaders: suite.missingHeaders,
              missingScenarios: suite.missingScenarios ?? 0,
              invalidScenarios: suite.invalidScenarios ?? 0,
              zeroAsserts: suite.zeroAsserts,
              fragments: suite.fragments,
              overlaps: suite.overlaps.length,
              strayFiles: suite.strayFiles.length,
            },
            ...(dropped.length ? { droppedCases: dropped } : {}),
            // 第 4 条：被淘汰的受管用例文件被清掉了——删了什么必须说出来。
            ...(pruned.removed.length ? { prunedCases: pruned.removed } : {}),
            ...(keptShared.length ? { retainedCases: keptShared } : {}),
            ...(pruned.errors.length ? { pruneErrors: pruned.errors } : {}),
            ...(unlinkErrors.length ? { unlinkErrors } : {}),
            ...(measured ? { coverage: { e2e: `${Math.round(measured.e2e * 100)}%`, total: `${Math.round(measured.total * 100)}%` } } : {}),
            summary: governanceSummary(current, suite.cases),
            verdicts: { scenario: verdicts.scenario.text, e2e: verdicts.e2e.text, total: verdicts.total.text },
            gaps: stats.gaps.map((item) => item.name),
            pending: stats.pending.map((item) => item.name),
            next: stats.pending.length
              ? '先把候选场景逐条与用户确认（proposed → confirmed），再动手补覆盖。'
              : stats.gaps.length
                ? '已确认的场景还有缺口：在 .pro-tester/cases/e2e/ 补齐带 @scenario 头的端到端用例并跑通。'
                : '场景这一侧齐了：实跑覆盖率并回填 command 与 output，或发起 mode="governance" 测试套件治理统一整合。',
          },
          null,
          2,
        );
      });
    },
  });
}
