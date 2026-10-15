import { readFileSync, writeFileSync } from 'node:fs';
let s = readFileSync('.pro-tester/build-json.mjs', 'utf8');
const must = (needle) => { if (!s.includes(needle)) throw new Error(`anchor not found: ${needle.slice(0, 60)}`); };

const anchor = '\n];\n\nconst findings = [';
must(anchor);
const extra = `
  { command: caseCmd('case-watch-bucket'), exitCode: 1,
    output: 'AS_CLIENT_SENDS= null AS_TEST_SENDS= {"state":"watching","pending":1}\\n✖ 状态栏那条路读的是哪个会话：客户端发的 body 没有 sessionId\\n  AssertionError [ERR_ASSERTION]: 会话里正在修复时，状态栏必须读到「修复中」——读到 null 就等于这段进度永远不显示\\nℹ pass 0\\nℹ fail 1' },
  { command: 'cd ~/.agent-mesh/pro-tester/runs && du -sh . && ls | grep -c "no-session" ; grep -l --include="*.json" -m1 "fixLoop" *.json 2>/dev/null | head -10; ls -la __no-session__.json', exitCode: 0,
    output: '19M\\t.\\n0\\nsession-96545d29-5056-4f18-88e7-96113ea30e2e.json\\n(没有 __no-session__.json)' },
  { command: 'grep -n "pro-tester/watch" -B 2 -A 2 /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/lib/client.js', exitCode: 0,
    output: '2397:      const next = await call("pro-tester/watch");\\n2514:        setSummary(await call("pro-tester/watch"));\\n2582:      last = await input.call("pro-tester/watch");\\n（三个调用点都没有 payload；这份就是 profile 里实际加载的构建产物）' },
  { command: 'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && grep -rn "call(.pro-tester/state.\\\\|act(.pro-tester/fix.\\\\|sessionIdOfPayload" src/pro-tester/panel/hooks.ts src/pro-tester/panel/checklist-actions.tsx src/pro-tester/host/panel-wiring.ts | head -6', exitCode: 0,
    output: "src/pro-tester/panel/hooks.ts:45:      const next = (await call('pro-tester/state', stateRequestBody(sessionId, rev.current))) as PanelState;\\nsrc/pro-tester/panel/checklist-actions.tsx:79:    const reply = (await act('pro-tester/fix', { sessionId })) as { items?: number; woke?: boolean } | undefined;\\nsrc/pro-tester/host/panel-wiring.ts:39:export const sessionIdOfPayload = (payload: unknown): string | undefined => {\\nsrc/pro-tester/host/panel-wiring.ts:58:    reuse: reuseSeam({ service: subagents, sessionId: sessionIdOfPayload(input.payload), signalFor })," },
`;
s = s.replace(anchor, `${extra}];\n\nconst findings = [`);

const blocker = `const findings = [
  {
    title: '状态栏那条路读的是 NO_SESSION 桶：客户端三个调用点都不带 sessionId，会话里正在修复时它读到 null',
    kind: 'bug', severity: 'blocker',
    area: '提交 5f250429（读失败只在见过修复之后算故障）+ 提交 c68962fe（进度注册成容器的段 / 段菜单）',
    where: 'src/pro-tester/panel/watch-wire.tsx:85',
    repro: ['cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester', "grep -n 'pro-tester/watch' -B 2 -A 2 /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/lib/client.js", caseCmd('case-watch-bucket')],
    expected: '状态栏读的是当前会话那一份 run：会话里正在修复时读到 watching，切会话跟着切（面板那条路就是这么做的：hooks.ts:45 带 sessionId）。',
    observed: '用界面上真实的 body（无 payload）调端点：AS_CLIENT_SENDS= null；同一个 store 换成 { sessionId } 就回 {"state":"watching","pending":1}。真机上 runs/ 里没有 __no-session__.json（0 个），唯一带 fixLoop 的是 runs/session-96545d29-….json。',
    cause: '三个调用点都不带会话 id（watch-wire.tsx:85、watch-item.tsx:52、watch-menu.tsx:22 都是 call(pro-tester/watch)），宿主按 body.sessionId 取 store（watch-handlers.ts:17 + panel-deps.ts:135），缺了就经 home.ts:25 落进 NO_SESSION 桶——于是状态栏永远读 runs/__no-session__.json，读不到会话那一份；而 test/fix-watch.test.ts:36 却按 { sessionId: s } 建模。',
    fix: '三个调用点都带上会话 id：client.tsx 已有 currentSession()，把 call 收成「自动补 sessionId」的闭包（或 payload 传 { sessionId }），与 pro-tester/state 那条路一致。代价：watch-wire 的 call 需要注入会话取值函数，call 的调用点改 3 处。',
    test: '用界面上真实的 body（无 sessionId）调 watch 端点，断言会话里有修复时能读到 watching（现在 null）。',
    case: { code: caseCode('case-watch-bucket'), target: '.pro-tester/case/case-watch-bucket.test.ts', command: caseCmd('case-watch-bucket') },
    evidenceIndex: 19,
  },`;
must('const findings = [');
s = s.replace('const findings = [', blocker);

const oldSummary = s.match(/summary: '[^']*',/);
if (!oldSummary) throw new Error('summary anchor not found');
s = s.replace(oldSummary[0], `summary: '范围里的三条链路都跑过了。最重的一条：状态栏/段/段菜单读的是 NO_SESSION 桶（三个调用点都不带 sessionId），会话里正在修复时读到 null——这条进度显示实际上不工作（真机 runs/ 里也没有 __no-session__.json）；其次是职责形状：兜底与段的交接不是事务（容器卸载/换实例/段满时界面上什么都不剩）、显示与取数各有 2 个所有者（每 5 秒取两次、结果被丢）、同一句「修复完成」有 3 个所有者（芯片拼出两遍）、整条接线零测试引用，而 npm test 488 条全绿照不见这些。',`);

must('  commandsRun,\n  findings,\n};');
s = s.replace('  commandsRun,\n  findings,\n};', `  commandsRun,\n  findings,\n  notes: '范围：提交 5f250429（4 个文件）与 c68962fe（8 个文件）的实际改动，加上它们依赖的容器插件（profile 里装的那份 dsh-plugin-status-bar）。量具：仓库自带的 node:test（npm test 488 条全绿）+ 9 条我新写的用例（.pro-tester/case/），容器契约读它安装版的 README 与 client.js，cordis 的服务生命周期按联网检索到的官方口径（见 commandsRun 里那条 search.sh）。事实表照不出来的两处：(1) 事实说「没有在 3 个以上文件里反复被判的判别字段」，实测 src 里判 watching/finished/stopped 的有 6 个生产文件、14 处；(2) 事实说范围内没有持久化点，但派生的 run 文件是按会话分桶的，状态栏那条路读的是哪个桶才是这里最关键的一条。没能验证的：框架的 connection.rpc.call 是否会给 payload 补 sessionId（app.asar 不是可枚举目录）——按仓库自己的约定（面板每次调用都带会话 id、sessionIdOfPayload、其余端点都手传 sessionId）判断它不会补。',`);
writeFileSync('.pro-tester/build-json.mjs', s);
console.log('patched ok');
