/**
 * 「跑用例」的**执行面适配器**：真正的落盘与子进程在这里（host/ 140 行上限）。
 *
 * 纪律：
 * 1. 默认用例经 `runArgv` 直接 `spawn(bin, args, { shell: false })`，杜绝命令注入；显式命令走 `bash -c`（非登录 shell）；
 * 2. 最小环境变量白名单（剥离 `NODE_TEST*` 与 `*_KEY`/`*_TOKEN`/`*_SECRET`/`DSH_*` 等宿主密钥）；
 * 3. `detached: true` 进程组超时或插件卸载（`disposeActiveCases`）时整组 SIGTERM → SIGKILL，计时器 `.unref()` 防挂死。
 */
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { RunCaseIo, RunCaseRunResult } from '../dispatch/run-case.js';

const MAX_BUFFER = 4 * 1024 * 1024;
const KILL_GRACE_MS = 3_000;
const SAFE_ENV_KEYS = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
  'TERM', 'COLORTERM', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'CI', 'SYSTEMROOT', 'COMSPEC',
]);
const SAFE_ENV_PREFIXES = ['LC_', 'NVM_', 'FNM_', 'VOLTA_', 'XDG_'];
const SECRET_ENV_RE = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|BEARER)(?:$|_)|^(?:DSH_|AWS_|OPENAI_|ANTHROPIC_|DEEPSEEK_|GITHUB_|NODE_TEST)/i;

const activeRuns = new Set<() => void>();

/** 最小安全子进程环境：仅转发运行必需变量，禁止泄漏宿主密钥与 `NODE_TEST*`。 */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || SECRET_ENV_RE.test(key)) continue;
    if (SAFE_ENV_KEYS.has(key) || SAFE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) out[key] = value;
  }
  return out;
}

function signalGroup(child: { pid?: number | undefined; kill: (signal: NodeJS.Signals) => boolean }, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (typeof pid === 'number' && pid > 0) {
    try { process.kill(-pid, signal); return; } catch { /* 进程组已退出则退回单进程信号 */ }
  }
  try { child.kill(signal); } catch { /* 进程已退出 */ }
}

/** 校验目标文件（及最近已存在的祖先目录 realpath）严格落在 `<repo>/<allowedSubdir>/` 内。 */
function assertInsideDir(repo: string, file: string, allowedSubdir: string): { ok: true } | { ok: false; reason: string } {
  try {
    const realRepo = existsSync(repo) ? realpathSync(repo) : resolve(repo);
    const allowedRoot = resolve(realRepo, allowedSubdir);
    let probe = resolve(file);
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realAncestor = existsSync(probe) ? realpathSync(probe) : probe;
    const isUnder = (root: string, candidate: string) => candidate === root || candidate.startsWith(`${root}${sep}`);
    const allowed = existsSync(allowedRoot) ? realpathSync(allowedRoot) : allowedRoot;
    if (!isUnder(realRepo, realAncestor)) {
      return { ok: false, reason: `用例落点真实目录逃逸出仓库边界（${realAncestor} 不在 ${realRepo} 内）。` };
    }
    if (existsSync(allowedRoot) && realAncestor !== realRepo && !isUnder(allowed, realAncestor)) {
      return { ok: false, reason: `用例落点符号链接逃逸出 ${allowedSubdir}/ 目录边界（${realAncestor}）。` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `校验用例落点路径失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

function spawnRun(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<RunCaseRunResult> {
  return new Promise((settle) => {
    let output = '';
    let overflowed = false;
    let timedOut = false;
    let settled = false;
    const child = spawn(bin, args, { cwd, env: childEnv(), detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const collect = (chunk: Buffer): void => {
      if (output.length >= MAX_BUFFER) { overflowed = true; return; }
      output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    const terminate = (): void => {
      signalGroup(child, 'SIGTERM');
      const hard = setTimeout(() => signalGroup(child, 'SIGKILL'), KILL_GRACE_MS);
      hard.unref?.();
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    timer.unref?.();

    const done = (result: RunCaseRunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeRuns.delete(abort);
      settle(result);
    };
    const abort = (): void => {
      terminate();
      done({ exitCode: 143, output: `${output.trim()}${output.trim() ? '\n' : ''}（插件卸载或停止，子进程组已终止）`, timedOut: false, started: true });
    };
    activeRuns.add(abort);

    child.on('error', (error) => {
      done({ exitCode: 127, output: `${output}${output ? '\n' : ''}${error.message}`, timedOut: false, started: false });
    });
    child.on('close', (code, signal) => {
      const exitCode = timedOut ? 124 : typeof code === 'number' ? code : signal ? 1 : 1;
      const tail = output.trim();
      const note = timedOut ? '' : overflowed ? '\n（输出超过 4MB，后面被截断了）' : '';
      done({
        exitCode,
        output: `${tail || (signal ? `（被 ${signal} 结束，没有任何输出）` : '(没有输出)')}${note}`,
        timedOut,
        started: exitCode !== 126 && exitCode !== 127,
      });
    });
  });
}

/** 卸载或急停时回收所有仍在跑的用例进程组并清理计时器。 */
export function disposeActiveCases(): void {
  for (const abort of [...activeRuns]) abort();
}

export const caseIo: RunCaseIo = {
  resolve: (repo, target) => resolve(repo, target),
  relative: (repo, file) => relative(repo, file),
  dirname: (file) => dirname(file),
  isAbsolute: (target) => isAbsolute(target),
  assertInsideDir,
  async mkdir(dir: string): Promise<void> { await mkdir(dir, { recursive: true }); },
  async write(file: string, code: string): Promise<void> { await writeFile(file, code, 'utf8'); },
  run: (command: string, cwd: string, options: { timeoutMs: number }) => spawnRun('bash', ['-c', command], cwd, options.timeoutMs),
  runArgv: (bin: string, args: string[], cwd: string, options: { timeoutMs: number }) =>
    spawnRun(bin === 'node' ? process.execPath : bin, args, cwd, options.timeoutMs),
};
