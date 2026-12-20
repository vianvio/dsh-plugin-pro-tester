/**
 * `tester_run`：**触发**。开一次测试、把范围与"要验证的声称"写下来，并回一套下一步。
 *
 * 两种入口必须二选一：按提交记录（`targets`，先展开成具体提交与文件）或按描述。
 * 范围是这次测试的凭据——展开不出来就如实写进 `target.error`，而不是让一次没有范围的测试看起来正常。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeScope } from '../domain/scope.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { startRun } from '../dispatch/start-run.js';
import { expandSelectionInput } from '../git/targets.js';
import { cwdOf, requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function runTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_run',
    description:
      '开一次新的测试（或者读回当前这次）。用真实跑出来的证据找出系统真正的问题：架构问题（抽象分层错误或缺失、设计模式错误、重复代码）、实现错误、测试缺口，并给出端到端与单测方案。**纪律：没有实际执行过的结论只能算"怀疑"，不会被记成 bug。** 开完接着用 tester_dispatch 并行派探针。',
    parameters: {
      mode: { type: 'string', enum: ['git', 'describe', 'governance'], description: '测试模式：git=按提交记录、describe=按描述、governance=治理 .pro-tester/cases/ 测试套件（默认按 targets/description 推）。' },
      title: { type: 'string', description: '这次测什么，一句话（例：Agent Mesh 的换模型交接链路）。不带时按 mode/targets/description 推。' },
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
      strategies: {
        type: 'array',
        items: { type: 'string', enum: STRATEGY_IDS },
        description: '这次要执行哪些分析方向（可选；不传 = 全部）。收窄后报告会把未执行的方向标成"未执行"。',
      },
      repo: { type: 'string', description: '仓库根（探针在这里跑命令）。' },
      claim: { type: 'string', description: '要验证的声称：系统**说**它做了什么（例："换了座席会把上下文交接过去"）。' },
      cwd: { type: 'string', description: '从哪个目录找仓库（默认这次调用所属会话的工作区；只有想测别处时才显式传）。' },
      reset: { type: 'boolean', description: '丢掉当前这次、重新开一个。不带它时只是读回当前这次。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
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
      const description = (args.description ?? '').trim();
      // 默认值 = **这次调用所属会话的工作区**（`cwdOf` 里写着为什么不能是 process.cwd()）。
      // 它一路决定 scope.repo → 事实采集范围 → 探针跑命令的目录，取错了整份报告都是在别处做的。
      const { cwd, source: cwdSource } = cwdOf(exec, args.cwd, deps.sessionCwd);
      // 选了提交记录就**先展开**（哪些提交、哪些文件）——范围是这次测试的凭据，
      // 展开不出来就如实写进 target.error，而不是让一次没有范围的测试看起来正常。
      // 判据（哪些勾选合法 / 怎么展开）只有一份：`git/targets.ts` 的 `expandSelectionInput`，
      // 面板那条路调的是同一个——同一份 payload 两边必须给出同一种范围（真发现 f_bebc7cc4）。
      const expanded = await expandSelectionInput(args.targets, cwd);
      // 范围 / 标题 / 开跑事件：与面板那条入口共用同一个用例（`dispatch/start-run.ts`）——
      // 从前两边各写一份，claim 与未知方向的判据真的分叉过。
      const requestedMode = args.mode === 'git' || args.mode === 'describe' || args.mode === 'governance' ? args.mode : undefined;
      const { run } = await startRun(
        { store, log: deps.log },
        {
          cwd,
          ...(requestedMode ? { mode: requestedMode } : {}),
          sessionId: sessionOf(exec),
          targets: expanded,
          paths: args.paths ?? [],
          ...(args.title?.trim() ? { title: args.title.trim() } : {}),
          ...(description ? { description } : {}),
          ...(args.claim?.trim() ? { claim: args.claim.trim() } : {}),
          ...(args.repo ? { repo: args.repo } : {}),
          ...(args.strategies?.length ? { strategies: args.strategies } : {}),
        },
      );
      const mode = run.scope.mode;
      return JSON.stringify(
        {
          runId: run.id,
          title: run.title,
          mode,
          cwd: run.scope.repo,
          cwdSource,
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
}
