/**
 * `tester_targets`：**看有什么可测**。列出工作区里的仓库、未提交改动、分支、历史提交。
 *
 * 它是"按提交记录测"那条路的入口：先列出来，再让用户/模型点清楚测的是哪一部分。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { scanRepos } from '../git/scan.js';
import { cwdOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function targetsTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_targets',
    description:
      '列出这个工作区里的仓库与可测的提交记录：每个仓库的**未提交改动**、分支、最近的提交。用它来决定"这次测哪一部分"——测的是还没提交的改动、某次提交引入的变更、还是某条分支相对基线的差异，这三者的量级与影响面完全不同。列出来之后再调 tester_run 带上 targets。',
    parameters: {
      cwd: { type: 'string', description: '从哪个目录找（默认这次调用所属会话的工作区；只有想找别处时才显式传）。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const { cwd, source } = cwdOf(exec, args.cwd, deps.sessionCwd);
      const scan = await scanRepos({ cwd });
      return JSON.stringify(
        {
          cwd: scan.cwd,
          // 这个目录是怎么定下来的：找错目录时，模型与用户第一眼就该看见原因（`session` = 会话工作区，
          // `process` = 没有会话工作区、回落到了宿主进程的目录——那时 `note` 会解释风险）。
          cwdSource: source,
          skipped: scan.skipped,
          ...(scan.note ? { note: scan.note } : {}),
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
}
