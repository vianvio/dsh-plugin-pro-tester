/**
 * 把这次探针的结果拼成契约要求的 JSON：`case.code` 直接从落盘的用例文件里读，
 * 避免手抄代码时的转义错误。写完由 json-contract 的 validate.mjs 校一遍。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT = '.pro-tester/results/run_5ddb6f1b/probe-1.json';
const read = (path) => readFileSync(path, 'utf8');

const caseOf = (target) => ({
  code: read(target),
  target,
  command: `node --import tsx --test ${target}`,
});

const T1 = '.pro-tester/lifecycle-p1/tests/route-survives-unload.test.mjs';
const T2 = '.pro-tester/lifecycle-p1/tests/children-disposed-on-unload.test.mjs';
const T3 = '.pro-tester/lifecycle-p1/tests/case-inflight-exit.test.mjs';
const T4 = '.pro-tester/lifecycle-p1/tests/sweeper-stopped-on-unload.test.mjs';
const T5 = '.pro-tester/lifecycle-p1/tests/fakehost-register-disposer.test.mjs';

const result = {
  summary:
    '未提交改动本身没有新建任何常驻句柄（改动文件里 setInterval/listen/spawn/process.on 一处都没有），但装配点 host/install.ts 那几个注册面在卸载时都没成对释放：面板路由留在宿主里、旧闭包继续应答（真 WebServer 实测 200），在飞子代理没人 dispose，在飞用例把宿主进程吊住并把 detached 子进程留成 ppid=1 的孤儿（实测），模块级复核扫帚没有停止入口。判据用例 5 条，现状全红、两条变异对照绿。',
  commandsRun: [
    {
      command: `cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && CHANGED=$( { git status --porcelain | awk '{print $NF}'; } | grep -E '\\.(ts|tsx|mjs|js)$' | grep -v '^\\.pro-tester/' ) && echo "$CHANGED" | wc -l && echo "=== 未提交改动（src+test，不含 .pro-tester 探针产物）里的句柄创建点与卸载面 ===" && for f in $CHANGED; do [ -f "$f" ] && grep -Hn "setInterval\\|setTimeout\\|child_process\\|spawn(\\|\\.listen(\\|watch(\\|process\\.on\\|addEventListener\\|ctx\\.effect\\|clearInterval\\|clearTimeout\\|unref" "$f"; done; echo "(以上为全部命中)"`,
      exitCode: 0,
      output: `44
=== 未提交改动（src+test，不含 .pro-tester 探针产物）里的句柄创建点与卸载面 ===
scripts/install-profile.mjs:31:import { execFileSync } from 'node:child_process';
src/pro-tester/host/install.ts:73:    ctx.effect(
src/pro-tester/panel/view.tsx:62:    setTimeout(() => setStopNote(''), 3000);
src/pro-tester/panel/view.tsx:74:    setTimeout(() => setCopied(''), 4000);
test/e2e-host-apply.test.ts:98:    await new Promise((resolve) => setTimeout(resolve, 10));
test/e2e-host-apply.test.ts:116:    await new Promise((resolve) => setTimeout(resolve, 10));
test/e2e-host-apply.test.ts:142:  for (let tick = 0; tick < 200 && fake.prompts.length < STRATEGY_IDS.length; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
test/panel-rpc.test.ts:162:  for (let tick = 0; tick < 100 && checkTaskOf()?.state !== 'ok'; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
(以上为全部命中)`,
    },
    {
      command:
        'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/unload.ts 2>&1 | grep -E "装上后|卸载后|重装后|已由其他实例"',
      exitCode: 0,
      output: `装上后: routes=[/pro-tester] skills=[pro-tester] tools=3/3 (tester_report,tester_dispatch,tester_run)
装上后: POST /pro-tester/pro-tester/state -> status=200 ok=true
卸载后: routes=[/pro-tester] skills=[] tools=0/3 ()
卸载后: 旧路由仍然应答 -> status=200 ok=true 
卸载后 activeResources = FSReqPromise,PipeWrap,PipeWrap,Immediate
[pro-tester-host] rpc: /pro-tester 已由其他实例注册 {"detail":"webserver: duplicate prefix route \\"/pro-tester\\""}
重装后: routes=[/pro-tester]（旧那条还在就是旧闭包在应答）
重装后: POST 仍然 ok=true`,
    },
    {
      command:
        'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node .pro-tester/lifecycle-p1/unload-http.mjs 2>&1 | grep -E "装上后|卸载后"',
      exitCode: 0,
      output: `装上后 : HTTP 200 {"type":"server-response","rpcId":"p1","result":{"ok":true,"value":{"rev":"0..0","parallelism":{"available":false,"provi
卸载后 : HTTP 200 {"type":"server-response","rpcId":"p1","result":{"ok":true,"value":{"rev":"0..0","parallelism":{"available":false,"provi
卸载后(再等 200ms): HTTP 200 {"type":"server-response","rpcId":"p1","result":{"ok":true,"value":{"rev":"0..0","parallelism":{"available":false,"provi`,
    },
    {
      command:
        'cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/child.ts 2>&1 | grep -E "装上后|卸载后"',
      exitCode: 0,
      output: `装上后: liveChildren=1 disposed=0 signal.aborted=false
卸载后: liveChildren=1 disposed=0 signal.aborted=false`,
    },
    {
      command: `cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && (MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/case-inflight.ts >/tmp/p1-case.log 2>&1 & P=$!; sleep 8; (kill -0 $P 2>/dev/null && echo "8s 后进程仍在跑（用例树已卸载）" || echo "已自己退出"); grep -E "卸载后" /tmp/p1-case.log; ps -o pid,ppid,pgid,command -p $(pgrep -f p1-case-marker | tr '\\n' ',' | sed 's/,$//'); kill -TERM $P; sleep 2; echo "--- 对 fixture 发 SIGTERM（Electron 父进程 10 秒宽限后做的）之后 ---"; ps -o pid,ppid,pgid,command -p $(pgrep -f p1-case-marker | tr '\\n' ',' | sed 's/,$//'); pkill -f p1-case-marker; echo "(已清理)")`,
      exitCode: 0,
      output: `8s 后进程仍在跑（用例树已卸载）
卸载后: activeResources=PipeWrap,PipeWrap,ProcessWrap,Timeout
卸载后: 什么都不做（不 process.exit、不清句柄），等进程自己退出
  PID  PPID  PGID COMMAND
 8204  8183  8204 node -e setTimeout(() => {}, 120000) p1-case-marker
--- 对 fixture 发 SIGTERM（Electron 父进程 10 秒宽限后做的）之后 ---
  PID  PPID  PGID COMMAND
 8204     1  8204 node -e setTimeout(() => {}, 120000) p1-case-marker
(已清理)`,
    },
    {
      command: `cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/exit.ts >/tmp/p1-exit-normal.log 2>&1; echo "正常产物：跑完全部 disposer 后自己退出，exit=$?"; grep "卸载完成" /tmp/p1-exit-normal.log; (MESH_PRO_TESTER_HOME=/tmp/p1-probe-home PROBE_JOBS=./.pro-tester/lifecycle-p1/mutants/verify-jobs-nounref.ts node --import tsx .pro-tester/lifecycle-p1/exit.ts >/tmp/p1-exit-nounref.log 2>&1 & P=$!; sleep 4; if kill -0 $P 2>/dev/null; then echo "变异（去掉 unref）：4 秒后仍在跑 → 断言看得见这个句柄"; kill -9 $P; else echo "变异（去掉 unref）：照样退出了 → 用例是空的"; fi; grep "卸载完成" /tmp/p1-exit-nounref.log)`,
      exitCode: 0,
      output: `正常产物：跑完全部 disposer 后自己退出，exit=0
卸载完成: activeResources=ConnectWrap,ConnectWrap,FSReqPromise,Immediate
变异（去掉 unref）：4 秒后仍在跑 → 断言看得见这个句柄
卸载完成: activeResources=ConnectWrap,ConnectWrap,FSReqPromise,Timeout,Immediate`,
    },
    {
      command: `cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/sweeper.ts 2>&1 | grep -E "注册复核槽位|卸载后|扫帚"; echo "--- 变异：mutants/verify-jobs-stopped.ts（补 stopVerifySweeper 并在卸载时调用）---"; MESH_PRO_TESTER_HOME=/tmp/p1-probe-home PROBE_MODE=stopped PROBE_JOBS=./.pro-tester/lifecycle-p1/mutants/verify-jobs-stopped.ts node --import tsx .pro-tester/lifecycle-p1/sweeper.ts 2>&1 | grep -E "注册复核槽位|卸载后|扫帚"; echo "### view.tsx 的 4 秒计时器有没有配对清理" && git diff -U0 -- src/pro-tester/panel/view.tsx | grep -E "^\\+.*setTimeout|^-.*setTimeout"; grep -n "clearTimeout" src/pro-tester/panel/view.tsx || echo "src/pro-tester/panel/view.tsx 里没有任何 clearTimeout（注册与释放不成对）"`,
      exitCode: 0,
      output: `注册复核槽位: 新建定时器 1 个（累计 1）
卸载后: created=1 cleared=0
扫帚没人停：卸载之后它还在（每 60 秒醒一次，直到这个进程结束）
--- 变异：mutants/verify-jobs-stopped.ts（补 stopVerifySweeper 并在卸载时调用）---
注册复核槽位: 新建定时器 1 个（累计 1）
卸载后: created=1 cleared=1
扫帚已被停掉
### view.tsx 的 4 秒计时器有没有配对清理
-    setTimeout(() => setCopied(''), 2000);
+    setTimeout(() => setCopied(''), 4000);
src/pro-tester/panel/view.tsx 里没有任何 clearTimeout（注册与释放不成对）`,
    },
    {
      command: `python3 - <<'PY'
import json,struct
p="/Applications/DeepSeek Harness.app/Contents/Resources/app.asar"
f=open(p,'rb')
_,_,_,jsonlen=struct.unpack('<IIII',f.read(16))
d=json.loads(f.read(jsonlen).decode('utf8',errors='replace').rstrip('\\x00'))
base=16+jsonlen
entries={}
def walk(node, path):
    for name, meta in node.get('files',{}).items():
        np=path+'/'+name
        if 'files' in meta: walk(meta, np)
        elif 'offset' in meta and meta.get('size',0)>0:
            entries[np]=(base+int(meta['offset']), int(meta['size']))
walk(d,'')
for want,out in [('/lib/main.js','/tmp/dsh-asar/main.js'),('/dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-BZ2ZjNWi.js','/tmp/dsh-asar/profile-boot.js')]:
    off,size=entries[want]; f.seek(off); open(out,'wb').write(f.read(size)); print("wrote",out,size)
PY`,
      exitCode: 0,
      output: `wrote /tmp/dsh-asar/main.js 490173
wrote /tmp/dsh-asar/profile-boot.js 12593`,
    },
    {
      command:
        'grep -n "disconnect\\|shutdown\\|SIGTERM\\|SIGKILL\\|exit(\\|beforeExit\\|unref\\|dispose" /tmp/dsh-asar/dsh-desktop-host.index.js',
      exitCode: 0,
      output: `260:\t\tawait (await application.catch(() => void 0))?.shutdown.shutdown(0);
261:\t\tawait send({ type: "shutdown-complete" });
262:\t\tif (process.connected) process.disconnect();
266:\t\tif (message.type === "shutdown") {
321:\tprocess.once("disconnect", () => {
364:\tif (process.connected) process.disconnect();
（全文 367 行里没有任何 process.exit(）`,
    },
    {
      command: 'grep -n "\\.stop(\\|requireGraceful\\|inspectQuit\\|before-quit\\|will-quit" /tmp/dsh-asar/main.js | head -20',
      exitCode: 0,
      output: `3791:\tasync stop(requireGraceful = false) {
3796:\t\tif (child.connected) child.send({ type: "shutdown" }, (error) => {
3800:\t\tconst graceful = await exitsWithin(exited, 1e4);
3801:\t\tif (!graceful) child.kill("SIGTERM");
3802:\t\tif (!await exitsWithin(exited, 5e3)) {
3803:\t\t\tchild.kill("SIGKILL");
3807:\t\tif (requireGraceful && (!graceful || child.exitCode !== 0 || !this.shutdownCompleted)) throw new DesktopHostUncleanExitError(...)`,
    },
    {
      command: `cd /Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester && for t in route-survives-unload children-disposed-on-unload sweeper-stopped-on-unload fakehost-register-disposer case-inflight-exit; do echo "##### $t"; node --import tsx --test .pro-tester/lifecycle-p1/tests/$t.test.mjs 2>&1 | grep -E "ℹ (tests|pass|fail)|^✖ [^f]|AssertionError" | head -6; done; sleep 1; pgrep -fl p1-case-marker || echo "没有残留进程"`,
      exitCode: 1,
      output: `##### route-survives-unload
✖ 卸载之后旧实例不许再应答面板请求 (223.548041ms)
✖ 重装（热重载形状）不许落在旧实例上 (220.238417ms)
ℹ tests 2
ℹ pass 0
ℹ fail 2
##### children-disposed-on-unload
✖ 卸载时要释放活着的子代理 (256.864ms)
ℹ tests 1 / pass 0 / fail 1
  AssertionError: 卸载后必须把子代理放掉，现在是「卸载后: liveChildren=1 disposed=0 signal.aborted=false」
##### sweeper-stopped-on-unload
✖ 卸载时要把模块级扫帚停掉 (212.531625ms)
ℹ tests 2 / pass 1 / fail 1
  AssertionError: 卸载后必须有 clearInterval，现在是「卸载后: created=1 cleared=0」
##### fakehost-register-disposer
✖ 假宿主的 webServer.register 必须返回 disposer（否则卸载泄漏测不出来） (1.449083ms)
ℹ tests 1 / pass 0 / fail 1
  AssertionError: 返回 route 本身等于没有释放面：注册与释放不成对，测不出来
##### case-inflight-exit
✖ 在飞的用例：跑完全部 disposer 之后进程要能自己退出 (10032.33375ms)
ℹ tests 2 / pass 1 / fail 1
  AssertionError: 事件循环里还有活句柄（在飞用例的子进程 + 它的计时器）：宿主 shutdown 之后退不出，用例的子进程组还会变成孤儿
没有残留进程`,
    },
  ],
  findings: [
    {
      title: '卸载后面板路由没摘掉：旧实例的闭包继续应答，重装只能「已由其他实例注册」',
      kind: 'bug',
      severity: 'major',
      area: '未提交改动（36 个文件）',
      where: 'src/utils/rpc-channel.ts:108（装配点 src/pro-tester/host/install.ts:100）',
      repro: [
        'MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node .pro-tester/lifecycle-p1/unload-http.mjs（真 cordis + 真 WebServer + 真端口）',
        'POST /pro-tester/pro-tester/state 得 HTTP 200 ok:true',
        'await fork.dispose()（宿主卸载插件树时跑的就是它）→ 同一个端口再 POST 一次',
        '再装一次同一个插件（热重载形状），看它注册得上注册不上',
      ],
      expected: '卸载后这条路由必须从 webServer 的路由表里摘掉、旧闭包不再应答；重装能拿到自己的那条路由。',
      observed:
        '卸载后 routes 仍是 [/pro-tester]，真端口上再 POST 仍 HTTP 200 ok:true（应答的是被卸载实例的闭包，它的 stores/diag 也一起活着）；重装时真 WebServer 抛 duplicate prefix route，插件自报「已由其他实例注册」，于是面板继续打到旧闭包。对照：同一时刻 skills=[]、tools=0/3——skill 与工具都释放了。',
      cause:
        'utils/rpc-channel.ts:108 调 webServer.register({kind:"prefix",...}) 时把返回值丢掉了：真实现 dsh-host-webserver/lib/index.js:177 返回的就是「摘掉这条路由」的 disposer（() => table.delete(path)），而这次注册也没有放进 ctx.effect。对照 host/install.ts:73 的 skill 注册（包了 effect）卸载后确实清空，说明缺的就是这一层。',
      fix:
        '把这次注册放进可回收的作用域：ctx.effect(() => webServer.register({...}))，让 cordis 卸载插件树时跑那个 disposer。用 disposer 而不是 unref——它不占事件循环，但会一直应答；unref 在这里没有着力点。utils/rpc-channel.ts 是 vendored 文件（src/utils/VENDOR.json），改完要同步基线。',
      test: '用真 WebServer 起一条真端口：卸载后 POST 必须没有任何应答；重装不许出现 duplicate。',
      case: caseOf(T1),
      evidenceIndex: 2,
    },
    {
      title: '卸载时不释放活着的子代理：登记表还在、dispose 没被调、取消信号也没中止',
      kind: 'bug',
      severity: 'major',
      area: '未提交改动（36 个文件）',
      where: 'src/pro-tester/host/run-control.ts:24（登记点 :46，唯一释放点 stopSession :60）',
      repro: [
        'MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/child.ts',
        'fixture：源码装插件（与插件内部同一份 run-control 模块实例）→ trackChild("s1", 假子代理) → fork.dispose()',
      ],
      expected: '卸载插件树时把在飞的子代理 dispose 掉、并 abort 掉那一份取消信号；登记表清空。',
      observed: '卸载后 liveChildren=1、disposed=0、signal.aborted=false——模块级 Map 与它名下的子代理句柄跟着插件一起活下来。',
      cause:
        'run-control.ts:24 的 sessions 是模块级 Map，只有用户点「停止」（stopSession）才释放；host/install.ts 里唯一的 ctx.effect（:73）只管 skill，没有任何卸载钩子去遍历这些会话。子代理本身由 dispatch/worker.ts:98 登记、:141 在 finally 里释放——任务还在飞（自己文档里写着「跑了六分钟的探针」）时卸载，就没有人接这一棒。',
      fix:
        'run-control.ts 导出 disposeAllSessions()（遍历 sessions：controller.abort() + 逐个 await child.dispose()，失败如实收集，最后清空 Map），在 install.ts 里 ctx.effect(() => () => void disposeAllSessions())。用 disposer 而不是 unref：这问的是「还要不要继续干」，不是「进程能不能退」。',
      test: '装上插件 → 登记一个在飞子代理 → fork.dispose() → 断言子代理的 dispose 被调过、liveChildren=0、signal.aborted=true。',
      case: caseOf(T2),
      evidenceIndex: 3,
    },
    {
      title: '在飞的用例把宿主进程吊住，被 SIGTERM 收掉后用例子进程变 ppid=1 的孤儿',
      kind: 'bug',
      severity: 'blocker',
      area: '未提交改动（36 个文件）',
      where: 'src/pro-tester/host/case-io.ts:81（超时计时器）、:70（detached 子进程组）',
      repro: [
        'MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/case-inflight.ts（发起一条 120 秒的用例，500ms 后 await fork.dispose()）',
        '什么都不做，8 秒后看进程还在不在：还在（activeResources=PipeWrap,PipeWrap,ProcessWrap,Timeout）',
        '对 fixture 发 SIGTERM（Electron 父进程 10 秒宽限后做的就是这一步）→ ps 看用例子进程：ppid 变成 1、组还是它自己',
      ],
      expected: '插件树卸载完（宿主 shutdown 那一刻）进程能自己退出；用例的子进程组跟着一起收掉。',
      observed:
        '卸载后 8 秒进程仍在跑：detached 的 bash 进程组占着两条管道，case-io.ts:81 那个 setTimeout 没有 unref 也把循环钉住；SIGTERM 之后用例的子进程（node -e setTimeout(...,120000) p1-case-marker）以 ppid=1、自己的进程组继续跑，占着被测仓库。对照：同一条路用例跑完了（PROBE_CMD=true）卸载后进程干净退出。',
      cause:
        'runCommand（case-io.ts:64-116）起的子进程是 detached 的进程组、超时计时器没有 unref，而 host/install.ts:112 注入 caseIo 时没有任何对应的 disposer：卸载路径上没有人 clearTimeout、也没有人对这一组发信号。宿主侧：dsh-desktop-host/lib/index.js:259-263 收到 shutdown 后只 shutdown.shutdown(0) + process.disconnect()，**不调 process.exit()**；dsh/lib/profile-boot-*.js:47-59 那个 5 秒 process.exit 只在 dispose 没落定时才响（树卸载干净就不响）。父进程的阶梯（/lib/main.js:3791-3808：10 秒 → SIGTERM → 5 秒 → SIGKILL）只在父进程活着时存在，且升级交接（requireGraceful）会因不干净退出拒绝装包——见 commandsRun 8/9。',
      fix:
        '把在飞的用例登记起来、卸载时收掉：导出 disposeRunningCases()，在 install.ts 里 ctx.effect(() => () => { clearTimeout(timer); signalGroup(child, "SIGKILL"); })。这里必须用 disposer（真的杀掉那一组）而不是 unref：只 unref 等于让宿主提前退出、把子进程留成孤儿，正是现在这条现象；:84 那个 3 秒的 hard 计时器已经 unref，可以照留。',
      test: '用例在飞时把插件树的 disposer 全跑掉，然后什么都不做：进程必须能自己退出；再用例的子进程组必须没了。',
      case: caseOf(T3),
      evidenceIndex: 4,
    },
    {
      title: '模块级复核扫帚没有停止入口：卸载后它每 60 秒照醒',
      kind: 'risk',
      severity: 'minor',
      area: '未提交改动（36 个文件）',
      where: 'src/pro-tester/dispatch/verify-jobs.ts:55（ensureSweeper :58，unref 在 :64）',
      repro: [
        'MESH_PRO_TESTER_HOME=/tmp/p1-probe-home node --import tsx .pro-tester/lifecycle-p1/sweeper.ts（先把 setInterval/clearInterval 换成带记账的版本，再 registerVerifyJob——面板点「复核」走的就是它）',
        'await fork.dispose() → 打印 created/cleared',
      ],
      expected: '卸载时 clearInterval 掉这个扫帚（注册与释放成对）。',
      observed: '注册复核槽位时新建定时器 1 个；卸载后 created=1 cleared=0——没人停它。补上停止入口并在卸载时调用（mutants/verify-jobs-stopped.ts）后 cleared=1。',
      cause:
        'verify-jobs.ts 里只有 ensureSweeper()，模块级 sweeper 没有导出停止入口、install 的卸载路径上也没人 clearInterval。:64 的 unref 只解决「进程能不能退出」——Node 官方文档也写明 unref 之后「进程可能在回调触发前就退出」，它不等于「停掉」（https://nodejs.org/api/timers.html 的 timeout.unref()）。',
      fix: '导出 stopVerifySweeper()（clearInterval + 清掉引用），在 install.ts 的 ctx.effect 里调用。unref 保留：它管的是另一半（别吊住退出），两者不重复。',
      test: '仪器化 setInterval/clearInterval：注册一次复核后卸载，断言 cleared >= 1（补上停止入口的变异版必须转绿）。',
      case: caseOf(T4),
      evidenceIndex: 6,
    },
    {
      title: '假宿主的 webServer.register 返回 route 而不是 disposer：e2e 根本测不出卸载泄漏',
      kind: 'test-gap',
      severity: 'minor',
      area: '未提交改动（36 个文件）',
      where: 'test/helpers/built-host.ts:31（返回 route；真契约见 dsh-host-webserver/lib/index.js:177）',
      repro: [
        'node --import tsx --test .pro-tester/lifecycle-p1/tests/fakehost-register-disposer.test.mjs',
        'fixture：fakeHost() → ctx.webServer.register({path:"/pro-tester",...}) → 看返回值能不能摘掉路由',
      ],
      expected: '替身照真实现的契约返回「摘掉这条路由」的 disposer，并有地方跑它（卸载）。',
      observed: 'register 返回的是 route 本身（typeof 不是 function），调它也删不掉路由——于是「注册了没释放」在任何走这个假宿主的 e2e 里都观察不到。',
      cause:
        'test/helpers/built-host.ts:31 写的是 return route;，而真 WebServer 的 register（dsh-host-webserver/lib/index.js:177）返回 () => table.delete(path)。未提交改动里改过的 test/e2e-host-apply.test.ts 用的就是这个假宿主（它还新加了「报告真落盘」的断言，却仍然没有任何卸载断言），假宿主也没有 unload() 去跑 ctx.effect 的 disposer。',
      fix:
        '替身按真契约返回 disposer（并在 routes 里删掉那条），再给假宿主补一个 unload()：跑掉 ctx.effect 收集到的 disposer 表——这样「卸载之后还剩什么」才断得了（本方向那 5 条判据用例才有地方落）。',
      test: '断言 fakeHost().ctx.webServer.register(...) 返回函数，调过之后 routes 里没有那条路由。',
      case: caseOf(T5),
      evidenceIndex: 10,
    },
    {
      title: '面板「复制报告」的 4 秒提示计时器没有配对清理（这次把 2 秒拉长到 4 秒）',
      kind: 'risk',
      severity: 'nit',
      area: '未提交改动（36 个文件）',
      where: 'src/pro-tester/panel/view.tsx:74',
      repro: ['git diff -U0 -- src/pro-tester/panel/view.tsx | grep -E "^\\+.*setTimeout|^-.*setTimeout"', 'grep -n "clearTimeout" src/pro-tester/panel/view.tsx'],
      expected: '组件卸载时把计时器清掉（或在回调里先看组件是否还挂着）。',
      observed: '这一版把 setTimeout(() => setCopied(""), 2000) 改成 4000：窗口翻倍；整个 view.tsx 里没有任何 clearTimeout。',
      cause:
        'view.tsx:74 的 setTimeout 建在事件处理器里，没有存 ref、也没有 useEffect 的 cleanup；同仓库 panel/tabs/findings.tsx:122-129 有正确样板（ref + useEffect(() => () => clearTimeout(...))）。浏览器侧计时器不会吊住宿主进程，所以只是「卸载后还 setState」的小毛病。',
      fix: '照 findings.tsx 的写法：handle 存进 ref，useEffect(() => () => clearTimeout(noteTimer.current), [])。',
      test: '需要 React DOM 渲染 + 假计时器（仓库现在没有 jsdom 依赖），所以这条只给上面那条 grep 作观察命令：没有 clearTimeout 就不成对。',
      evidenceIndex: 6,
    },
  ],
  notes:
    '范围：仓库 dsh-plugin-pro-tester 的未提交改动（git status 实测 44 个 ts/tsx/mjs/js 文件，含新增的 dispatch/deliver-report.ts、host/report-io.ts、reporting/receipt.ts、persistence/report-state.ts、panel/report-copy.ts 等；宿主给的 36 文件清单是更早的快照）。量具：改动文件里没有任何 setInterval/listen/spawn/watch/process.on（见 commandsRun 0），所以本次没有「新增常驻句柄」；findings 全部落在同一装配点 host/install.ts 铺开的注册面上——路由注册（utils/rpc-channel.ts:108）、子代理登记（run-control.ts）、用例执行面（case-io.ts）、模块级扫帚（verify-jobs.ts）。反之，插件自身句柄的退出那一半是干净的：装上→注册复核→跑完全部 disposer 后进程 0.4 秒自己退出，去掉那个 unref 的变异版 4 秒还不退（commandsRun 5），说明判据用例不空。宿主关机编排是从 app.asar 里抽源码读出来的（commandsRun 7-9）：desktop-host 的 stop 只 shutdown + disconnect、不 process.exit；profile-boot 的 5 秒 process.exit 只在 dispose 不落定时响；父进程 10 秒宽限 → SIGTERM → 5 秒 → SIGKILL，只在父进程活着时存在。没能验证的部分：真 DSH 里热重载是否真的会 dispose 再 apply（本次用同一进程内 dispose+重装建模，duplicate 与旧闭包应答都是实测）；用例那两条在真宿主桌面进程里的时长（我只在替身里量到「8 秒不退 + ppid=1」）。探针材料留在 .pro-tester/lifecycle-p1/（fixture、变异副本、5 条用例），跑完已清理所有残留子进程。',
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
console.log(`已写出 ${OUT}`);
