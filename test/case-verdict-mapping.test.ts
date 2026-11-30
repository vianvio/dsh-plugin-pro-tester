/**
 * 判词的**三档**：超时 / 没跑起来 / 抓住现象——真跑出来的结论，不许被谁改写。
 *
 * 真发现的来历（f_d5416210 / f_00086d45 / f_67669939）：从前"跑用例"这条路上有三处各判一次——
 * 退出码映射、超时识别、等级升级。于是同一件事在不同地方说成不同的话：
 *
 * * 被信号结束的用例（`code` 是 null）一律记成"超时 exit 124"，几毫秒就结束的用例被写成"超时"；
 * * **命令不存在**（shell 的 127）走静默 catch，落成 exitCode 非零 → 被当成"现象被抓住"，
 *   发现还从"仅静态"升成"已验证"——一条根本没跑起来的用例变成了证据；
 * * 超时那一档上，"抓住现象"的判据与 `outcome` 分叉（时间线说超时、报告说抓住）。
 *
 * 现在判据只有一份（`domain/case.ts` 的 `outcomeOfRun`），这一组从两头钉：纯映射表 + 真跑。
 * 「判词的词面只有一份」钉在 `case-verdict-single-source.test.ts`。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

import { caseOutcomeOf, outcomeOfRun } from '../src/pro-tester/domain/case.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { caseDeps, makeRepo, storeWithCase, type LogLine } from './helpers/case-fixture.js';

test('映射表：没跑起来 > 超时 > 失败/通过，顺序不能反', () => {
  // 命令不存在 / 不可执行（shell 自己的约定）：**不是**"被测代码有问题"。
  assert.equal(outcomeOfRun({ exitCode: 127, started: false }), 'not-run', '127 = 命令不存在');
  assert.equal(outcomeOfRun({ exitCode: 126 }), 'not-run', '126 = 不可执行');
  // 超时：宿主杀的，或 shell 的 124。
  assert.equal(outcomeOfRun({ exitCode: 124, timedOut: true }), 'timeout');
  assert.equal(outcomeOfRun({ exitCode: 124 }), 'timeout', '老数据只有 124：也得认出来');
  // 剩下才是断言的结果。
  assert.equal(outcomeOfRun({ exitCode: 1 }), 'caught');
  assert.equal(outcomeOfRun({ exitCode: 0 }), 'passed');

  // 老数据（没有 outcome 字段）按同一份判据补推——"超时被记成失败"这种老账不许在新代码里重演。
  assert.equal(caseOutcomeOf({ exitCode: 124 }), 'timeout');
  assert.equal(caseOutcomeOf({ exitCode: 1 }), 'caught');
  assert.equal(caseOutcomeOf({ exitCode: 1, outcome: 'not-run' }), 'not-run', '写进 outcome 的说了算');
  assert.equal(caseOutcomeOf(undefined), undefined);
});

test('真跑：命令不存在 = 没跑起来，**不许**升级成"已验证"，也不许留下证据之外的暗示', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: 'import test from "node:test";', command: 'definitely-not-a-command-xyz' }, repo);
  const run = store.current()!;
  const logs: LogLine[] = [];

  const result = await runFindingCase(store, run.id, run.findings[0]!.id, caseDeps(logs));
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.exitCode, 127, 'shell 找不到命令就退 127');
  assert.equal(result.outcome, 'not-run', '这一条不构成任何证据');
  assert.equal(result.reproduced, false, '没跑起来当然不算"现象被抓住"');

  const after = store.current()!.findings[0]!;
  assert.equal(caseOutcomeOf(after.case!.run), 'not-run', '落盘的结论也是"没跑起来"');
  assert.equal(after.evidenceLevel, 'static', '等级不许升：用例根本没跑起来');
});

test('真跑：超时是**有名字的结局**（exit 124），不是"失败"', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: 'while (true) {}' }, repo);
  const run = store.current()!;
  const logs: LogLine[] = [];

  const result = await runFindingCase(store, run.id, run.findings[0]!.id, caseDeps(logs, 800));
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.outcome, 'timeout', '宿主自己杀的 = 超时');
  assert.equal(result.exitCode, 124, '超时一律写 124（其余口径别处都读它）');
  assert.equal(result.reproduced, false, '超时没给出结论，不算抓住现象');
  const archived = store.current()!.evidence[0]!;
  assert.equal(archived.exitCode, 124);
  assert.match(archived.output, /超时/, '证据里要写明"这是超时被终止前的输出"');
  assert.equal(existsSync(`${repo}/.pro-tester/tmp/${run.id}/${run.findings[0]!.id}.test.mjs`), true, '用例本身照旧落在仓库 tmp 目录里（能重跑）');
  assert.deepEqual(logs.filter((line) => /结束/.test(line.message)).map((line) => line.data?.outcome), ['timeout'], '结束那一行也写同一个判词');
});
