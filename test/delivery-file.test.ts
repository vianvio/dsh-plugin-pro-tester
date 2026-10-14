/**
 * **交付文件**这条路的回归用例（真事故，2026-10-14）。
 *
 * 现场：一个探针跑了 55 步 / 83 条命令，把结果写进 `.pro-tester/results/<run>/probe-2.json`、
 * `validate.mjs` 跑到 `OK`（exit 0）、8 条 `case.code` 逐条真跑过。然后它把那份 32 KB 的 JSON
 * **重新打成一次 `structured_output` 参数**，在第 12842 个字符处一处转义写错：
 *
 * ```
 * DeepSeek Messages stream: tool input is invalid JSON     ← 工具调用根本没成立
 * ```
 *
 * 宿主既拿不到 `structured`、也拿不到文本 → 整轮 8 分钟白跑，而盘上那份好文件没人读。
 *
 * 所以这一组钉的是**优先级**：交付文件在，就必须从它那里回收——哪怕参数一个字都没交回。
 * 另外几条是它的边界：路径不接受"它说是就是"、陈旧文件不算这次的结果、声明的那条路径要落在
 * 这次 run 的目录里。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { isDeliverablePath } from '../src/pro-tester/analysis/result-path.js';
import { readResultFileNow } from '../src/pro-tester/analysis/result-file-io.js';
import { contractCheckRecipe } from '../src/pro-tester/method/contract-check.js';
import { draftPathFor } from '../src/pro-tester/dispatch/self-check.js';
import type { Run } from '../src/pro-tester/domain/types.js';
import { scratchPath } from './helpers/scratch.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { fakeParent } from './helpers/subagents.js';

const REPO = scratchPath('delivery-repo');
const MALFORMED = 'DeepSeek Messages stream: tool input is invalid JSON';
const PAYLOAD = {
  summary: '结果只写在文件里',
  commandsRun: [{ command: 'node --test .pro-tester/f_demo.test.mjs', exitCode: 1, output: 'AssertionError: 少了一层判断' }],
  findings: [
    { title: '交付：这条发现只存在于文件里', kind: 'bug', severity: 'major', area: 'delivery', where: 'src/a.ts:12', cause: '参数里那份 JSON 没成立，正文一直在盘上', evidenceIndex: 0 },
  ],
};

/** 提示词里那条交付路径（探针拿到的就是它）。 */
function resultPathOfPrompt(prompt: string): string {
  const match = /`([^`]*\.pro-tester\/results\/[^`]*\.json)`/.exec(prompt);
  assert.ok(match, `提示词里必须有交付路径，实际开头：${prompt.slice(0, 200)}`);
  return match[1]!;
}

/** 宿主侧读盘面（与 `host/result-file.ts` 同一形状：相对路径按本次 run 的仓库算）。 */
const readResultFile = async (_run: unknown, input: { path: string; since: number }) => readResultFileNow(input, [REPO]);

/**
 * 跑一次分派。`onStart` 在子代理"开始跑"那一刻执行——真时序里探针就是在那之后写文件的
 * （先写文件、再自己校、最后才交回），所以这里用它来落盘。
 */
async function dispatchProbe(input: { before?: (run: Run) => void; onStart?: (path: string) => void; structured?: unknown; diagnostic?: string } = {}) {
  const run = createRun('交付文件', { paths: ['src'], repo: REPO });
  // `before` 在分派之前跑：这时任务还没建，但交付路径只由 run/任务序号决定，所以能先算出来——
  // "上一轮留下的陈旧文件"就是这么造的（真时序里那个文件比这次 run 还早）。
  input.before?.(run);
  const prompts: string[] = [];
  const seam = {
    list: () => ['spawn'],
    start: async (_provider: string, request: { prompt: { text: string }[] }) => {
      const text = request.prompt[0]!.text;
      prompts.push(text);
      input.onStart?.(resultPathOfPrompt(text));
      return {
        id: 'child-delivery',
        result: Promise.resolve({ ...(input.structured === undefined ? {} : { structured: input.structured }), ...(input.diagnostic ? { diagnostic: input.diagnostic } : {}), stopReason: input.structured === undefined ? 'error' : 'completed' }),
        dispose: async () => undefined,
      };
    },
  };
  const result = await dispatch(
    dispatchDeps(run, { subagents: seam as never, parent: fakeParent(), contractRecipe: (recipe) => contractCheckRecipe(recipe), readResultFile }),
    { strategies: ['architecture'], wait: true },
  );
  return { run, result, prompt: prompts[0]!, task: run.tasks[0]! };
}

test('MALFORMED_RESPONSE（参数一个字都没成立）：盘上有结果文件 → 必须按它回收，不许记 failed', async () => {
  const outcome = await dispatchProbe({
    // 探针在跑的过程中把结果写进交付路径（它自己校过的那一份）。
    onStart: (path) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(PAYLOAD, null, 2));
    },
    // 真驱动的形状：整条流以错误结束，`structured` 与文本都没有。
    diagnostic: MALFORMED,
  });

  assert.equal(outcome.result.settled[0]?.state, 'ok', `交付文件在，就该按它回收（实际 ${outcome.task.state}：${outcome.task.error ?? ''}）`);
  assert.equal(outcome.task.findingIds.length, 1, '发现要真的进 run');
  assert.equal(outcome.task.commandsRun, 1, '命令条数从文件里那份算');
  assert.equal(outcome.run.findings[0]?.evidenceLevel, 'verified', '等级照旧由证据推（不是"从文件里读的"就升一级）');
  assert.ok(
    outcome.run.events.some((event) => event.message.includes('结果是从交付文件里读的')),
    `交付方式要留痕，实际事件：${outcome.run.events.map((event) => event.message).join(' | ')}`,
  );
});

test('文件路径不接受"它说是就是"：落不到这次 run 的目录里 → 声明被忽略，走参数那份', async () => {
  const stray = scratchPath('stray-result.json');
  writeFileSync(stray, JSON.stringify({ ...PAYLOAD, summary: '这条来自别的路径，不该被采纳' }));
  const outcome = await dispatchProbe({
    structured: { summary: '来自参数的那份', commandsRun: [], findings: [], resultFile: stray },
  });
  assert.equal(outcome.task.state, 'ok', '参数里那份合法，照它回收');
  assert.equal(outcome.task.summary, '来自参数的那份', '声明的那条路径必须被忽略（读盘不接受"它说是就是"）');
});

test('陈旧的交付文件不算这次的结果：只有它时如实记 failed，并把 stale 写进原因', async () => {
  const outcome = await dispatchProbe({
    // 先按判据算出这次该写哪，再把它做成"上一轮留下的"（比任务开跑还早一小时）。
    // 探针这次一个字都没写——盘上那份是旧的，不能顶成这次的结果。
    before: (run) => {
      // 路径判据只有一份（`draftPathFor`）：`fillProbeSelfChecks` 给第一个探针的就是它。
      const path = draftPathFor(run, 'probe-1');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(PAYLOAD));
      const old = Date.now() / 1000 - 3600;
      utimesSync(path, old, old);
    },
    diagnostic: 'boom',
  });
  assert.equal(outcome.result.settled[0]?.state, 'failed', '陈旧文件不能顶成这次的结果');
  assert.match(String(outcome.task.error), /：stale ——/, `失败原因要写清是哪一种没读到：${outcome.task.error}`);
  assert.match(String(outcome.task.error), /交付文件也没读到/, '原因里要指明是交付文件那条路失败');
});

test('交付路径判据：只认本次 run 的交付目录（别的 run / 别的目录 / 没给都不认）', () => {
  assert.equal(isDeliverablePath('run_abc', '.pro-tester/results/run_abc/probe-1.json'), true);
  assert.equal(isDeliverablePath('run_abc', `${REPO}/.pro-tester/results/run_abc/probe-9.json`), true);
  assert.equal(isDeliverablePath('run_abc', '.pro-tester/results/run_other/probe-1.json'), false);
  assert.equal(isDeliverablePath('run_abc', '/etc/passwd'), false);
  assert.equal(isDeliverablePath('run_abc', undefined), false);
});

test('读盘面：文件不在就是 missing，不是"读到了空东西"', async () => {
  const outcome = await readResultFileNow({ path: scratchPath('nope.json'), since: 0 }, [REPO]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false ? outcome.reason : '', 'missing');
  void readFileSync;
});
