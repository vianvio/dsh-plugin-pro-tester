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
import { governanceSummary, governanceVerdicts, normalizeRate, normalizeScenario, scenarioRateLabel, scenarioStats, type Scenario } from '../domain/governance.js';
import { loadGovernance, saveGovernance } from '../persistence/governance-store.js';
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

export function coverageTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_coverage',
    description:
      '记录**端到端场景**与**覆盖率**（测试方案治理）。场景先只交候选（status=proposed）并在对话里与用户逐条确认——**用户确认的才算数**，确认要做的必须全覆盖；覆盖率必须带真跑过的命令与输出（e2e ≥70%、加单测 ≥85% 是硬指标）。回执给出缺口与下一步。',
    parameters: {
      scenarios: { type: 'array', items: SCENARIO_SCHEMA, description: '新增或更新场景（按 id / name 命中已有条目则更新）。' },
      e2e: { type: 'number', description: '端到端场景全跑过之后的代码覆盖率（0.7 或 70 都认）。' },
      total: { type: 'number', description: '加上单测之后的总覆盖率（0.85 或 85 都认）。' },
      command: { type: 'string', description: '跑覆盖率的那条命令（**逐字粘贴**，含完整路径与参数）。' },
      output: { type: 'string', description: '那条命令的输出（关键几行就够，会按证据归档）。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      // 治理是**按仓库**的：仓库 = 这次调用的工作区（`cwdOf` 的判据与 bash/fs 同源，别再猜一次）。
      const repo = cwdOf(exec).cwd;
      const { state, bad } = await loadGovernance(repo);
      if (bad) deps.logWarn?.('治理状态读不出来，这次按空白开始（写完会覆盖）', { repo });
      const wanted = args.scenarios ?? [];
      const hasRates = args.e2e !== undefined || args.total !== undefined;
      if (!wanted.length && !hasRates) throw new Error('这次没记任何东西：要么给 scenarios（场景），要么给 e2e/total（覆盖率）。');
      if (hasRates && !String(args.command ?? '').trim()) {
        throw new Error('覆盖率必须带 command：跑的是哪条命令？没有命令的覆盖率不是证据（报告里也没法复现）。');
      }
      {
        const current = state;
        const added: string[] = [];
        const updated: string[] = [];
        for (const raw of wanted) {
          const name = String(raw.name ?? '').trim();
          const existing = current.scenarios.find((item) => (raw.id ? item.id === raw.id : item.name === name));
          if (existing) {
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
          const scenario = normalizeScenario({ ...raw, at: Date.now() }, nextScenarioId()) as Scenario | undefined;
          if (!scenario) throw new Error('每条场景都要有 name（一句话说清这条业务链路）。');
          current.scenarios.push(scenario);
          added.push(scenario.name);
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
        await saveGovernance(current);
        const stats = scenarioStats(current);
        const verdicts = governanceVerdicts(current);
        deps.log('测试方案治理：记录', { repo, added: added.length, updated: updated.length, ...(measured ? measured : {}) });
        return JSON.stringify(
          {
            repo,
            scenario: { total: stats.total, confirmed: stats.confirmed, covered: stats.covered, rate: scenarioRateLabel(stats) },
            added,
            updated,
            ...(measured ? { coverage: { e2e: `${Math.round(measured.e2e * 100)}%`, total: `${Math.round(measured.total * 100)}%` } } : {}),
            summary: governanceSummary(current),
            verdicts: { scenario: verdicts.scenario.text, e2e: verdicts.e2e.text, total: verdicts.total.text },
            gaps: stats.gaps.map((item) => item.name),
            pending: stats.pending.map((item) => item.name),
            next: stats.pending.length
              ? '先把候选场景逐条与用户确认（proposed → confirmed），再动手补覆盖。'
              : stats.gaps.length
                ? '已确认的场景还有缺口：给每条补一个能跑的端到端用例，跑过之后把结论写进 coveredBy。'
                : '场景这一侧齐了：量覆盖率（真跑命令），把 command 与 output 一起交回来。',
          },
          null,
          2,
        );
      }
    },
  });
}
