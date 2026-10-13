/**
 * 工具调用的执行上下文（`exec.agent` = 会话 id + 会话工作区）——**这一份给所有工具测试用**。
 *
 * 为什么工作区必须是临时目录：`tester_report` 会把整份报告**真写进** `<工作区>/.pro-tester/reports/`，
 * 于是"不传 cwd"的测试会把报告写进 `process.cwd()`（就是这个仓库）。所以默认给一个临时目录，
 * 谁要测某个具体目录，就把 `cwd` 传进来（`makeRepo().root` 那种）。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeParent } from './subagents.js';

export interface ExecOptions {
  /** 会话 id（日志与按会话隔离的 store 都要它）。 */
  sessionId?: string;
  /** 会话工作区（报告的落点、`cwdOf` 的判据）；不给就现开一个临时目录。 */
  cwd?: string;
}

/** 一个用完即抛的临时工作区。 */
export const tempCwd = (): string => mkdtempSync(join(tmpdir(), 'pro-tester-cwd-'));

/** 工具运行上下文：`agent` 与 `signal` 是分派与落盘真正用到的两项（父代理要"长得对"，见 `fakeParent`）。 */
export function execCtx(options: ExecOptions = {}): never {
  const cwd = options.cwd ?? tempCwd();
  return {
    agent: { ...fakeParent(), session: { id: options.sessionId ?? 'session-tools', header: { cwd, delegationDepth: 0 } } },
    signal: new AbortController().signal,
  } as never;
}
