/**
 * **重复用例候选**：同一件事被两份（甚至多份）测试盯着——治理要解决的正是这一条。
 *
 * 为什么必须机械化：探测阶段是**不断新增用例**的，所以"两份测试说同一件事"不是偶发失误，是**必然产物**
 * （每次探测都为"这条发现"写一段复现用例，而它盯的模块往往已经有人盯了）。靠人读 84 个文件发现重复不可行，
 * 所以这里只用两个**机械信号**，宁可漏报也不误报：
 *
 * 1. **同一个被盯的源码模块**：从测试文件里取它 import 的 `src/...`（探针与治理都在这个仓库里跑，
 *    模块路径是稳定的锚点）。两条用例盯同一个模块 = 至少值得看一眼；
 * 2. **标题撞车**：`test('...')` 的标题在规范化（去标点/空白/大小写）之后完全相同。
 *
 * 判据只管"候选"：**"要不要合"是人/模型的决定**（e2e 走主路径 + 单测补分支，两份都留是合理的），
 * 所以输出里带 `why`（凭什么说像重复），处置结果记在治理清单的 `status` 与 `note` 里。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CaseItem } from '../domain/governance-cases.js';

/** 一条用例的机械画像（扫描时算一次，判据只读它）。 */
export interface CaseProfile {
  id: string;
  target: string;
  /** 它 import 的被测源码模块（`src/...`；去重排序）。 */
  modules: string[];
  /** 它的 `test('...')` 标题（规范化后的原文）。 */
  titles: string[];
}

export interface OverlapGroup {
  /** 凭什么说这几条像重复。 */
  why: string;
  /** 共有的锚点（模块路径或标题）。 */
  anchor: string;
  /** 这一组的用例 id（按清单顺序）。 */
  caseIds: string[];
  /** 建议的处置方向（不是决定）。 */
  suggestion: string;
}

const normalize = (text: string): string => text.replace(/[\s，。、：；！？"'`（）()【】\[\]—…·,.:;!?-]/g, '').toLowerCase();

/** 扫一份测试文件的画像；读不动就返回空画像（缺一份不该让整次扫描失败）。 */
export function profileCase(caseItem: Pick<CaseItem, 'id' | 'target' | 'code'>, repo: string): CaseProfile {
  const text = (() => {
    if (caseItem.code?.trim()) return caseItem.code; // 治理新增的：代码在清单里
    try {
      return readFileSync(join(repo, caseItem.target ?? ''), 'utf8');
    } catch {
      return '';
    }
  })();
  const modules = [...new Set([...text.matchAll(/from\s+'([^']*\/src\/[^']+)'/g)].map((m) => m[1]!.replace(/^.*?(?=src\/)/, '')))].sort();
  // **只认顶格的 `test(`**：夹具/模板字符串里也会出现 `test('x'…)`（真踩过：'x'、'加法' 被当成撞车），
  // 而真正的用例调用在这些文件里都是行首（0 缩进）写的。
  const titles = [...text.matchAll(/^test\(\s*'([^']+)'/gm)].map((m) => normalize(m[1]!));
  return { id: caseItem.id, target: caseItem.target ?? '', modules, titles };
}

/**
 * 找重复候选：**同模块** ≥2 条，或**标题撞车** ≥2 条。
 *
 * 只报"两条以上"的组；标题完全相同的组一定报（那是硬撞车），同模块的组按"共有人数"排序（先看最挤的）。
 */
export function overlapGroups(profiles: readonly CaseProfile[]): OverlapGroup[] {
  const groups: OverlapGroup[] = [];
  // 0) 清单自己的重复：同一个落点被登记了两次（真踩过：注册脚本与手写清单各记了一份）。
  const byTarget = new Map<string, string[]>();
  for (const profile of profiles) byTarget.set(profile.target, [...(byTarget.get(profile.target) ?? []), profile.id]);
  for (const [target, ids] of byTarget) {
    if (ids.length < 2) continue;
    groups.push({
      why: '同一份测试文件在清单里登记了两次',
      anchor: target,
      caseIds: ids,
      suggestion: '合并成一条（留 id 更贴切的那个），另一条淘汰——清单自己重复，后面的判断都会跟着重。',
    });
  }
  const byModule = new Map<string, string[]>();
  const byTitle = new Map<string, string[]>();
  for (const profile of profiles) {
    for (const module of profile.modules) byModule.set(module, [...(byModule.get(module) ?? []), profile.id]);
    for (const title of profile.titles) byTitle.set(title, [...(byTitle.get(title) ?? []), profile.id]);
  }
  for (const [title, ids] of byTitle) {
    if (ids.length < 2) continue;
    groups.push({
      why: '标题完全撞车（规范化之后逐字相同）',
      anchor: title,
      caseIds: ids,
      suggestion: '两份几乎肯定在说同一件事：留覆盖面更广的那一份（或把独有的断言并过去），另一份淘汰；**合完必须复跑**，覆盖不许掉。',
    });
  }
  /**
   * 同模块信号要排除**管道模块**：`mutations.js` / `run.js` / `router.js` 这类几乎每个用例都会 import，
   * 按"共享即重复"报出来是一大片噪声（实测一条就 39 个文件）。判据：**只有当盯这个模块的用例数
   * 明显少于总数时**（≤15%，且不超过 3 条）才算"窄锚点"，值得人看一眼。
   */
  /**
   * 同模块信号用**集合相似度**而不是"共享任意一个模块"：一个测试文件通常 import 四五个模块，
   * "共享一个"几乎必然成立（实测报出 50 组，全是噪声）。判据改成：
   * 先把**基础设施模块**（超过 1/4 的用例都碰的那些）从每条用例的集合里剔掉，再算两两 Jaccard ≥ 0.5
   * ——"盯的是同一批东西"才值得人看一眼。
   */
  const infra = new Set([...byModule].filter(([, ids]) => ids.length / Math.max(1, profiles.length) > 0.25).map(([module]) => module));
  const focused = profiles.map((profile) => ({ id: profile.id, modules: new Set(profile.modules.filter((module) => !infra.has(module))) }));
  for (let i = 0; i < focused.length; i += 1) {
    for (let j = i + 1; j < focused.length; j += 1) {
      const left = focused[i]!;
      const right = focused[j]!;
      if (!left.modules.size || !right.modules.size) continue;
      const shared = [...left.modules].filter((module) => right.modules.has(module));
      const union = new Set([...left.modules, ...right.modules]).size;
      const similarity = shared.length / union;
      // 门槛刻意高（相似度 ≥70%、至少 2 个共有模块、合集不超过 6 个）：这份输出是**阅读清单**，
      // 不是判决——宁可少报几条让人真去看，也不要一次列 50 组把人淹掉（实测 50% 门槛就是那个下场）。
      if (similarity < 0.7 || shared.length < 2 || union > 6) continue;
      groups.push({
        why: `盯的是同一批模块（相似度 ${Math.round(similarity * 100)}%，共有 ${shared.slice(0, 3).join('、')}）`,
        anchor: shared.slice(0, 3).join('、'),
        caseIds: [left.id, right.id],
        suggestion: '先看它们测的是不是同一批分支：重复的并成一份；确实一份走主路径、一份补分支的，把"为什么两份都要"写进 note 保留。',
      });
    }
  }
  return groups;
}

/** 扫整个清单，给出重复候选（`repo` 用来读既有测试文件）。 */
export function scanCaseOverlaps(repo: string, cases: readonly CaseItem[]): OverlapGroup[] {
  return overlapGroups(cases.map((item) => profileCase(item, repo)));
}
