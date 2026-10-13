/**
 * **报告是交付物，不是对话内容**（用户拍的口径，起因是真事故）。
 *
 * 从前 `tester_report` 把整份 Markdown 当返回值交给模型，于是"所有诊断出的问题"原样进了对话：
 * 一份 run 落盘约 82KB、渲染出来三万多个 token，一次就把上下文吃干、后面的对话被截断。
 * 现在整份报告写进**文件**（`<范围根>/.pro-tester/reports/<run id>.md`），进对话的只有回执 + 路径。
 *
 * 这里钉四层：
 *
 * 1. **落点判据**（`domain/report-file.ts`：范围根优先、按 run id 留历史、run id 过白名单）；
 * 2. **真 IO**（`host/report-io.ts`：真写盘、真建目录、显示路径、内容没变就不重写）；
 * 3. **工具回执**（`tester_report` 只回路径与量级，**不回执任何一条发现的标题**）；
 * 4. **面板那条路**（「复制报告」顺带落盘；落盘失败不影响复制，但要如实说）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { scratchPath } from './helpers/scratch.js';
import { execCtx } from './helpers/exec-ctx.js';
import { reportFileIo } from './helpers/report-io.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { deliverReport } from '../src/pro-tester/dispatch/deliver-report.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { reportDirOf, displayPathOf } from '../src/pro-tester/host/report-io.js';
import { REPORT_DIR, reportPathOf } from '../src/pro-tester/domain/report-file.js';
import { testWebRecipe } from './helpers/web-recipe.js';

function harness() {
  const store = new RunStore(scratchPath(`report-${Math.random().toString(36).slice(2)}.json`));
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => undefined,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: (message, data) => logs.push({ message, ...(data ? { data } : {}) }),
    }).map((tool) => [tool.name, tool]),
  );
  const call = async (name: string, args: unknown = {}): Promise<string> => String(await tools.get(name)!.execute(args, execCtx()));
  return { store, call, logs };
}

test('落点判据：范围根优先、按 run id 留历史、run id 过白名单（路径不许由数据决定去哪）', () => {
  assert.equal(reportPathOf('/repo/app', 'r_abc123'), '/repo/app/.pro-tester/reports/r_abc123.md');
  assert.equal(reportPathOf('/repo/app/', 'r_abc123'), '/repo/app/.pro-tester/reports/r_abc123.md', '尾斜杠不该拼出双斜杠');
  assert.equal(reportPathOf(undefined, 'r_abc123'), `${REPORT_DIR}/r_abc123.md`, '没记下范围根：相对工作区（由 IO 那层 resolve）');
  assert.equal(reportPathOf('.', 'r_abc123'), `${REPORT_DIR}/r_abc123.md`);
  assert.equal(reportPathOf('/repo/app', '../etc/passwd'), '/repo/app/.pro-tester/reports/.._etc_passwd.md', 'run id 里的路径分隔符与 .. 被替换掉');
  // 报告落在**范围根**（跟着被测仓库走），没记下来才退回会话工作区。
  assert.equal(reportDirOf({ scope: { repo: '/repo/app' } } as never, '/session/cwd'), '/repo/app');
  assert.equal(reportDirOf({ scope: {} } as never, '/session/cwd'), '/session/cwd');
  // 显示路径 = 绝对路径（只有一种写法）：曾经"在工作区里就相对"，于是回执给相对、工单正文给绝对，两处对不上。
  assert.equal(displayPathOf('/session/cwd/.pro-tester/reports/r.md', '/session/cwd'), '/session/cwd/.pro-tester/reports/r.md');
  assert.equal(displayPathOf('/other/.pro-tester/reports/r.md', '/session/cwd'), '/other/.pro-tester/reports/r.md');

  // **相对范围根按这次调用的工作区解释**。它从前按宿主进程目录解释：`tester_run({cwd:'.'})` 于是把报告
  // 写进 `~/.dsh/profiles/<profile>/.pro-tester/`（desktop 架构下那是 App 自己的目录，不是被测仓库，真发现）。
  assert.equal(reportDirOf({ scope: { repo: '.' } } as never, '/session/cwd'), '/session/cwd', '`.` 是"没记下来"，不是宿主当前目录');
  assert.equal(reportDirOf({ scope: { repo: 'packages/app' } } as never, '/session/cwd'), '/session/cwd/packages/app', '相对路径相对会话工作区');
  assert.equal(reportDirOf({ scope: { repo: '/abs/repo' } } as never, '/session/cwd'), '/abs/repo', '绝对路径原样用');
});

test('落点只能是**真实存在的目录**：范围根不存在 / 是个文件时如实拒绝，且不凭空建目录链', async () => {
  // 真发现：`scope.repo` 是外部数据（模型的工具参数、面板上送的 body.cwd），把任意字符串当落点会顺着它
  // `mkdir -p` 出一整条不存在的目录链、把报告写到工作区外（`..`、`/etc` 形状全都照收）。
  // 交付物落在用户打不开的地方，比落不下来更糟——用户按路径去打开，什么都没有。
  const base = mkdtempSync(join(tmpdir(), 'report-guard-'));
  const workspace = join(base, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const at = (repo: string) => ({ id: 'r_guard', scope: { repo }, findings: [], tasks: [], evidence: [], plan: { unit: [], e2e: [] }, events: [] }) as never;

  const missing = join(base, 'no-such-root');
  await assert.rejects(() => reportFileIo.write({ run: at(missing), markdown: '# x\n', cwd: workspace }), /范围根不存在/);
  assert.equal(existsSync(missing), false, '拒绝之后**不许留下建了一半的目录**');

  const asFile = join(base, 'a-file');
  writeFileSync(asFile, 'x');
  await assert.rejects(() => reportFileIo.write({ run: at(asFile), markdown: '# x\n', cwd: workspace }), /不是目录/);

  // 对照组：相对范围根（`.`）落在工作区里，读得回来。
  const ok = await reportFileIo.write({ run: at('.'), markdown: '# 报告\n', cwd: workspace });
  assert.equal(ok.path, join(workspace, REPORT_DIR, 'r_guard.md'));
  assert.equal(await reportFileIo.read({ run: at('.'), cwd: workspace }), '# 报告\n');
});

test('真 IO：报告真写进那个文件；内容一字不差时不重写（反复点「复制报告」不该反复写盘）', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'report-repo-'));
  const run = { id: 'r_io1', scope: { repo }, findings: [], tasks: [], evidence: [], plan: { unit: [], e2e: [] }, events: [] } as never;

  const first = await reportFileIo.write({ run, markdown: '# 报告\n', cwd: repo });
  assert.equal(first.path, join(repo, REPORT_DIR, 'r_io1.md'));
  assert.equal(first.display, first.path, '回执/工单里给的**一律是绝对路径**：消费者在别的 cwd 下干活，相对路径打不开');
  assert.equal(first.replaced, false);
  assert.equal(first.unchanged, false);
  assert.equal(readFileSync(first.path, 'utf8'), '# 报告\n', '文件里必须是报告正文本身');

  const again = await reportFileIo.write({ run, markdown: '# 报告\n', cwd: repo, previous: await reportFileIo.read({ run, cwd: repo }) });
  assert.equal(again.unchanged, true, '一模一样就不重写');
  assert.equal(again.replaced, false);

  const updated = await reportFileIo.write({ run, markdown: '# 报告（改了）\n', cwd: repo, previous: await reportFileIo.read({ run, cwd: repo }) });
  assert.equal(updated.unchanged, false);
  assert.equal(updated.replaced, true, '换了一版：如实说覆盖了上一版');
  assert.equal(readFileSync(updated.path, 'utf8'), '# 报告（改了）\n');

  assert.equal(await reportFileIo.read({ run: { ...(run as object), id: 'r_none' } as never, cwd: repo }), undefined, '还没有那份文件 → undefined（这是"要不要写"的判据，不是结论）');
});

test('写不进去就如实抛（附路径与原因）：绝不回一句"已生成"而盘上什么都没有', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'report-bad-'));
  const blocker = join(dir, 'not-a-dir');
  writeFileSync(blocker, 'x'); // 父路径是普通文件：在它下面建目录必然失败
  const run = { id: 'r_bad', scope: { repo: join(blocker, 'repo') }, findings: [], tasks: [], evidence: [], plan: { unit: [], e2e: [] }, events: [] } as never;
  await assert.rejects(() => reportFileIo.write({ run, markdown: '# x\n', cwd: dir }), /报告没能落盘[\s\S]*报告没能落盘|报告没能落盘/);
  await assert.rejects(() => reportFileIo.write({ run, markdown: '# x\n', cwd: dir }), /\.pro-tester\/reports\/r_bad\.md|not-a-dir/);
});

test('tester_report：回执只给路径与量级，报告正文落进文件；阶段推到 done，落点记在 run 上', async () => {
  const { store, call } = harness();
  await call('tester_run', { title: '出报告' });
  // 这条发现带一段可执行用例：报告与回执里的"用例覆盖"才有东西可数。
  await call('tester_finding', {
    title: '一条已跑的',
    kind: 'bug',
    severity: 'blocker',
    area: 'a',
    cause: 'c',
    command: 'pwd',
    output: '/tmp',
    case: { code: "test('抓住它', () => { assert.equal(1 + 1, 3); });" },
  });
  const planned = JSON.parse(
    await call('tester_plan', {
      unit: [{ title: '断言首轮带交接块', code: "test('首轮带交接块', () => { assert.ok(true); });", target: 'test/handoff.test.ts' }],
      e2e: [{ title: '真机切一次模型', code: "test('切换后仍能继续', async () => { assert.equal(await realSwitch(), true); });" }],
    }),
  );
  assert.equal(planned.unit, 1);
  assert.equal(planned.e2e, 1);
  assert.equal(planned.added.length, 2, '回执里要指名道姓：新加了哪几条（便于随后逐条运行）');

  const receipt = await call('tester_report');
  // **回执，不是报告正文**：整份报告落进文件（三万多个 token 贴进对话会把上下文吃干）。
  assert.match(receipt, /报告写完了/);
  assert.match(receipt, /\.pro-tester\/reports\//, '回执必须给出报告落在哪——那是模型引用交付物的唯一凭据');
  assert.match(receipt, /一、可复现的问题：1 条；二、未验证的怀疑：0 条/, '分区计数与报告同一份判据');
  assert.match(receipt, /用例：1 条带可执行用例/, '用例覆盖是报告的硬指标，回执要看得见');
  assert.match(receipt, /读那个文件/, '要细节去读文件——回执里明说，免得模型又想把报告贴回来');
  assert.doesNotMatch(receipt, /一条已跑的/, '发现的标题不该被抄进回执（那就等于又贴了一份小报告）');
  assert.ok(receipt.length < 2000, `回执要短（实际 ${receipt.length} 字）——它就是为省上下文才存在的`);

  const run = store.current()!;
  assert.equal(run.phase, 'done', '出了报告 → 流程走完');
  assert.ok(run.reportAt);
  // 落点：**这个 run 的文件**，就在会话工作区（这次 run 是"按描述"开的，没有范围根）。
  assert.equal(basename(run.reportPath!), `${run.id}.md`, '落点记在 run 上（工单与状态都读它）');
  assert.equal(existsSync(run.reportPath!), true, '回执说的那个文件必须真的在盘上');
  // 落盘的报告里必须有正文（回执省下来的东西都在这里）。
  const written = readFileSync(run.reportPath!, 'utf8');
  assert.match(written, /一条已跑的/);
  assert.match(written, /断言首轮带交接块/);
  assert.equal(written, renderReport(run), '面板「复制报告」拿到的是同一份渲染');
  // 抬头那份时间 = 这次写盘的时刻（记在 run 上，此后重复渲染逐字节相同）。
  assert.match(written, /- 生成时间：/);
  assert.equal(run.reportWrittenAt, run.reportAt);

  // 状态里要能看到报告在哪（模型不开报告也该知道去哪读）。
  const status = JSON.parse(await call('tester_status'));
  assert.equal(status.run.reportPath, run.reportPath);
  assert.equal(status.scorecard.verified, 1);
  assert.ok(
    (status.next as string[]).some((step) => step.includes('报告已经落在')),
    '出过报告之后，下一步该是"读它 / 引用它"，而不是再出一次',
  );
});

test('再出一次报告：落点不变、不重复记时间线（"报告是哪一刻生成的"要指向真写出来的那次）', async () => {
  const { store, call, logs } = harness();
  await call('tester_run', { title: '出两次' });
  await call('tester_finding', { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  await call('tester_report');
  const first = store.current()!;
  const path = first.reportPath!;
  assert.equal(first.events.filter((event) => event.message.startsWith('生成了报告')).length, 1);
  assert.equal(first.events.filter((event) => event.message.startsWith('生成了报告'))[0]?.data?.path, path, '时间线里记的是落点');

  await call('tester_report');
  const second = store.current()!;
  assert.equal(second.reportPath, path, '落点不变（同一个 run 一份报告）');
  assert.equal(second.reportAt, first.reportAt, '内容没变：不改"报告是哪一刻生成的"');
  assert.equal(second.events.filter((event) => event.message.startsWith('生成了报告')).length, 1, '不重复往时间线里记');
  assert.match(logs.at(-1)?.message ?? '', /报告交付/);
  // 而且**第二遍连写都没写**：抬头时间钉在 run 上（`reportWrittenAt`），同一份 run 的两次渲染逐字节相同。
  assert.equal(logs.at(-1)?.data?.unchanged, true, '内容一样：不重写文件、不重复记时间线');

  // 内容变了之后：如实说"覆盖了上一版"。**第一版自己写的那一遍不算覆盖**（回执说的是"盘上原本有没有一版"）。
  await call('tester_finding', { title: '新的一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  const third = await call('tester_report');
  assert.match(third, /覆盖了上一版/, '换了内容：文件被覆盖，回执要说出来');
  assert.match(readFileSync(path, 'utf8'), /新的一条/, '盘上那份是新的');
  assert.equal(store.current()!.events.filter((event) => event.message.startsWith('生成了报告')).length, 2);
});

test('测试自己不许往被测仓库里丢报告：每个会落盘的测试都用自己的临时工作区', () => {
  // 真发现：跑一次全量测试，仓库的 `.pro-tester/reports/` 里会长出 5 份报告（`run_fix.md` 之类）。
  // 根因是那些测试的 run 没有范围根、工作区又退回 `process.cwd()`（= 这个仓库），于是交付物写进了被测仓库。
  // 两条防线一起钉：① 夹具必须给出属于这次测试的工作区；② 会落盘的端点调用必须显式带上它。
  const fixture = readFileSync(join(process.cwd(), 'test', 'helpers', 'panel-deps.ts'), 'utf8');
  assert.match(fixture, /cwd: mkdtempSync/, '面板夹具要给一个临时工作区（否则端点退回 process.cwd()）');
  const fixTests = readFileSync(join(process.cwd(), 'test', 'fix-request-obsolete.test.ts'), 'utf8');
  const calls = [...fixTests.matchAll(/handlePanelEndpoint\('pro-tester\/fix', \{([^}]*)\}/g)].map((m) => m[1]!);
  assert.ok(calls.length >= 3, `要能看见这几处调用（实际 ${calls.length}）`);
  for (const body of calls) assert.match(body, /cwd: d\.cwd/, `「开始修复」会落盘，测试必须给它工作区：{${body.trim()}}`);
});
