import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_RUN } from '../../src/pro-tester/domain/run.js';
import { buildScope } from '../../src/pro-tester/domain/scope.js';
import { recordFinding } from '../../src/pro-tester/persistence/mutations.js';
import { caseIo } from '../../src/pro-tester/host/case-io.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import type { RunCaseDeps } from '../../src/pro-tester/dispatch/run-case.js';
import type { TestCase } from '../../src/pro-tester/domain/types.js';
import { scratchPath } from './scratch.js';

/**
 * 「用例」测试的公用材料：**一个真仓库、一份带用例的 run、生产的执行面 + 收日志的口**。
 *
 * 为什么抽出来：这一组用例有两面——**纯规则**（`case-domain.test.ts`：什么算能跑、跑过没有）
 * 与**真跑**（`case-run.test.ts`：真的落盘、真的 `node --test`、输出真的归档成证据）。
 * 两面读的是同一份事实（同一个落点/命令默认规则、同一个执行面），各写一份材料就会分叉
 * ——这正是这个插件在别人仓库里天天抓的那类问题。
 */
// 用例用**纯 JS**写：默认落点是 `.test.mjs`，`node --test` 自带就能跑——不要求被测仓库装 tsx。
export const PASSING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('加法', () => { assert.equal(1 + 1, 2); });\n";
// "抓住现象"的那一类：断言的是**正确行为**，所以它失败就是现象还在。
export const FAILING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('故意失败', () => { assert.equal(1 + 1, 3); });\n";
// `.ts` 目标的用例：默认命令走 `node --import tsx --test`。
export const TS_PASSING = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nconst n: number = 2;\ntest('TS 用例', () => { assert.equal(n, 2); });\n";

export interface LogLine {
  message: string;
  data?: Record<string, unknown>;
}

/** 生产的执行面 + 一个把日志收下来的口（断言"每条真跑过的命令都留了痕"）。 */
export function caseDeps(logs: LogLine[], timeoutMs?: number): RunCaseDeps {
  return {
    io: caseIo,
    log: (message, data) => {
      logs.push({ message, ...(data ? { data } : {}) });
    },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

/** 一个真仓库（只需要 package.json：node --test 不看它，但范围根要真实存在）。 */
export function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'case-run-'));
  writeFileSync(join(root, 'package.json'), '{"name":"fixture","private":true}\n');
  return root;
}

/** 把本仓的 tsx 链进临时仓库：默认命令 `node --import tsx --test` 才能在真仓库里解析到它。 */
export function linkTsx(repo: string): void {
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  symlinkSync(join(process.cwd(), 'node_modules', 'tsx'), join(repo, 'node_modules', 'tsx'));
}

export function storeWithCase(item: TestCase | undefined, repo: string): RunStore {
  const store = new RunStore(scratchPath(`case-${Math.random().toString(36).slice(2)}.json`));
  const run = EMPTY_RUN('run_case', '跑用例', buildScope({ cwd: repo, repo, claim: '跑用例' }));
  recordFinding(run, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: 'handoff.ts:120 的判断写反了',
    source: 'host',
    ...(item ? { case: item } : {}),
  });
  store.set(run);
  return store;
}
