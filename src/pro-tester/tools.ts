/**
 * 模型能调的那几个工具。
 *
 * 分工是刻意的：
 *
 * * `tester_run` —— **触发**。开一次测试、把范围与"要验证的声称"写下来，并回一套下一步。
 * * `tester_dispatch` —— **并行**。把范围切成任务，同时放多个子代理出去（立刻返回，面板跟踪）。
 * * `tester_finding` —— **记录**。证据等级由证据本身推，模型说"我验证过了"不算。
 * * `tester_plan` —— **方案**。单测与端到端各若干条。
 * * `tester_status` —— **看**。当前状态 + 下一步该做什么。
 * * `tester_report` —— **交**。可复现 bug 列表 + 怀疑 + 方案 + 证据附录。
 *
 * 每个工具的 `description` 都是**契约的一部分**：模型只看得到它，所以"没跑过的不算发现"这句纪律
 * 必须在 description 里出现一次，而不是只写在 skill 里（skill 可能没被加载）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { renderReport, renderStatus, nextActions } from './report.js';
import { dispatch, type SubagentSeam } from './fanout.js';
import { FindingRefused, createRun, pushEvent, recordFinding } from './store.js';
import { FINDING_KINDS, SEVERITIES, describeScope, type FindingKind, type Run, type Severity } from './model.js';
import { scanRepos } from './git.js';
import { expandTargets } from './targets.js';
import type { RunStore } from './store.js';

export interface ToolDeps {
  store: RunStore;
  /** 现取：这台宿主可能没有子代理服务，也可能晚于本插件上线。 */
  subagents: () => SubagentSeam | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
}

const text = (value: string) => ({ schema: { type: 'string' as const }, render: (_args: unknown, body: string) => [{ type: 'text' as const, text: body }] });

/** 所有写操作共用的前置：拿到 run，没有就让调用方先开一个（错误信息里给出下一步）。 */
async function requireRun(store: RunStore): Promise<Run> {
  await store.load();
  const run = store.current();
  if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或让用户在右侧面板里新建）。');
  return run;
}

export function goodTesterTools(deps: ToolDeps) {
  const { store } = deps;

  const open = defineTool({
    name: 'tester_run',
    description:
      '开一次新的测试工程（或者读回当前这次）。用真实跑出来的证据找出系统真正的问题：架构问题（抽象分层错误或缺失、设计模式错误、重复代码）、实现错误、测试缺口，并给出端到端与单测方案。**纪律：没跑过的结论只能算"怀疑"，不会被记成 bug。** 开完接着用 tester_dispatch 并行派探针。',
    parameters: {
      title: { type: 'string', description: '这次测什么，一句话（例：Agent Mesh 的换模型交接链路）。不带时按 targets/description 推。' },
      description: { type: 'string', description: '一句话描述这次要测什么。**两种入口只用一种**：要么给 targets（按提交记录），要么用它（按描述）。都不给 = 你自行判断范围。' },
      targets: {
        type: 'array',
        description: '按提交记录测：从 tester_targets 里选的那几项。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            repo: { type: 'string', description: '仓库根（tester_targets 返回的 root）。' },
            kind: { type: 'string', enum: ['uncommitted', 'commit', 'branch'], description: '未提交改动 / 某次提交 / 某条分支。' },
            ref: { type: 'string', description: '提交 sha 或分支名；uncommitted 不用。' },
          },
        },
      },
      paths: { type: 'array', items: { type: 'string' }, description: '另外要看的路径（可选）。' },
      repo: { type: 'string', description: '仓库根（探针在这里跑命令）。' },
      claim: { type: 'string', description: '要验证的声称：系统**说**它做了什么（例："换了座席会把上下文交接过去"）。' },
      cwd: { type: 'string', description: '从哪个目录找仓库（默认宿主进程的工作目录）。' },
      reset: { type: 'boolean', description: '丢掉当前这次、重新开一个。不带它时只是读回当前这次。' },
    },
    output: text(''),
    isConcurrencySafe: () => true,
    async execute(args) {
      await store.load();
      const existing = store.current();
      if (existing && !args.reset) {
        // 已有 run 但没有 reset：不悄悄把它冲掉——那会让面板上的过程凭空消失。
        return JSON.stringify(
          { existing: { id: existing.id, title: existing.title, phase: existing.phase }, note: '已经有一次测试在进行。要继续它就直接用 tester_dispatch / tester_finding；要重开请带 reset: true。' },
          null,
          2,
        );
      }
      const selections = (args.targets ?? []).filter((entry) => entry?.repo && ['uncommitted', 'commit', 'branch'].includes(String(entry.kind)));
      const description = (args.description ?? '').trim();
      const mode: 'git' | 'describe' = selections.length ? 'git' : 'describe';
      const cwd = args.cwd?.trim() || process.cwd();
      // 选了提交记录就**先展开**（哪些提交、哪些文件）——范围是这次测试的凭据，
      // 展开不出来就如实写进 target.error，而不是让一次没有范围的测试看起来正常。
      const scan = selections.length ? await scanRepos({ cwd }) : null;
      const expanded = scan
        ? await expandTargets(selections.map((entry) => ({ repo: String(entry.repo), kind: entry.kind as 'uncommitted' | 'commit' | 'branch', ...(entry.ref ? { ref: String(entry.ref) } : {}) })), scan)
        : [];
      const title = args.title?.trim() || description || (selections.length ? `提交记录：${selections.length} 项` : '未命名的一次测试');
      const run = createRun(title, {
        ...(args.repo ? { repo: args.repo } : {}),
        ...(args.claim ? { claim: args.claim } : {}),
        ...(description ? { claim: args.claim ?? description } : {}),
        paths: args.paths ?? [],
        mode,
        targets: expanded,
      });
      pushEvent(
        run,
        'scout',
        mode === 'git'
          ? `从提交记录开始一次测试：${expanded.map((target) => target.label || target.name).join('；')}`
          : description
            ? `开始一次测试：${description}`
            : '开始一次测试：没有给范围，由模型自行判断',
        { mode, ...(expanded.length ? { targets: expanded.map((target) => ({ repo: target.name, kind: target.kind, files: target.files.length })) } : {}) },
      );
      store.set(run);
      await store.persist();
      deps.log('开始一次测试', { runId: run.id, title: run.title, mode, targets: expanded.length });
      return JSON.stringify(
        {
          runId: run.id,
          title: run.title,
          mode,
          scope: describeScope(run.scope),
          ...(expanded.length
            ? {
                targets: expanded.map((target) => ({
                  repo: target.name,
                  kind: target.kind,
                  ...(target.ref ? { ref: target.ref } : {}),
                  label: target.label,
                  commits: target.commits.length,
                  files: target.files.length,
                  ...(target.error ? { error: target.error } : {}),
                })),
              }
            : {}),
          next: [
            '侦察：先确认真实入口与真实数据在哪（读代码是为了决定跑什么）。',
            '分片：把范围按模块/链路切成 3–8 个能独立完成的任务。',
            '并行：用 tester_dispatch 一次把它们放出去——范围会自动带上（选中了提交记录时，探针拿到的是那些提交与文件）。',
          ],
        },
        null,
        2,
      );
    },
  });

  const targets = defineTool({
    name: 'tester_targets',
    description:
      '列出这个工作区里的仓库与可测的提交记录：每个仓库的**未提交改动**、分支、最近的提交。用它来决定"这次测哪一部分"——测的是还没提交的改动、某次提交引入的变更、还是某条分支相对基线的差异，这三者的量级与影响面完全不同。列出来之后再调 tester_run 带上 targets。',
    parameters: {
      cwd: { type: 'string', description: '从哪个目录找（默认宿主进程的工作目录；一般传当前会话的工作区）。' },
    },
    output: text(''),
    isConcurrencySafe: () => true,
    async execute(args) {
      const scan = await scanRepos({ cwd: args.cwd?.trim() || process.cwd() });
      return JSON.stringify(
        {
          cwd: scan.cwd,
          skipped: scan.skipped,
          repos: scan.repos.map((repo) => ({
            root: repo.root,
            name: repo.name,
            branch: repo.branch,
            ...(repo.error ? { error: repo.error } : {}),
            uncommitted: repo.uncommitted,
            branches: repo.branches.slice(0, 10),
            commits: repo.commits.slice(0, 15).map((commit) => ({ sha: commit.sha.slice(0, 12), subject: commit.subject, author: commit.author, date: commit.date })),
          })),
          howto: '选好后调 tester_run，targets: [{repo: "<root>", kind: "uncommitted"|"commit"|"branch", ref: "<sha 或分支名>"}]。',
        },
        null,
        2,
      );
    },
  });

  const fanOut = defineTool({
    name: 'tester_dispatch',
    description:
      '把测试任务**并行**派给多个子代理（每个子代理是全新会话，会带着证据纪律出生）。默认立刻返回、后台跑，进度与回收进来的发现实时出现在右侧面板；小批量可以传 wait:true 直接等结果。每个任务必须自成一个能跑完的范围（按模块/链路切，不要按文件均分）。子代理回来的每条发现都要有它真跑过的命令与输出，否则宿主只会记成"仅静态"。',
    parameters: {
      tasks: {
        type: 'array',
        required: true,
        description: '要并行跑的任务。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', description: '短名（面板上显示）。' },
            area: { type: 'string', description: '范围：模块/链路/接口。' },
            prompt: { type: 'string', description: '具体指令：要验什么、按什么路径跑、期望什么。' },
          },
        },
      },
      provider: { type: 'string', description: '子代理提供方，默认 spawn（干净上下文）。' },
      concurrency: { type: 'integer', description: '并发度，默认 4、上限 8。' },
      wait: { type: 'boolean', description: '等到全部结束再返回（默认 false：立刻返回，后台跑）。' },
    },
    output: text(''),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const run = await requireRun(store);
      const seam = deps.subagents();
      const result = await dispatch(
        {
          run,
          subagents: seam,
          parent: exec.agent,
          signal: exec.signal,
          persist: () => store.persist(),
          log: deps.log,
        },
        {
          tasks: (args.tasks ?? []).map((task) => ({ label: task.label ?? task.area ?? '探针', area: task.area ?? '未分类', prompt: task.prompt ?? '' })),
          ...(args.provider ? { provider: args.provider } : {}),
          ...(args.concurrency ? { concurrency: args.concurrency } : {}),
          ...(args.wait ? { wait: true } : {}),
        },
      );
      if (result.unavailable) return JSON.stringify({ unavailable: result.unavailable, next: nextActions(run) }, null, 2);
      return JSON.stringify(
        {
          provider: result.provider,
          concurrency: result.concurrency,
          started: result.started,
          ...(result.settled.length ? { settled: result.settled } : { note: '后台在跑：用 tester_status 或右侧面板看进度；回收进来的发现会自动记进这次测试。' }),
          next: nextActions(run),
        },
        null,
        2,
      );
    },
  });

  const finding = defineTool({
    name: 'tester_finding',
    description:
      '记录一条发现。**证据等级由证据本身决定**：给了跑过的命令 + 观察到的输出才算"已验证"，只读代码记成"仅静态"，报告里两者分区——把猜想当结论发出去比不写更糟。根因必须落到 文件:行 与那一句判断；没有根因的记录会被拒绝。',
    parameters: {
      title: { type: 'string', description: '哪里、什么现象（一句话）。', required: true },
      kind: { type: 'string', enum: FINDING_KINDS, description: '类别：bug / architecture（抽象分层）/ implementation / duplication（重复代码）/ test-gap / risk。', required: true },
      severity: { type: 'string', enum: SEVERITIES, description: '严重度。', required: true },
      area: { type: 'string', description: '哪一块（模块/链路）。', required: true },
      cause: { type: 'string', description: '根因：具体到 file:line 与那句判断。', required: true },
      where: { type: 'string', description: '代码位置 path:line。' },
      command: { type: 'string', description: '**真的执行过**的命令（复现用）。' },
      output: { type: 'string', description: '那条命令的**真实输出**（关键行；长了会截断）。' },
      exitCode: { type: 'integer', description: '退出码。' },
      cwd: { type: 'string', description: '从哪个目录跑的。' },
      repro: { type: 'array', items: { type: 'string' }, description: '复现步骤（按顺序）。' },
      expected: { type: 'string', description: '期望发生什么。' },
      observed: { type: 'string', description: '实际观察到什么。' },
      fix: { type: 'string', description: '怎么改。' },
      test: { type: 'string', description: '什么样的测试能抓住它（缺了这一条，改完还会回来）。' },
    },
    output: text(''),
    isConcurrencySafe: () => true,
    async execute(args) {
      const run = await requireRun(store);
      const kind = (FINDING_KINDS as readonly string[]).includes(args.kind) ? (args.kind as FindingKind) : 'risk';
      const severity = (SEVERITIES as readonly string[]).includes(args.severity) ? (args.severity as Severity) : 'minor';
      try {
        return await store.mutate((current) => {
          const { finding: recorded, duplicate } = recordFinding(current, {
            title: args.title,
            kind,
            severity,
            area: args.area,
            ...(args.where ? { where: args.where } : {}),
            ...(args.repro ? { repro: args.repro } : {}),
            ...(args.expected ? { expected: args.expected } : {}),
            ...(args.observed ? { observed: args.observed } : {}),
            cause: args.cause,
            ...(args.fix ? { fix: args.fix } : {}),
            ...(args.test ? { test: args.test } : {}),
            source: 'host',
            ...(args.command || args.output
              ? { evidence: { ...(args.command ? { command: args.command } : {}), ...(args.output ? { output: args.output } : {}), ...(args.cwd ? { cwd: args.cwd } : {}), ...(args.exitCode === undefined ? {} : { exitCode: args.exitCode }) } }
              : {}),
          });
          return JSON.stringify(
            {
              id: recorded.id,
              evidenceLevel: recorded.evidenceLevel,
              duplicate,
              note:
                recorded.evidenceLevel === 'verified'
                  ? '已记成"已验证"：报告会把它放进可复现的问题列表。'
                  : '已记成"仅静态"：缺一条真跑过的命令 + 输出。报告会把它放进"未验证的怀疑"，不是 bug 列表。',
              next: nextActions(current),
            },
            null,
            2,
          );
        });
      } catch (error) {
        if (error instanceof FindingRefused) return JSON.stringify({ refused: error.message }, null, 2);
        throw error;
      }
    },
  });

  const plan = defineTool({
    name: 'tester_plan',
    description:
      '记录测试方案（单测与端到端）。每一条都要能照着写出来：测哪条真实路径、造什么输入、断言什么。',
    parameters: {
      unit: { type: 'array', items: { type: 'string' }, description: '单元测试各条（追加）。' },
      e2e: { type: 'array', items: { type: 'string' }, description: '端到端各条（追加）。' },
      replace: { type: 'boolean', description: '整份替换而不是追加。' },
    },
    output: text(''),
    isConcurrencySafe: () => true,
    async execute(args) {
      await requireRun(store);
      return store.mutate((current) => {
        if (args.replace) current.plan = { unit: [], e2e: [] };
        for (const item of args.unit ?? []) if (item.trim()) current.plan.unit.push(item.trim());
        for (const item of args.e2e ?? []) if (item.trim()) current.plan.e2e.push(item.trim());
        pushEvent(current, 'report', `测试方案更新：单测 ${current.plan.unit.length} 条 / 端到端 ${current.plan.e2e.length} 条`);
        return JSON.stringify({ unit: current.plan.unit.length, e2e: current.plan.e2e.length, next: nextActions(current) }, null, 2);
      });
    },
  });

  const status = defineTool({
    name: 'tester_status',
    description: '看这次测试的当前状态：处在哪个阶段、探针跑到哪、有多少条已验证/仅静态、下一步该做什么。',
    parameters: {},
    output: text(''),
    isConcurrencySafe: () => true,
    async execute() {
      await store.load(true);
      return renderStatus(store.current());
    },
  });

  const report = defineTool({
    name: 'tester_report',
    description:
      '产出报告：可复现的问题（含复现命令与观察输出）、未验证的怀疑（分开列）、单测与端到端方案、过程留痕、证据附录。别人能照着复现、照着排查。',
    parameters: {},
    output: text(''),
    isConcurrencySafe: () => true,
    async execute() {
      const run = await requireRun(store);
      pushEvent(run, 'report', '生成了报告');
      await store.persist();
      return renderReport(run);
    },
  });

  return [open, targets, fanOut, finding, plan, status, report];
}
