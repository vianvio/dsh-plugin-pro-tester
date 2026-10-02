/**
 * 面板的"展开一条"：一次只看一条发现，**证据优先**。
 *
 * 面板上的列表是给眼睛扫的，但排查的人要的是"这条凭什么"。所以详情把复现命令、原始输出、根因、
 * 改法、能抓住它的测试，以及**这条是怎么被判定为已验证的**（哪条证据抬上去的）放在一起。
 */
import type { Run } from './model.js';

export interface DetailOptions {
  id?: string;
}

export interface FindingDetail {
  finding: Run['findings'][number];
  evidence: Run['evidence'];
  /** 把这条发现抬到"已验证"的那些证据。空 = 它还是仅静态。 */
  supporting: Run['evidence'];
  /** 产出这条发现的探针（如果是子代理报的）。 */
  task: Run['tasks'][number] | null;
}

export interface TaskDetail {
  task: Run['tasks'][number];
  findings: Run['findings'];
  evidence: Run['evidence'];
}

export type Detail = FindingDetail | TaskDetail | null;

/** `id` 是发现 id 或任务 id；两者都认，面板不需要先告诉宿主"我要查的是哪一类"。 */
export function detailOf(run: Run, id: string, _options: DetailOptions = {}): Detail {
  if (!id) return null;
  const finding = run.findings.find((candidate) => candidate.id === id);
  if (finding) {
    const evidence = run.evidence.filter((item) => finding.evidenceIds.includes(item.id));
    return {
      finding,
      evidence,
      // "支撑证据"= 有命令且有输出的那几条。`evidenceLevelOf` 就是按这个判的，这里只是把它摊开给人看。
      supporting: evidence.filter((item) => item.command.trim().length > 0 && item.output.trim().length > 0),
      task: run.tasks.find((task) => task.id === finding.source) ?? null,
    };
  }
  const task = run.tasks.find((candidate) => candidate.id === id);
  if (task) {
    return {
      task,
      findings: run.findings.filter((candidate) => candidate.source === task.id),
      evidence: run.evidence.filter((item) => item.source === task.id),
    };
  }
  return null;
}
