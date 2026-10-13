import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/** 用例代码直接用我真跑过的那几个文件（去掉空行与头部注释块，控制在 30 行内）。 */
const compact = (file) =>
  readFileSync(file, 'utf8')
    .replace(/^\/\*\*[\s\S]*?\*\/\n/, '')
    .split('\n')
    .filter((line) => line.trim() && !line.trim().startsWith('/**') && !line.trim().startsWith('*'))
    .join('\n')
    .trim() + '\n';

const caseOf = (file) => ({
  code: compact(file),
  target: file,
  command: `node --import tsx --test ${file}`,
});

const commandsRun = [
  {
    command: 'pwd && git status --short && echo "---BRANCH---" && git branch --show-current && echo "---LOG---" && git log --oneline -3',
    exitCode: 0,
    output: '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester\n M .gitignore\n M src/pro-tester/tools/report.ts\n M src/pro-tester/persistence/mutations.ts\n M src/pro-tester/reporting/markdown.ts\n M src/pro-tester/panel-rpc/read-handlers.ts\n?? src/pro-tester/domain/report-file.ts\n?? src/pro-tester/host/report-io.ts\n?? src/pro-tester/reporting/receipt.ts\n（共 36 个改动/新增文件）\n---BRANCH---\nmain\n---LOG---\n3a8b604 子代理的名字要能认出"哪个仓库 + 哪件事"',
  },
  { command: 'npx tsc --noEmit', exitCode: 0, output: '（无输出：类型检查通过；只有 npm 的 always-auth 警告）' },
  {
    command: 'node --import tsx --test test/*.test.ts 2>&1 | tail -60',
    exitCode: 0,
    output: 'ℹ tests 442\nℹ suites 0\nℹ pass 442\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ duration_ms 14749.324792',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeA.ts',
    exitCode: 0,
    output: '复制前：phase = scout | reportAt = undefined | reportPath = undefined | events = 0\n复制后：phase = done | reportAt = 1791889149218 | reportWrittenAt = 1791889149218\n        events = 0 []\nsaved = {"path":".pro-tester/reports/run_91b5707f.md","bytes":2607,"replaced":false,"unchanged":false}\n盘上那份 === renderReport(run) ? false\n第二次：saved = {"path":".pro-tester/reports/run_91b5707f.md","bytes":2607,"replaced":true,"unchanged":false}\n        文件 === renderReport(run) ? true',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeA2.ts',
    exitCode: 0,
    output: '第 3 行不同：\n  盘上: - 生成时间：2026-10-13T10:59:18.401Z\n  规范: - 生成时间：2026-10-13T10:59:18.404Z\n逐字节相同 = false | 长度 774 774',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeG.ts',
    exitCode: 0,
    output: '第 1 版：reportWrittenAt = 1791889206433 | 文件抬头: - 生成时间：2026-10-13T11:00:06.433Z\n第 2 版：reportWrittenAt = 1791889206433 | reportAt = 1791889206433 | 文件抬头: - 生成时间：2026-10-13T11:00:06.433Z\n文件里有第二条吗 = true\n回执说覆盖了上一版 = true\n时间前进了吗 = false （差 0 ms）',
  },
  {
    command: 'node --import tsx --test .pro-tester/probe5-report-time.test.ts',
    exitCode: 1,
    output: '✖ 报告刷新之后：抬头那份时间与 reportAt 要前进到这一版写出来的时刻\n  AssertionError [ERR_ASSERTION]: 第二版报告的抬头时间必须前进（实际停在 2026-10-13T11:01:34.088Z，第一版是 2026-10-13T11:01:34.088Z）\nℹ tests 1 / pass 0 / fail 1',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeF.ts',
    exitCode: 0,
    output: '清理前 .pro-tester/ = f_x.test.mjs reports results\n批次收尾后 .pro-tester/ = f_x.test.mjs reports\n  报告还在 = true | removed = [".pro-tester/results/run_59ec0aba"]\n清空回执 = {"cleared":true,"cleanup":"清掉 1 个中间文件（8 B）"}\n清空后 .pro-tester/ 还在吗 = true\n  里面 = reports\n报告文件还在吗 = true /var/folders/.../probeF-ykcaFJ/.pro-tester/reports/run_59ec0aba.md',
  },
  {
    command: 'node --import tsx --test .pro-tester/probe5-clear-report.test.ts',
    exitCode: 1,
    output: '✖ 「清空」之后：这次 run 的报告文件与 .pro-tester/ 都不该再留在被测仓库里\n  AssertionError [ERR_ASSERTION]: 清空之后报告还留在被测仓库里：/var/folders/.../clear-report-PuKfDf/.pro-tester/reports/run_cf57b88e.md\nℹ tests 1 / pass 0 / fail 1',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeD.ts',
    exitCode: 0,
    output: '没有报告时：\n【测试专家】「工单」有 43 条要处理的条目（按主次排序，这里列出前 40 条（还有 3 条没列，全部条目在报告里））：\n这份 run 还没出过报告：要逐条的根因与证据原文，先 `tester_report` 落一份，路径会出现在这里。',
  },
  {
    command: 'node --import tsx --test .pro-tester/probe5-fix-request-report.test.ts',
    exitCode: 1,
    output: '✖ 没有报告文件时，工单不许说「全部条目在报告里」（同一段正文里两句话互相打架）\n  AssertionError: 没有报告却让修的人去报告里找剩下的条目：【测试专家】「工单」有 43 条要处理的条目（…还有 3 条没列，全部条目在报告里））：\n✔ 有报告时：被裁掉的条目要指向那个文件（路径逐字给出来）\nℹ tests 2 / pass 1 / fail 1',
  },
  {
    command: 'node --import tsx --test .pro-tester/probe5-report-concurrency.test.ts',
    exitCode: 1,
    output: '✖ 并发两次出报告：时间线里「生成了报告」只该有一条，盘上那份仍是 run 的渲染\n  AssertionError [ERR_ASSERTION]: 同一次交付被记了 2 条：生成了报告：2707 字节 → .pro-tester/reports/run_36fec6fb.md | 生成了报告：2707 字节 → .pro-tester/reports/run_36fec6fb.md\nℹ tests 1 / pass 0 / fail 1',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeB.ts',
    exitCode: 0,
    output: 'isConcurrencySafe(tester_report) = true\n时间线里「生成了报告」的条数 = 2\n两次回执相同 = true\nreportPath = /var/folders/.../probeB-Gk2NwF/.pro-tester/reports/run_3a3e4eb5.md\n盘上 === renderReport(run) = true\n交付日志: 2 条',
  },
  {
    command: 'sed -n 3000,3070p node_modules/@deepseek-ai/dsh-tools/lib/index.js | grep -n "concurrencySafe\\|exclusive\\|parallel" ; echo "---d.ts doc---"; sed -n 160,178p node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts',
    exitCode: 0,
    output: '53:\t* an exact `true` is parallel; unknown, hidden, undeclared, invalid, or\n54:\t* throwing classifiers are exclusive.\n60:\t\tif (!tool?.isConcurrencySafe) return { kind: "exclusive" };\n62:\t\t\treturn tool.isConcurrencySafe(exec.arguments) === true ? { kind: "parallel" } : { kind: "exclusive" };\n---d.ts doc---\n     * Pure synchronous classifier for overlap with sibling tool calls. Only\n     * `true` opts in; omission, exceptions, non-`true` returns, and invalid\n     * `defineTool` arguments are exclusive. This metadata is never model-visible.\n     *\n     * Opted-in executions must not mutate parent-owned state. Shared state must\n     * tolerate concurrent dispatch; recorder races are permitted only when they\n     * commute or fail closed. See the\n     * [parallel-tool-call Agent Note](...2026-07-10-parallel-tool-call-execution.md)\n     * @returns Whether this call may join a parallel group.',
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "isConcurrencySafe tool definition concurrency safe parallel tool calls agent SDK" --count 5',
    exitCode: 0,
    output: '检索「isConcurrencySafe tool definition concurrency safe parallel tool calls agent SDK」（引擎 LiteAdvanced，最多 5 条）：\n2 ... classifier 返回严格的 true ：parallel。 classifier 返回其他值或抛错：exclusive。 所以只有明确声明安全的调用才能并发。\n5 ... executionMode(exec): ToolExecutionMode { const tool = this.resolveExecution(...) if (!tool?.isConcurrencySafe) return { kind: \'exclusive\' } ... }\n（均为二手技术博客对 DSH agent-loop 的描述，用于佐证；权威口径取本机装的 0.2.0-rc.2 那份 d.ts）',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeH.ts',
    exitCode: 0,
    output: '宿主进程目录 = /private/var/folders/.../host-app-TuZoZD\n会话工作区   = /var/folders/.../session-repo-zsc0fT\nrun.scope.repo = "."\nrun.reportPath = /private/var/folders/.../host-app-TuZoZD/.pro-tester/reports/run_6b12065b.md\n报告在会话工作区里吗 = false\n报告在宿主进程目录里吗 = true',
  },
  {
    command: 'node --import tsx --test .pro-tester/probe5-report-relative-cwd.test.ts',
    exitCode: 1,
    output: '✖ cwd 是相对路径时：报告落在会话工作区（被测仓库）里\n  AssertionError [ASSERT]: 报告没落在被测仓库（/var/folders/.../session-repo-nAb3RW）里；回执说的落点是：- 落在：`/private/var/folders/.../host-app-CegNO5/.pro-tester/reports/run_908c937d.md`（1.9 KB）\nℹ tests 1 / pass 0 / fail 1',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeC.ts',
    exitCode: 0,
    output: '落盘前：reportPath = /var/folders/.../probeC-OajnZq/.pro-tester/reports/run_08a1c812.md\n        reportWrittenAt = 1791889166524 | reportAt = 1791889166524 | phase = done\n读回后：reportPath = /var/folders/.../probeC-OajnZq/.pro-tester/reports/run_08a1c812.md\n        reportWrittenAt = 1791889166524 | reportAt = 1791889166524 | phase = done\n一致 = true\n盘上 === 读回后的渲染 = true',
  },
  {
    command: 'node --import tsx .pro-tester/probe5/probeI.ts',
    exitCode: 0,
    output: '工单里给了报告路径 = true\n报告里有根因 = true\n报告里有复现 = true\n报告里有期望 = true\n报告里有实际 = true\n报告里有证据命令 = true\n报告里有发现标题 = true\n工单正文行数 = 10 | 字符 = 377 （报告文件 1586 字符）',
  },
];

const findings = [
  {
    title: '报告刷新之后，抬头「生成时间」与 reportAt 永远停在第一版（内容变了、时间不变）',
    kind: 'bug',
    severity: 'major',
    area: '未提交改动（36 个文件）· 报告交付（tester_report 落盘）',
    where: 'src/pro-tester/tools/report.ts:50',
    repro: [
      'node --import tsx .pro-tester/probe5/probeG.ts（一版报告 → 等 1.2 秒 → 加一条发现 → 再出一版）',
      '观察：第二版文件的抬头时间与 reportWrittenAt 与第一版逐字相同（差 0 ms），但文件内容确实多了「第二条」、回执也说「覆盖了上一版」',
      'node --import tsx --test .pro-tester/probe5-report-time.test.ts → 失败在「第二版报告的抬头时间必须前进」',
    ],
    expected: 'markReported 的契约写的是「refreshed（这次真的重写了一份新报告）时 reportAt 与抬头那份 reportWrittenAt 只在这时更新——报告是哪一刻生成的要指向它真正被写出来的那一次」；所以内容变了的那一版，抬头时间应当是这一版写出来的时刻。',
    observed: 'reportWrittenAt / reportAt / 文件抬头都停在第一版那一刻（实测差 0 ms），而文件内容已经是新的一版。报告是交付物，读者据此判断"这份是什么时候出的"。',
    cause: 'src/pro-tester/tools/report.ts:50 的 writtenAt 取自 run.reportWrittenAt（已有报告就是上一版的时间），第 65 行又把它当 at 传给 markReported(..., refreshed=true, writtenAt)：mutations.ts:221-223 于是把"刚写出来的这一版"的时间写成旧值。「只取一次」的本意是每次调用内一致，写成从 run 上取就变成了永远不前进。',
    fix: '把「这一次写盘的时刻」与「上一版的时间」分开：写入前 at = Date.now()（或由 reportFile.write 交回写入时刻）用于 markReported(refreshed=true, at)，而第 1、3 遍渲染统一用这个 at；reportWrittenAt 只在 refreshed 时被覆盖成 at。',
    test: '连出两版报告（中间改内容），断言第二版的 run.reportWrittenAt 严格大于第一版、且文件抬头等于该值——本用例今天失败。',
    case: caseOf('.pro-tester/probe5-report-time.test.ts'),
    evidenceIndex: 5,
  },
  {
    title: '「清空」不清报告：`.pro-tester/reports/` 永久留在被测仓库里，与新文件自己的文档相反',
    kind: 'bug',
    severity: 'minor',
    area: '未提交改动（36 个文件）· 收尾清理与报告落点',
    where: 'src/pro-tester/host/temp-clean.ts:84',
    repro: [
      'node --import tsx .pro-tester/probe5/probeF.ts：先落一份报告，再跑批次收尾清理与面板「清空」端点',
      '观察：清空回执说「清掉 1 个中间文件（8 B）」，但 .pro-tester/ 仍在、里面只剩 reports/，报告文件原样保留',
      'node --import tsx --test .pro-tester/probe5-clear-report.test.ts → 失败在「清空之后报告还留在被测仓库里」',
    ],
    expected: 'domain/report-file.ts:23 与 host/report-io.ts:13 都写着「只有『清空』这一份 run 彻底不要了的时候才随 .pro-tester/ 一起清」；docs/design.md:286/368 同口径（清空时整份 .pro-tester/ 一起清）。',
    observed: 'cleanTempFiles 只认 results/<runId> 与 *.test.mjs，且只在目录为空时才删 .pro-tester/；reports/ 一存在，根目录就永远不空。结果是：报告留在用户仓库里（git status 里会看见），而 run 已经没了、没有任何东西再引用它。',
    cause: 'src/pro-tester/host/temp-clean.ts:84-97 的清理名单是上一版写的（只管草稿与用例文件），这次新增的 reports/ 既不在名单里、也挡掉了 :97 那句"空目录一并收掉"。文档与实现分叉，且没有任何测试盯这处。',
    fix: '二选一并落到同一处：要么在 cleanTempFiles 里按 runId 删 reports/<runId>.md（与文档一致），要么改掉三处文档、明确"报告是交付物、清空也不删"，同时把 .gitignore 的提示写进交付说明。',
    test: '先写一份报告，再走「清空」，断言报告文件与 .pro-tester/ 都不在了——本用例今天失败。',
    case: caseOf('.pro-tester/probe5-clear-report.test.ts'),
    evidenceIndex: 7,
  },
  {
    title: '工单在「还没出过报告」时仍说「全部条目在报告里」，同一段正文两句自相矛盾',
    kind: 'bug',
    severity: 'minor',
    area: '未提交改动（36 个文件）· 「开始修复」工单正文',
    where: 'src/pro-tester/domain/fix-request.ts:65',
    repro: [
      'node --import tsx .pro-tester/probe5/probeD.ts：43 条待修条目、reportPath 为空',
      '观察：抬头一句「还有 3 条没列，全部条目在报告里」，结尾一句「这份 run 还没出过报告：…先 tester_report 落一份」',
      'node --import tsx --test .pro-tester/probe5-fix-request-report.test.ts → 失败在「没有报告却让修的人去报告里找剩下的条目」',
    ],
    expected: '被裁掉的那 N 条要有一个真能去的地方：有报告就给路径；没有报告就如实说"先出一份"（fix-request.ts:76 已经这么写了）。',
    observed: '同一段消息里，抬头把剩下的条目指向"报告里"，结尾又说这份 run 根本没有报告；修的人照着抬头去报告里找，什么也找不到。',
    cause: 'src/pro-tester/domain/fix-request.ts:65 的 cut 文案是从「用『复制报告』看全部」改写成「全部条目在报告里」的，但改写时只考虑了"报告一定存在"这一种情形；:76 的分支恰好说明作者知道还有另一种情形，两处没有共用同一个判据。',
    fix: 'cut 文案按 run.reportPath 分两种说法（有报告 → 指向文件；没有 → 说"前 40 条之外还有 N 条，出一次报告就能看到全部"），与 :75/:76 共用同一个条件。',
    test: '构造 43 条条目、reportPath 为空，断言正文里不出现「全部条目在报告里」——本用例今天失败。',
    case: caseOf('.pro-tester/probe5-fix-request-report.test.ts'),
    evidenceIndex: 9,
  },
  {
    title: 'tester_report 声明并发安全，但同批并发两次会把同一次交付记成两条「生成了报告」',
    kind: 'bug',
    severity: 'minor',
    area: '未提交改动（36 个文件）· tester_report 的并发语义',
    where: 'src/pro-tester/tools/report.ts:43',
    repro: [
      'node --import tsx .pro-tester/probe5/probeB.ts（Promise.all 并发两次 tester_report）',
      '观察：时间线里「生成了报告」2 条（都是 2707 字节 → 同一个路径）、交付日志 2 条、两次都真写了盘',
      'node --import tsx --test .pro-tester/probe5-report-concurrency.test.ts → 失败在「同一次交付被记了 2 条」',
    ],
    expected: '本机装的 @deepseek-ai/dsh-tools@0.2.0-rc.2 的 d.ts（lib/types/index.d.ts:165-172）写着：只有 true 才进并行组，且"Opted-in executions must not mutate parent-owned state. Shared state must tolerate concurrent dispatch; recorder races are permitted only when they commute or fail closed."',
    observed: '两次并发调用各自 read（都读到 undefined）→ 各自 write → 各自 markReported + 记一条事件：同一次交付在时间线里留下两条、写盘两次、交付日志两条。事件不交换也不失败关闭。',
    cause: 'src/pro-tester/tools/report.ts:43 声明 isConcurrencySafe: () => true，而 :50-72 的"读上一版 → 写盘 → 记状态 → 再渲染"是没有任何互斥的顺序流程；两次调用都读到"盘上还没有报告"，于是都走"新写一版"的分支。',
    fix: '要么把 tester_report 标成互斥（返回 false / 去掉该字段），要么在写盘前用跨进程串行化（同一路径的 withFileLock，本项目已依赖 dsh-atomic-write），或让"是否新写"由写入方回执决定而不是由调用方预先 read。',
    test: '并发两次 tester_report，断言时间线里「生成了报告」只有一条、交付日志只有一条——本用例今天失败。',
    case: caseOf('.pro-tester/probe5-report-concurrency.test.ts'),
    evidenceIndex: 11,
  },
  {
    title: '显式传相对 cwd（"."）时，报告落进宿主进程目录，被测仓库里什么都没有',
    kind: 'bug',
    severity: 'minor',
    area: '未提交改动（36 个文件）· 报告落点（范围根）',
    where: 'src/pro-tester/host/report-io.ts:24',
    repro: [
      'node --import tsx .pro-tester/probe5/probeH.ts：process.chdir 到一个临时"宿主进程目录"，会话工作区另给一个临时仓库，tester_run({ cwd: "." }) 后出报告',
      '观察：run.scope.repo = "."，run.reportPath = <宿主进程目录>/.pro-tester/reports/run_6b12065b.md；会话工作区里 .pro-tester 不存在',
      'node --import tsx --test .pro-tester/probe5-report-relative-cwd.test.ts → 失败在「报告没落在被测仓库里」',
    ],
    expected: 'domain/report-file.ts:18-21 写着"它落在范围根而不是会话工作区：报告是这次测试的交付物，跟着被测仓库走——用户能直接打开、贴进 PR"。相对 cwd 应当按会话工作区解释（cwdOf 的契约是"默认这次调用所属会话的工作区"）。',
    observed: 'scope.repo 原样存了 "."，落盘时 resolve(".") 按宿主进程目录解释（desktop/profile 架构下那是 ~/.dsh/profiles/<profile>，一个不是被测仓库的目录），报告写到那里；回执给的是绝对路径，所以还能看出来不对，但交付确实没落在被测仓库。',
    cause: 'src/pro-tester/domain/scope.ts:109 把显式 cwd 原样写进 scope.repo（repo: input.repo?.trim() || input.cwd），host/report-io.ts:24 又用 resolve(repo ? repo : cwd) 把它按进程目录解释——两处都没把"相对路径"当成需要先归一化的输入。',
    fix: '在 cwdOf/buildScope 这一层把显式 cwd 解析成绝对路径（相对会话工作区）；或在 reportDirOf 里以会话 cwd 为基准 resolve 相对的范围根。',
    test: 'chdir 到模拟的宿主目录、会话工作区给另一个目录、tester_run({ cwd: "." }) 后出报告，断言报告落在会话工作区里——本用例今天失败。',
    case: caseOf('.pro-tester/probe5-report-relative-cwd.test.ts'),
    evidenceIndex: 15,
  },
];

const result = {
  summary:
    '未提交改动（36 个文件）里"报告写进文件、进对话的只有路径"这条链路我按行为一致性真跑了 5 条边界：报告刷新后抬头时间与 reportAt 永远停在第一版（major），另外「清空」不清报告 / 工单指向并不存在的报告 / 并发出报告把同一次交付记两条 / 相对 cwd 把报告写进宿主进程目录（4 条 minor）；正向核对了全量 442 条测试通过、reportPath 与 reportWrittenAt 的读盘重放一致、报告里确实有工单承诺的根因与复现。',
  commandsRun,
  findings,
  notes:
    '范围：dsh-plugin-pro-tester 的未提交改动（36 个文件），命令都在仓库根跑。正向核对（跑通了、不算发现）：全量测试 442/442 通过、tsc --noEmit 干净；reportPath/reportWrittenAt 经增量日志读盘重放后逐字保留（probeC）；tester_report 落盘那份与 renderReport(run) 逐字节相同、连出两次不重复记（仓库自带测试与 probeB 的并发收尾一致）；工单说"细节在报告里"属实——报告里真有根因/复现/期望/实际/证据命令（probeI）。面板「复制报告」把阶段推成 done、第一次点击写下的那份与 run 渲染差一行抬头时间、saved 在客户端没有消费方这三件事，本次运行里 probe-1..4 已经各自记过（我复跑复现到了同一现象，没有重复立条）。没能核对的：@deepseek-ai/dsh-tools 的 d.ts 引用的那份 Agent Note（.agents/notes/implemented/feature/2026-07-10-parallel-tool-call-execution.md）在装机目录里读不到（app.asar 不是可遍历目录），所以并发契约以本机装的 0.2.0-rc.2 那份 d.ts 与 lib/index.js:3059 的实现为准，另用检索到的二手描述佐证；检索脚本走的是阿里云 IQS，返回的是技术博客而非官方文档，已在 evidence 里注明。',
};

mkdirSync('.pro-tester/results/run_5ddb6f1b', { recursive: true });
writeFileSync('.pro-tester/results/run_5ddb6f1b/probe-5.json', JSON.stringify(result, null, 2) + '\n', 'utf8');
for (const f of findings) console.log(`${f.case.code.split('\n').length - 1} 行 | ${f.title.slice(0, 40)}`);
console.log('已写出 .pro-tester/results/run_5ddb6f1b/probe-5.json');
