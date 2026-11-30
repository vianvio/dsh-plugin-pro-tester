/**
 * 范围（`RunScope`）的形状：**这次测的是什么**。
 *
 * 单独成文件是因为它足够大、也足够自成一体（文件预算 500 行，但范围是一件事，值得自己一个文件）：
 * 来源两种（勾提交记录 / 一句话描述）、目标四种（未提交改动 / 某次提交 / 某条分支 / 描述式），
 * 展开成"哪些提交、哪些文件"之后就是探针真正的输入。
 *
 * 形状与它的构造、它的说法**住在一起**：`buildScope`（工具与面板共用那一份构造）、`describeScope`
 * / `describeTargets`（说成人话的那两份渲染）。从前它们在 `domain/run.ts`，而 run.ts 装的是"任务与阶段"
 * ——范围搬了家，run.ts 才装得下阶段表。
 *
 * 两种入口（工具 / 面板）写出来的形状只有一种——这就是那份定义。
 */
/**
 * 这次测的是什么。三种来源，**必须是其中一种**：
 *
 * * `git` —— 用户（或模型）从提交记录里点出来的：未提交改动 / 某次提交 / 某条分支；
 * * `describe` —— 一句话描述；描述为空就是"模型自行判断"（这时运行记录里要如实说）；
 * * `governance` —— 针对当前仓库 `.pro-tester/cases/` 测试套件与场景基线的统一治理与整合。
 */
export type RunMode = 'git' | 'describe' | 'governance';

export type TargetKind = 'uncommitted' | 'commit' | 'branch';

/** 面板/工具里一个被勾选的目标（还没展开）。 */
export interface TargetSelection {
  repo: string;
  kind: TargetKind;
  /** 提交 sha 或分支名；`uncommitted` 不用。 */
  ref?: string;
}

/** 展开后的范围：具体到哪些提交、哪些文件。探针按这个跑，不按"随便看看这个目录"。 */
export interface ScopeTarget {
  repo: string;
  name: string;
  kind: TargetKind;
  ref?: string;
  /** 一行说明（面板与报告都用它）。 */
  label: string;
  commits: { sha: string; subject: string }[];
  files: string[];
  /** 分支目标才有：相对哪条基线。 */
  base?: string;
  /** 展开失败时写这里。**失败要如实说**，不能假装范围很明确。 */
  error?: string;
}

/** 这次测试的范围。两种入口写出来的形状只有一种。 */
export interface RunScope {
  repo?: string;
  paths: string[];
  claim?: string;
  /** 这次测试是怎么起头的。 */
  mode?: RunMode;
  /** 从提交记录里选的那些目标（展开后）。 */
  targets?: ScopeTarget[];
  /**
   * 这次要跑哪些分析方向（面板多选或工具传入的意图）。**缺省 = 全部方向**——
   * 收窄必须是显式动作，而且报告会把没跑的方向标出来。
   */
  strategies?: string[];
}

/**
 * 范围的一行摘要——面板抬头、报告抬头、`tester_status` 三处共用，免得各写一遍。
 *
 * 提交记录那条路**必须**从这里说：`scope.paths` 对 git 模式通常是空的，逐字读 paths
 * 会显示"（未指定）"——用户明明勾了提交，交付物却说范围没有来源。这正是这条规则存在的理由。
 */
export function describeScope(scope: RunScope): string {
  if (scope.targets?.length) {
    // 展开失败必须说出来——只给一个 label 会让人以为范围很正常（而探针其实拿不到具体文件）。
    const parts = scope.targets.map((target) =>
      target.error ? `${target.label || `仓库 ${target.name}`}（展开失败：${target.error}）` : target.label || `仓库 ${target.name}`,
    );
    return `${parts.join('；')}${scope.paths.length ? ` · 另看 ${scope.paths.join('、')}` : ''}`;
  }
  if (scope.mode === 'governance') {
    const focus = scope.claim?.trim();
    return focus ? `测试套件治理（.pro-tester/cases/）：${focus}` : '测试套件治理（.pro-tester/cases/）';
  }
  if (scope.paths.length) return scope.paths.join(' · ');
  // 按描述那条路：描述就是范围（它比"工作区根在哪"更说明这次要干什么）；留空才是"模型自行判断"。
  if (scope.mode === 'describe') return scope.claim?.trim() || '模型自行判断';
  if (scope.repo) return `仓库 ${scope.repo}`;
  return '未指定';
}

/**
 * 开一次测试时的**范围构造**：工具与面板共用这一份。
 *
 * 为什么必须共用：这段逻辑原本在 `tools/run.ts` 与 `panel-rpc/handlers.ts` 各写一遍，很快就分叉了
 * （`claim` 一边被 description 覆盖、未知方向一边拒一边静默丢）。范围是这次测试的凭据，
 * 凭据的构造不该有两个版本。
 *
 * `repo` **总是给一个具体的根**（`repo ?? cwd`）：按描述那条路既没有 targets 也没有 paths，留空的后果是
 * `analysis/scope.ts` 解析出 0 个作用域——事实一条不采，时间线上只写一句"采集了 0 条事实"。
 */
export function buildScope(input: {
  /** 这次测试的工作区根：没给 repo/paths/targets 时，它就是"整个仓库"。 */
  cwd: string;
  targets?: ScopeTarget[];
  paths?: string[];
  repo?: string;
  claim?: string;
  mode?: RunMode;
  strategies?: string[];
}): RunScope {
  const targets = input.targets ?? [];
  const claim = input.claim?.trim();
  return {
    paths: input.paths ?? [],
    repo: input.repo?.trim() || input.cwd,
    ...(claim ? { claim } : {}),
    mode: input.mode ?? (targets.length ? 'git' : 'describe'),
    targets,
    ...(input.strategies?.length ? { strategies: input.strategies } : {}),
  };
}

/**
 * 给探针看的一句话范围描述（`scope.targets` 的展开版）。
 *
 * 这是"测试要有来源"落地的地方：探针看到的必须是**具体的提交与文件**，而不是"随便看看这个目录"。
 * 纯文本渲染，所以留在 domain——不管范围是 git 展开出来的还是别的方式得到的，这里的说法只有一份。
 */
export function describeTargets(targets: ScopeTarget[]): string {
  if (!targets.length) return '';
  return targets
    .map((target) => {
      const where = `仓库 ${target.name}（${target.repo}）`;
      if (target.error) return `${where}：${target.label} —— **展开失败：${target.error}**（先把它修好再看，别猜）`;
      const parts = [`${where}：${target.label}`];
      if (target.base) parts.push(`基线：${target.base}`);
      if (target.commits.length) parts.push(`提交：${target.commits.slice(0, 20).map((commit) => `${commit.sha.slice(0, 8)} ${commit.subject.slice(0, 50)}`).join('；')}`);
      if (target.files.length) parts.push(`改动文件：${target.files.slice(0, 40).join(', ')}${target.files.length > 40 ? ` …（共 ${target.files.length} 个）` : ''}`);
      return parts.join('\n  ');
    })
    .join('\n');
}
