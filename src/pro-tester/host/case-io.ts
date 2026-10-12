/**
 * 「跑用例」的**执行面适配器**：真正的落盘与子进程在这里。
 *
 * 为什么与用例分在两处：用例（默认落点/默认命令、判词、证据归档）住在 `dispatch/run-case.ts`
 * ——它从前长在装配层（`host/run-plan.ts`），而 host 是唯一"放什么都不会红"的目录（真发现 f_29ae1256）。
 * 架构守卫只允许 host 与 git/analysis 这些边缘层 import `node:`，dispatch 层不行，所以
 * **IO 原语留在这个边缘适配器里，由 `host/install.ts` 注入**：host 只剩装配。
 *
 * 三条经验写在实现里，别改回去：
 *
 * 1. **不能把"被信号杀掉"当成超时**。`execFile` 的 `timeout` 是 SIGTERM，而 `bash -lc` 被信号杀掉
 *    时 `code` 是 null、`killed` 为真——但"命令自己退出 124/143"和"宿主杀了它"是两回事。从前
 *    `killed/signal` 都算超时，于是任何信号退出都变成 124 + "超时"，报告里读到的是假结论。
 *    现在**只有我们自己的计时器**算超时，退出码也由我们写成 124。
 * 2. **杀要杀整组**：`bash` 只是最外层，它拉起来的 `node --test`（还有它自己的子进程）留在原地
 *    会继续占着被测仓库、继续写文件。所以子进程自成进程组（`detached`），超时对**整组**发信号。
 * 3. **没跑起来要说出来**：`spawn` 失败（cwd 不存在/没有 bash）、或 shell 自己报 126/127（不可执行/
 *    命令不存在）——这些都不是"被测代码有问题"，`started: false` 由 `outcomeOfRun` 判成 `not-run`。
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { RunCaseIo, RunCaseRunResult } from '../dispatch/run-case.js';

const MAX_BUFFER = 4 * 1024 * 1024;
/** 超时先礼后兵：SIGTERM 之后给这么久收尾，再 SIGKILL 整组。 */
const KILL_GRACE_MS = 3_000;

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

/** 对整组发信号（`detached` 之后子进程是组长，`-pid` 就是那一组）。组已经没了就忽略。 */
function signalGroup(child: { pid?: number | undefined; kill: (signal: NodeJS.Signals) => boolean }, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // 组已经退出（或者没有权限）：落到单进程那条路上再试一次，仍然失败就算了。
    }
  }
  try {
    child.kill(signal);
  } catch {
    // 进程早就没了——这正是常见情况（超时与退出同时发生）。
  }
}

/**
 * 真跑一条命令：**不抛**，`exitCode`/`output`/`timedOut`/`started` 就是结论。
 *
 * 用 `spawn` 而不是 `execFile`：后者的 `timeout` 只能杀直接子进程，也分不清"谁杀的"。
 */
function runCommand(command: string, cwd: string, timeoutMs: number): Promise<RunCaseRunResult> {
  return new Promise((settle) => {
    let output = '';
    let overflowed = false;
    let timedOut = false;
    let settled = false;
    const child = spawn('bash', ['-lc', command], { cwd, env: childEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const collect = (chunk: Buffer): void => {
      if (output.length >= MAX_BUFFER) {
        overflowed = true;
        return;
      }
      output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(child, 'SIGTERM');
      const hard = setTimeout(() => signalGroup(child, 'SIGKILL'), KILL_GRACE_MS);
      hard.unref?.();
    }, timeoutMs);

    const done = (result: RunCaseRunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle(result);
    };

    // 起不来（cwd 不在、没有 bash、权限不够）：`close` 不会来，这里必须自己收场。
    child.on('error', (error) => {
      done({ exitCode: 127, output: `${output}${output ? '\n' : ''}${error.message}`, timedOut: false, started: false });
    });
    child.on('close', (code, signal) => {
      const exitCode = timedOut ? 124 : typeof code === 'number' ? code : signal ? 1 : 1;
      const tail = output.trim();
      const note = timedOut
        ? ''
        : overflowed
          ? '\n（输出超过 4MB，后面被截断了）'
          : '';
      done({
        exitCode,
        output: `${tail || (signal ? `（被 ${signal} 结束，没有任何输出）` : '(没有输出)')}${note}`,
        timedOut,
        // shell 自己的两个约定：126 = 不可执行、127 = 命令不存在——都不是"被测代码有问题"。
        started: exitCode !== 126 && exitCode !== 127,
      });
    });
  });
}

/** 宿主注入给 `dispatch/run-case.ts` 的真实执行面。 */
export const caseIo: RunCaseIo = {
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
  run: (command: string, cwd: string, options: { timeoutMs: number }) => runCommand(command, cwd, options.timeoutMs),
};
