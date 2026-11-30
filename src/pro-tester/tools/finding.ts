/**
 * `tester_finding`：**记录**。证据等级由证据本身推，模型说"我验证过了"不算。
 *
 * 参数里同时收命令与输出，是因为"复现"和"证据"是同一件事的两面：只写"这里有风险"
 * 的调用会被记成"仅静态"，并落进报告里单独那一区。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ingestFinding } from '../dispatch/absorb.js';
import { FindingRefused } from '../persistence/mutations.js';
import { isRunnable } from '../domain/case.js';
import { FINDING_KINDS, SEVERITIES, type FindingKind, type Severity } from '../domain/types.js';
import { nextActions } from '../reporting/status.js';
import { requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';
import { CASE_FIELD_DOC } from '../dispatch/schema.js';

export function findingTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_finding',
    description:
      '记录一条发现。**证据等级由证据本身决定**：给了跑过的命令 + 观察到的输出才算"已验证"，只读代码记成"仅静态"，报告里两者分区——把猜想当结论发出去比不写更糟。根因必须落到 文件:行 与那一句判断；没有根因的记录会被拒绝。**能写成可执行用例的发现要带 `case`**（代码 + 落点 + 命令）：面板上每条发现都有「跑用例」，宿主会落盘真跑、输出按证据归档——这比一句"能抓住它的测试"硬得多。',
    parameters: {
      title: { type: 'string', description: '哪里、什么现象（一句话）。', required: true },
      kind: { type: 'string', enum: FINDING_KINDS, description: '类别：bug / architecture（抽象分层）/ implementation / duplication（重复代码）/ test-gap / risk / dead-code（没人用到的代码：死代码、空转闭环、残留）。', required: true },
      severity: { type: 'string', enum: SEVERITIES, description: '严重度。', required: true },
      area: { type: 'string', description: '哪一块（模块/链路）。', required: true },
      cause: { type: 'string', description: '根因：具体到 file:line 与那句判断。', required: true },
      where: { type: 'string', description: '代码位置 path:line。' },
      command: { type: 'string', description: '**真的执行过**的命令（复现用）。' },
      output: { type: 'string', description: '那条命令的**真实输出**（关键行；长了会截断）。' },
      exitCode: { type: 'integer', description: '退出码。' },
      cwd: { type: 'string', description: '从哪个目录跑的。' },
      repro: { type: 'array', items: { type: 'string' }, description: '复现步骤（按顺序）。' },
      expected: { type: 'string', description: '期望发生什么。' },
      observed: { type: 'string', description: '实际观察到什么。' },
      fix: { type: 'string', description: '怎么改。' },
      test: { type: 'string', description: '什么样的测试能抓住它（一句话）。**能给可执行用例的就给 `case`**，别只写这句。' },
      case: {
        type: 'object',
        additionalProperties: false,
        description:
          '这条发现的**可执行用例**（强烈建议给）：跑它就能把现象再看见一次。面板上每条发现都有「跑用例」——宿主落盘真跑、输出按证据归档。断言写**正确行为**：失败 = 现象被抓住，通过 = 这条路径当前没问题。给不出用例的（纯结构判断）请在 test 里说清为什么，或给一条能跑的观察命令。',
        // 字段说明取 `CASE_FIELD_DOC`：探针的 JSON Schema 与这里逐字同源（漂了就等于两条路教模型两种写法）。
        properties: {
          code: { type: 'string', description: CASE_FIELD_DOC.code },
          target: { type: 'string', description: CASE_FIELD_DOC.target },
          command: { type: 'string', description: CASE_FIELD_DOC.command },
        },
      },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
      const run = await requireRun(store);
      const kind = (FINDING_KINDS as readonly string[]).includes(args.kind) ? (args.kind as FindingKind) : 'risk';
      const severity = (SEVERITIES as readonly string[]).includes(args.severity) ? (args.severity as Severity) : 'minor';
      try {
        return await store.mutate((current) => {
          const { finding: recorded, duplicate } = ingestFinding(
            current,
            {
              title: args.title,
              kind,
              severity,
              area: args.area,
              ...(args.where ? { where: args.where } : {}),
              ...(args.repro ? { repro: args.repro } : {}),
              ...(args.expected ? { expected: args.expected } : {}),
              ...(args.observed ? { observed: args.observed } : {}),
              cause: args.cause,
              ...(args.fix ? { fix: args.fix } : {}),
              ...(args.test ? { test: args.test } : {}),
              ...(args.case ? { case: { code: String(args.case.code ?? ''), ...(args.case.target ? { target: args.case.target } : {}), ...(args.case.command ? { command: args.case.command } : {}) } } : {}),
              source: 'host',
              ...(args.command || args.output
                ? { evidence: { ...(args.command ? { command: args.command } : {}), ...(args.output ? { output: args.output } : {}), ...(args.cwd ? { cwd: args.cwd } : {}), ...(args.exitCode === undefined ? {} : { exitCode: args.exitCode }) } }
                : {}),
            },
            { sessionId: sessionOf(exec) },
          );
          // 记下了什么也要留痕（等级由证据推，日志里能对上"它凭什么算已验证"）。
          deps.log('tester_finding：记下一条', { sessionId: sessionOf(exec), runId: current.id, findingId: recorded.id, evidenceLevel: recorded.evidenceLevel, duplicate });
          return JSON.stringify(
            {
              id: recorded.id,
              evidenceLevel: recorded.evidenceLevel,
              duplicate,
              case: isRunnable(recorded.case)
                ? '这条发现带了可执行用例：面板上点「跑用例」就能把现象再跑一次（输出归档成证据）。'
                : '这条发现没有可执行用例：面板与报告会标成「无用例」。能写成用例的请补一个（case.code）；确实写不出来的，在 test 里说清为什么。',
              note:
                recorded.evidenceLevel === 'verified'
                  ? '已记成"已验证"：报告会把它放进可复现的问题列表。'
                  : '已记成"仅静态"：缺一条真跑过的命令 + 输出。报告会把它放进"未验证的怀疑"，不是 bug 列表。',
              next: nextActions(current),
            },
            null,
            2,
          );
        });
      } catch (error) {
        if (error instanceof FindingRefused) {
          // 被宪法拒绝也要留痕：一次"发现必须写根因"的拒绝不该在插件日志里查不到（真发现 f_f2dbbd1a）。
          deps.log('tester_finding：被拒', { sessionId: sessionOf(exec), runId: run.id, reason: error.message });
          return JSON.stringify({ refused: error.message }, null, 2);
        }
        throw error;
      }
    },
  });
}
