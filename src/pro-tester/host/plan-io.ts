/**
 * 「跑方案」的**执行面适配器**：真正的落盘与子进程在这里。
 *
 * 为什么与用例分在两处：用例（默认落点/默认命令、超时语义、证据归档）住在 `dispatch/run-plan.ts`
 * ——它从前长在装配层（`host/run-plan.ts`），而 host 是唯一"放什么都不会红"的目录（真发现 f_29ae1256）。
 * 架构守卫只允许 host 与 git/analysis 这些边缘层 import `node:`，dispatch 层不行，所以
 * **IO 原语留在这个边缘适配器里，由 `host/install.ts` 注入**：host 只剩装配。
 */
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { RunPlanIo } from '../dispatch/run-plan.js';

const run = promisify(execFile);
const MAX_BUFFER = 4 * 1024 * 1024;

/**
 * 给子进程的环境：**剥掉 node:test 自己的那套标记**（`NODE_TEST_CONTEXT` 等）。
 *
 * 为什么必须剥：这些变量是测试运行器给"测试子进程"用的。被继承下去之后，再跑
 * `node --test <file>` 会**对失败的用例也退出 0**——于是"跑失败"被记成"通过"，
 * 正好踩在这个插件的宪法上（等级由证据推，而证据本身是假的）。真事故：写这个功能的
 * 单测时当场抓到（同一个命令在 shell 里 exit=1、在测试进程里 exit=0）。
 */
function childEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_TEST/.test(key)));
}

/** 宿主注入给 `dispatch/run-plan.ts` 的真实执行面。 */
export const planIo: RunPlanIo = {
  // 路径算术（node:path）留在这个边缘适配器里：dispatch 层不许 import `node:`。
  resolve: (repo, target) => resolve(repo, target),
  relative: (repo, file) => relative(repo, file),
  dirname: (file) => dirname(file),
  isAbsolute: (target) => isAbsolute(target),
  async mkdir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
  },
  async write(file: string, code: string): Promise<void> {
    await writeFile(file, code, 'utf8');
  },
  async run(command: string, cwd: string, options: { timeoutMs: number }): Promise<{ exitCode: number; output: string; timedOut: boolean }> {
    try {
      const { stdout, stderr } = await run('bash', ['-lc', command], { cwd, timeout: options.timeoutMs, maxBuffer: MAX_BUFFER, env: childEnv() });
      return { exitCode: 0, output: `${stdout}${stderr}`.trim() || '(没有输出)', timedOut: false };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean; signal?: string; message?: string };
      const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim();
      // `execFile` 的超时是 SIGTERM：`killed` 为真、`code` 通常是 null。退出码沿用 124（timeout(1) 的约定）。
      const timedOut = failure.killed === true || failure.signal === 'SIGTERM';
      const exitCode = typeof failure.code === 'number' ? failure.code : failure.signal ? 124 : 1;
      return { exitCode, output: output || failure.message || '(没有任何输出)', timedOut };
    }
  },
};
