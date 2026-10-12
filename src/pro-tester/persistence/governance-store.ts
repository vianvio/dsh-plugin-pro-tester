/**
 * **按仓库**存的治理状态（场景 + 覆盖率 + 用例面）：`governance/<仓库 key>.json`。
 *
 * 为什么不挂在 run 上（用户拍的口径："他是针对当前仓库的检测"）：run 是**一次测试**（会话级、
 * 跑完就归档），而场景与覆盖率是**这份仓库的测试资产**——反复探测、多轮治理、换会话回来看，
 * 说的都得是同一份。挂在 run 上就会"每次开新 run 从零开始谈场景"，那正是用例越堆越乱的原因之一。
 *
 * 写盘纪律与 `RunStore` 同源（这里是它的简化版，只保留必要的那几条）：
 *
 * * **原子写**：先写临时文件再 rename，断电不会留下半截 JSON；
 * * **失败不吞**：写不下去就抛，调用方（端点）如实回报——"记了"与"没记上"必须分得清；
 * * **读坏不崩**：读不出来当成空的一份并留一行日志（治理数据坏掉不该让面板打不开）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { goodTesterHome } from './home.js';
import { EMPTY_GOVERNANCE, normalizeGovernance, type GovernanceState } from '../domain/governance.js';

/**
 * 仓库路径 → 文件名。
 *
 * 用仓库的**绝对路径**做键（同一台机上不同仓库互不干扰；`~` 下的同名目录不会撞车）：
 * `$HOME/proj/app` → `proj-app.json`（家目录本身不参与；见下）。白名单之外一律换成 `_`，拼不出怪路径。
 */
export function repoKey(repo: string): string {
  const cleaned = repo.trim().replace(/[/\\]+$/, '');
  const flat = cleaned.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '');
  return flat || 'unknown-repo';
}

/** 一份治理状态落在哪。 */
export function governancePath(repo: string): string {
  return join(goodTesterHome(), 'governance', `${repoKey(repo)}.json`);
}

/** 读一份治理状态；没有 / 读坏都给"空的一份"（`bad` 为 true 时调用方该留一行日志）。 */
export async function loadGovernance(repo: string): Promise<{ state: GovernanceState; bad: boolean }> {
  try {
    const text = await readFile(governancePath(repo), 'utf8');
    return { state: normalizeGovernance(JSON.parse(text), repo), bad: false };
  } catch (error) {
    // 文件不存在是常态（第一次治理这份仓库），不算坏。
    const missing = (error as { code?: string }).code === 'ENOENT';
    return { state: EMPTY_GOVERNANCE(repo), bad: !missing };
  }
}

/** 落盘（原子写）。**失败抛出去**：调用方要能如实说"没记上"。 */
export async function saveGovernance(state: GovernanceState): Promise<void> {
  const path = governancePath(state.repo);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}
