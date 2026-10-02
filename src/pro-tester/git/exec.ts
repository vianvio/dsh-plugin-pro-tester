/**
 * 只读 git 执行：所有扫描与展开都经过这里。
 *
 * 纪律：这里只跑**只读**命令（`rev-parse` / `status` / `branch` / `log` / `show` / `diff --name-only`），
 * 不写任何东西。探测别人的仓库时改状态是不可接受的（`git status` 会刷新索引时间戳，
 * 这是 git 自己的行为，不是我们故意写的）。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer, windowsHide: true });
  return stdout;
}

/** 跑一条只读的 git 命令。 */
export async function gitRead(root: string, args: string[]): Promise<string> {
  return git(root, args);
}

/** 把 execFile 的错误压成一行：面板与报告要的是"为什么失败"，不是一坨栈。 */
export function message(error: unknown): string {
  if (error && typeof error === 'object') {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === 'string' && stderr.trim()) return stderr.trim().split('\n')[0]!;
    const text = (error as { message?: unknown }).message;
    if (typeof text === 'string') return text.split('\n')[0]!;
  }
  return String(error);
}
