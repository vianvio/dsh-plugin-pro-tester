/** 把这次探针的发现写成契约 JSON（用例代码从已落盘的用例文件里读，保证转义正确）。 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester';
const OUT = join(ROOT, '.pro-tester/results/run_5ddb6f1b/probe-7.json');
const caseCode = (name: string): string => readFileSync(join(ROOT, '.pro-tester/results/run_5ddb6f1b', name), 'utf8');

const commandsRun = [
  {
    command: 'node --import tsx .pro-tester/bench/bench-redact-scale.ts',
    exitCode: 0,
    output: '输入 = "a" × n\n  n= 1000  1.18 ms   比上一档 ×-\n  n= 2000  4.68 ms   ×3.97（线性应为 ×2，平方应为 ×4）\n  n= 4000  18.40 ms  ×3.94\n  n= 8000  72.24 ms  ×3.93\n  n=16000  285.98 ms ×3.96\n十六进制摘要：n=8000 49.64 ms',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-redact-rule.ts',
    exitCode: 0,
    output: 'Bearer 0.01 ms/次 / key 名兜底 72.67 ms/次 / endpoint_ 0.01 / sup_（恒等替换）0.00 / dsh-auth- 0.01 —— 平方级全在第 2 条规则（redact.ts:27）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-redact-e2e.ts',
    exitCode: 0,
    output: '归档 5 条【普通日志 8000 字符】：0.15 ms/条\n归档 5 条【十六进制长串 8000 字符】：61.00 ms/条\nrenderReport（200 条证据 × 8000 字符，普通日志）：22 ms/次\nrenderReport（200 条证据 × 8000 字符，十六进制长串）：10956 ms/次（tester_report 一次要渲染 2 次）',
  },
  {
    command: 'time node --import tsx .pro-tester/bench/bench-report-pathological.ts',
    exitCode: 0,
    output: 'tester_report（200 条证据 × 8000 字符十六进制长串）：22.3 秒，回执 536 字\nreal 0m22.432s  user 0m21.877s',
  },
  {
    command: 'cp src/pro-tester/domain/redact.ts /tmp/redact.orig.ts && perl -0pi -e "s/\\(\\[\\\\w-\\]\\*\\(\\?:password/([\\\\w-]{0,64}(?:password/; s/secret\\)\\[\\\\w-\\]\\*\\"\\?/secret)[\\\\w-]{0,64}\\"?/" src/pro-tester/domain/redact.ts && node --import tsx .pro-tester/bench/bench-report-pathological.ts; cp /tmp/redact.orig.ts src/pro-tester/domain/redact.ts',
    exitCode: 0,
    output: '只把两侧量词限长（[\\w-]{0,64}）后同一条命令：tester_report ... 1.0 秒（22.3 秒 → 1.0 秒）；跑完已按原文件还原，shasum 68f97e42… 前后一致、git status 干净',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-redact-fix.ts',
    exitCode: 0,
    output: '语料一致性：16/16 条输出逐字相同\n长串 n=8000：现行 71.5 ms → 候选 1.83 ms\n长串 n=16000：现行 291.2 ms → 候选 3.69 ms（候选是线性：×2.01）\n十六进制 8000 字符：现行 48.7 ms → 候选 1.88 ms',
  },
  {
    command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-redact-quadratic.test.ts',
    exitCode: 1,
    output: '✖ 抹除一条 8 千字符的"词字符长串"：4000 字符 17.68 ms → 8000 字符 70.61 ms（×3.99，线性应约 ×2）\n✖ 十六进制长串 48.13 ms vs 普通日志 0.07 ms：放大到 712 倍\nℹ tests 2 / pass 0 / fail 2',
  },
  {
    command: 'node -p "process.version + \' / V8 \' + process.versions.v8" && node -e "try { new RegExp(\'a\',\'l\'); console.log(\'l flag: 支持\'); } catch (e) { console.log(\'l flag 不可用：\' + e.message); }"',
    exitCode: 0,
    output: 'v24.16.0 / V8 13.6.233.17-node.49\nl flag 不可用：Invalid flags supplied to RegExp constructor \'l\'',
  },
  {
    command: 'bash "/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh" "JavaScript 正则 嵌套量词 灾难性回溯 ReDoS 如何避免" --count 5',
    exitCode: 0,
    output: 'nodebestpractices security/regex.md：Node.js 单线程事件循环下正则这类 CPU 密集型操作会让整个应用失去响应，给 (a|aa)+ / ([a-zA-Z]+)* 这类 OWASP 脆弱正则，建议 safe-regex；另有 Regexploit：重叠重复（\\w*_\\w*）是高危形状，建议量词限长 {n,m}',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-report-tool.ts',
    exitCode: 0,
    output: '第 1 次 tester_report：66 ms，IO=read,write,read,write，写盘字节=[1747820, 1747956]\n第 2 次（内容没变）：45 ms，IO=read,write,read,write，写盘字节=[1747956, 1747956]\n回执长度 613 字',
  },
  {
    command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-io-twice.test.ts',
    exitCode: 1,
    output: '✖ 重复出报告（内容一字未变）：报告文件最多读一次、最多写一次\n  AssertionError: 内容没变的一次出报告读了 2 遍报告文件（应 ≤1）：read,write,read,write\nℹ tests 1 / pass 0 / fail 1',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-copy-remember.ts',
    exitCode: 0,
    output: '起点：delta 文件 0 字节，store.revision=1\n第 1 次点「复制报告」：unchanged=false，delta +0，写盘 +1，revision=2\n第 2 次：unchanged=true，delta +67 字节，写盘 +1，revision=3\n第 3 次：unchanged=true，delta +0，写盘 +0，revision=4',
  },
  {
    command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-copy-remember.test.ts',
    exitCode: 1,
    output: '✖ 内容一字不差时，反复点「复制报告」不该再写回 run（revision 不该动）\n  AssertionError: 文件没重写，run 却被改了一次（revision 2 → 3）：面板下一轮轮询会因此整份回一次 455KB 的 payload',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-panel-payload.ts ~/.agent-mesh/pro-tester/runs/session-ba5df849-7499-49f6-8959-a3bc649124bb.json',
    exitCode: 0,
    output: '完整 panelRun：455KB，1.0 ms/次\n轻量回包（unchanged）：38 字节\nrevision 参与轮询判据：0.run_d1cbb407.1791347908532（read-handlers 的 state 拿它判"内容没变"）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-sync-read.ts && node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-sync-read.test.ts',
    exitCode: 0,
    output: '0.1 MB：readFileSync 0.05 ms / await readFile 0.40 ms\n1.75 MB：1.05 / 1.08 ms\n3 MB：1.35 / 1.26 ms\n（用例：✖ host/report-io.ts 的读侧不许用 readFileSync —— 源码里仍是 readFileSync，用例退出码 1）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-record-finding.ts',
    exitCode: 0,
    output: 'findings=200 0.005 ms / 400 0.006 / 800 0.009 / 1600 0.014 —— mutations.ts:114 那句线性查找是 O(n)，但 n≤百级时无感（核实后不报）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-fix-receipt.ts',
    exitCode: 0,
    output: 'fixRequestText（60 条发现 / 40 条场景已变 / 200 条证据）：0.12 ms/次\nclusterFindings：0.05 ms/次\nformatReportReceipt：0.22 ms/次（fix-request.ts:99 的 filter×includes 同样无感）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-render.ts',
    exitCode: 0,
    output: 'tasks=104 findings=69 evidence=200 events=300：renderReport 5.8 ms/次（每条输出 1KB，报告 487KB）/ 31.4 ms/次（每条 8KB，报告 3013KB）\ndiffRun：小规模 0.031 ms / 该规模 0.379 ms —— 每次 mutate 的增量比对不是热点',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-startup-loop.ts',
    exitCode: 0,
    output: '盘上有 37 个 run 文件\n串行（就是 install.ts 的写法）：145 ms\n并发（只作对照）：110 ms —— 收益在噪声量级，不报为性能问题',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-load.ts ~/.agent-mesh/pro-tester/runs/session-ba5df849-7499-49f6-8959-a3bc649124bb.json ~/.agent-mesh/pro-tester/runs/session-053efebf-aadd-43da-8418-45cae92834a1.json ~/.agent-mesh/pro-tester/runs/session-cb073605-8100-49af-a112-07349966f2fd.json',
    exitCode: 0,
    output: '1770KB：证据 200 / 发现 96 / 任务 110 → load(true) 42 ms（再读 26 ms）\n1333KB：200/69/104 → 58 ms（51 ms）\n600KB：200/87/108 → 63 ms（96 ms）',
  },
  {
    command: 'node --import tsx .pro-tester/bench/bench-normalize.ts ~/.agent-mesh/pro-tester/runs/session-053efebf-aadd-43da-8418-45cae92834a1.json',
    exitCode: 0,
    output: '文件 939KB\nreadFileSync + JSON.parse：7.3 ms\nnormalizeRun（含 200 条证据重抹）：4.1 ms\n单看抹除（200 条证据共 129831 字符）：12.1 ms\n最长一条输出 1771 字符 —— 真实语料下抹除只占 load 的一小部分，平方级要长串才触发',
  },
];

const findings = [
  {
    title: '脱敏的第 2 条规则在长词字符串上走平方级回溯：一次 tester_report 实测 22.3 秒（走到报告路径上的每条证据都要重抹）',
    kind: 'implementation',
    severity: 'major',
    area: '未提交改动（36 个文件）',
    where: 'src/pro-tester/domain/redact.ts:27',
    repro: [
      'node --import tsx .pro-tester/bench/bench-redact-scale.ts（看 4000→8000 的 ×3.94/档）',
      'node --import tsx .pro-tester/bench/bench-redact-rule.ts（5 条规则里只有 key 名兜底那条是 72 ms）',
      'time node --import tsx .pro-tester/bench/bench-report-pathological.ts（200 条证据 × 8000 字符十六进制长串 → 22.3 秒）',
      '把该规则两侧量词限长成 [\\w-]{0,64} 再跑同一条命令 → 1.0 秒（跑完已还原，shasum 一致）',
    ],
    expected: '抹除的代价随输入长度近线性增长：8000 字符的长串应当与同长度的普通日志同量级（实测普通日志 0.07 ms），一次出报告在百毫秒级。',
    observed: '输入翻倍耗时 ×3.94~3.99（4000 字符 17.7 ms → 8000 字符 70.6 ms；16000 字符 286 ms），是 O(n²)；归档一条 8000 字符长串证据 61 ms（普通日志 0.15 ms，×400）；renderReport 10956 ms/次；真调一次 tester_report 22.3 秒（回执只有 536 字）。同一规则把量词限长后：规则 1.83 ms、端到端 1.0 秒、16/16 条语料输出逐字不变。',
    cause: 'redact.ts:27 那条 key 名兜底规则是「重叠重复」：两侧 [\\w-]* 与关键字共用同一字符集，每个起点都先把整段词字符串吞下去再逐位回退找关键字，失败时试遍每个起点，代价 ≈ 运行长度²。它不是新增代码，但新报告路径放大了它：tools/report.ts:33 每次 writeNow 都整份 renderReport（一次调用两遍，:55 与 :72），markdown.ts:225-231 与 blocks.ts:29 对每条证据各抹一遍，normalize.ts:143 每次 load(true)（tester_status 都调）再全量重抹。',
    fix: '两侧量词限长即可：把该规则改成 [\\w-]{0,64}(?:password|…)[\\w-]{0,64}"?[ \\t]*[:=][ \\t]*"? 那一形 —— 实测 71.5 ms → 1.83 ms、恢复线性（8000→16000 ×2.01）、16/16 条语料逐字相同、端到端 22.3 秒 → 1.0 秒。镜像那份在 src/utils/diag.ts:57，test/redaction.test.ts 逐字对拍，必须一起改；更稳的是按 [: =] 切段判键名。不改的代价：hex/base64url 长串让归档卡 60 ms、出报告卡到几十秒，Node 单线程期间面板与工具全停摆。',
    test: '造 4000 与 8000 字符的同形长串，断言耗时比 < 2.6（平方级是 ×3.9）；同长度普通日志与十六进制长串的耗时比 < 100（现在实测 712 倍）。',
    case: {
      code: caseCode('perf-redact-quadratic.test.ts'),
      target: '.pro-tester/results/run_5ddb6f1b/perf-redact-quadratic.test.ts',
      command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-redact-quadratic.test.ts',
    },
    evidenceIndex: 0,
  },
  {
    title: 'tester_report 一次调用把整份报告渲染两遍、读写各两遍；内容没变的重复调用也还是 read×2（45 ms、两遍全量渲染）',
    kind: 'implementation',
    severity: 'minor',
    area: '未提交改动（36 个文件）',
    where: 'src/pro-tester/tools/report.ts:55',
    repro: [
      'node --import tsx .pro-tester/bench/bench-report-tool.ts（每次调用打印 IO 序列与写盘字节）',
      'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-io-twice.test.ts',
    ],
    expected: '一次出报告最多渲染一遍、读一遍文件；内容与盘上一字不差时（第 3 步渲染出的 markdown 与盘上相同）不该再走一遍全量渲染与读写。',
    observed: '第 1 次：read,write,read,write —— 66 ms，写盘 1747820 + 1747956 字节（同一份 1.75MB 报告写两遍，第二遍只是补一条时间线事件）；第 2 次（什么都没改）：仍是 read,write,read,write，45 ms，其中第二遍 write 是空转（内容一样、没落盘）。doc 里说的 82KB 规模下渲染约 1 ms，所以疼在规模边界上：证据上限 MAX_EVIDENCE=200 × MAX_OUTPUT_CHARS=8000 时报告可达 1.7~3MB，一次调用 66 ms + 3.5MB 顺序写。',
    cause: 'tools/report.ts:55 先 read+write 一遍（理由是真：交必须先成立），tools/report.ts:72 再 read+write 一遍（理由是第 2 步的 markReported/pushEvent 改了 run，而报告正文里印着时间线）。writeNow（tools/report.ts:33）每次都要 renderReport 全量重渲染，而报告渲染是 O(全部证据 + 全部发现)，于是同一份内容被算两遍、文件被读两遍。**推算**：把第 3 步换掉可省一次全量渲染 + 一次整份读，实测那两笔在 1.75MB 规模上约 22 ms + 1 ms。',
    fix: '第 3 步不必重渲染：把「生成了报告：… → 路径」那行按报告结构拼进第 1 步的 markdown（它只落在「过程」一节的表格里），或先在内存里 pushEvent、只渲染一次再写盘（把失败语义交给一次 write 承担）。若保留两次渲染，至少把第 3 步的 previous 复用第 1 步读到的内容，别为它再读一遍整份文件。不改的代价：每次「内容有变」的出报告都多算一遍全量渲染、多读一遍整份报告；规模到证据上限时是几十毫秒与几 MB 的多余顺序写。',
    test: '用记数替身包住 ReportFileIo，连调两次 tester_report，断言第二次 read ≤1 且 write ≤1（现在恒为 read,write,read,write）。',
    case: {
      code: caseCode('perf-report-io-twice.test.ts'),
      target: '.pro-tester/results/run_5ddb6f1b/perf-report-io-twice.test.ts',
      command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-io-twice.test.ts',
    },
    evidenceIndex: 9,
  },
  {
    title: '面板「复制报告」内容一字不差也让 run 落一次写：revision 被顶起来，下一轮 1.5 秒轮询就得整份回 455KB',
    kind: 'implementation',
    severity: 'minor',
    area: '未提交改动（36 个文件）',
    where: 'src/pro-tester/reporting/receipt.ts:108',
    repro: [
      'node --import tsx .pro-tester/bench/bench-copy-remember.ts（连点三次，打印 unchanged / delta 字节 / revision）',
      'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-copy-remember.test.ts',
      'node --import tsx .pro-tester/bench/bench-panel-payload.ts ~/.agent-mesh/pro-tester/runs/session-ba5df849-7499-49f6-8959-a3bc649124bb.json',
    ],
    expected: '报告文件因为内容相同没被重写时，落点也不该再写回 run —— 那正是 «内容一样就不重写» 这条判据的完整含义（文件与状态两边一致）。',
    observed: '第 2、3 次点击报告 unchanged=true（文件确实没重写），但 remember 照样被调：store.revision 2 → 3 → 4，delta 还多落了一笔 67 字节。而 read-handlers 的 state 端点（有探针在跑时 1.5 秒一次）正是拿 revision 判「内容没变就只回轻量的那几个」：revision 一变，下一轮就得整份回 —— 实测完整 panelRun 455KB / 1.0 ms，轻量回包只有 38 字节。',
    cause: 'receipt.ts:107 算出 written.unchanged 之后，receipt.ts:108 无条件 await deps.remember?.(written.path)；面板那条路传进来的 remember 是 store.mutate(markReported(...))，而 mutate 一定会顶 updatedAt / revision（run-store.ts:210-219 的注释也承认 updatedAt 每次 mutate 都变，所以增量从不空转）。文件侧的「不重写」判据没有延伸到状态侧。',
    fix: '只在真的需要记的时候写回：if (!written.unchanged || run.reportPath !== written.path) await deps.remember?.(written.path);（首轮路径要记、路径变了要记、内容变了要记；其余一律不写）。不改的代价：每点一次「复制报告」多一次 run 落盘 + 一次 455KB 的整份状态回传（客户端还要重新解一遍）。',
    test: '同一份 markdown 连调两次 saveReport：第二次 unchanged 必须为 true，且 store.revision 不许变（现在 2 → 3）。',
    case: {
      code: caseCode('perf-copy-remember.test.ts'),
      target: '.pro-tester/results/run_5ddb6f1b/perf-copy-remember.test.ts',
      command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-copy-remember.test.ts',
    },
    evidenceIndex: 11,
  },
  {
    title: '报告读侧是 async 契约里套 readFileSync：读写两侧一个同步一个异步（实测 1~1.35 ms，现在不疼）',
    kind: 'implementation',
    severity: 'nit',
    area: '未提交改动（36 个文件）',
    where: 'src/pro-tester/host/report-io.ts:65',
    repro: [
      'node --import tsx .pro-tester/bench/bench-sync-read.ts',
      'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-sync-read.test.ts',
    ],
    expected: 'ReportFileIo.read 返回 Promise，就该真的让出事件循环；写侧用的已经是 node:fs/promises 的 writeFile，读侧应对齐。',
    observed: 'read 里是 readFileSync（report-io.ts:65），读一份 1.75MB 报告挡 1.05 ms、3MB 挡 1.35 ms（与 await readFile 同量级，因为文件在页缓存里）——所以**当前规模无感**；但它是 O(文件) 的硬阻塞，且调用点在工具路径（每次调用读两遍）与面板点击路径上，冷缓存/网络盘下单次代价会被放大到几十毫秒以上。',
    cause: 'host/report-io.ts:15 同时 import 了 existsSync 与 readFileSync，:65 那句 return readFileSync(fileOf(...), "utf8") 在 async 函数里同步读完整份文件——async 只是签名，不改变它是同步阻塞的事实。',
    fix: '换成 node:fs/promises 的 readFile（仍包在 try 里回 undefined）；existsSync（:48，只判存在、代价可忽略）可以保留。不改的代价：一旦报告长到几十 MB（或落在冷缓存上），每次读取都会把事件循环整段占住，面板轮询与其它会话一起卡住。',
    test: '源码契约测试：report-io.ts 去掉注释后不许出现 readFileSync（现在出现，跑失败即抓住）。',
    case: {
      code: caseCode('perf-report-sync-read.test.ts'),
      target: '.pro-tester/results/run_5ddb6f1b/perf-report-sync-read.test.ts',
      command: 'node --import tsx --test .pro-tester/results/run_5ddb6f1b/perf-report-sync-read.test.ts',
    },
    evidenceIndex: 14,
  },
];

const result = {
  summary:
    '未提交改动里真正量得出的性能问题是脱敏规则 redact.ts:27 的平方级回溯（重叠重复 [\\w-]*…[\\w-]*）：一次 tester_report 在证据上限、输出含长词字符串时实测 22.3 秒，同规则把量词限长后 1.0 秒且语料 16/16 逐字不变；其次是新报告路径的重复工作量（每次调用渲染两遍、读写各两遍；面板复制在内容没变时仍写回 run 顶掉 revision）与 report-io 读侧的 readFileSync（实测 1~1.35 ms，暂无感）；机械线索里的「循环里线性查找」（mutations.ts:114/119、fix-request.ts:99）逐条实测后判为无感，见 notes。',
  commandsRun,
  findings,
  notes:
    '【量过但不报的（机械线索与第一性原理都指向噪音）】mutations.ts:114/119 的 run.evidence.find / run.findings.find 是 O(n) 每调用，但实测 n=1600 条发现时 0.014 ms/次（bench-record-finding），总计毫秒级；fix-request.ts:99 的 run.evidence.filter(e => ids.includes(e.id)) 在 40 条场景已变 × 200 条证据下 0.12 ms/次（bench-fix-receipt）；diffRun 每次 mutate 全量 stringify tasks/findings/evidence/events，实测 104 任务/69 发现/200 证据/300 事件下 0.379 ms/次（bench-render），不是热点；install.ts:48-64 的启动清理循环里 await，37 个 run 文件串行 145 ms vs 并发 110 ms（bench-startup-loop），收益在噪声量级；事实清单里的「同步 IO 41 处」绝大多数在 test/ 与 analysis/ 的一次性读上，本轮只对报告读侧（report-io.ts:65）报了 nit。【边界：成本归我、释放归 lifecycle】这次改动没有引入定时器或长连接；唯一新增的「可能把宿主留在事件循环里」的东西是 install.ts:48 那个不 await、也没有 unref / 取消信号的 `void (async () => …)()`（跑完全部 run 文件的清理；本机 37 个文件 145 ms）——它会不会拖住进程退出（disposer / unref）请由 lifecycle 方向下结论，这里只给出它的成本。tester_report 里 deps.reportFile 是新注入的打盘面（tools/shared.ts 的 ToolDeps.reportFile，宿主在 install.ts:93 装配），report-io.ts 的 read/write 没有缓存也没有句柄，无常驻成本。【测量口径】所有毫秒数都是本机（Node v24.16.0 / V8 13.6.233.17-node.49，macOS，页缓存热）上 process.hrtime.bigint 的实测；bench-* 脚本落在 .pro-tester/bench/，用例落在 .pro-tester/results/run_5ddb6f1b/，刷新方式：跑命令即可复算。为量「两种写法」把 redact.ts 临时改过一次，跑完按原文件还原并核对 shasum 68f97e42788887ae1fc2ee082eb199c8039b76e1（git status 干净）。【检索】联网核对用的是 web_search 与本机检索脚本：V8 官方博客《An additional non-backtracking RegExp engine》（2021-01-11，v8.dev/blog/non-backtracking-regexp）说明 V8 默认仍是回溯引擎 Irregexp、嵌套量词会爆炸，非回溯引擎是实验性的且对带 i 标志的模式不生效（本机 l flag 不可用，已实测）；nodebestpractices sections/security/regex.md 与 Regexploit 一文把「重叠重复 \\w*_\\w*」列为高危形状，并指出单线程事件循环下正则 CPU 占用会让整个应用失去响应。fs.readFileSync 的取舍按通用结论（同步 API 阻塞事件循环，只在启动阶段用），本机四种读法实测同量级，故只判 nit。'
    ,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
console.log(`已写出 ${OUT}`);
