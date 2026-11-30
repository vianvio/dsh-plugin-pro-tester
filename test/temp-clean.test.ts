/**
 * 收尾清理 + 缩写命令标注。
 *
 * 两件事都是真实记录逼出来的：
 *
 * * **清理**：一次分派会在被测仓库里留 `.pro-tester/`（自校草稿 + 跑用例的用例文件），并在 DSH 的
 *   会话目录下留一份探针会话记录。结果（证据、发现、用例代码）已经落进 run 了，留下的是纯占用——
 *   实测四个项目各留一个 `.pro-tester/`，159 个探针会话目录约 30 MB。
 * * **缩写命令**：30 条检索命令里 18 条被探针写成 `…/skills/…`、`<包名>/skills/…`、"… 的 xxx/search.sh"——
 *   报告里谁都跑不起来，而"照着能复现"正是证据的硬要求。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupProbeArtifacts } from '../src/pro-tester/host/temp-clean.js';
import { describeCleanup, formatBytes, isAbbreviatedCommand } from '../src/pro-tester/domain/temp-files.js';
import { evidenceBlock } from '../src/pro-tester/reporting/blocks.js';

/** 造一个"被测仓库 + 探针临时文件"的现场（会话根是 `<DSH_HOME>/sessions`，与 DSH 的真实布局一致）。 */
function scene(runId = 'run_1'): { repo: string; home: string; sessionsRoot: string; sessionId: string } {
  const repo = mkdtempSync(join(tmpdir(), 'clean-repo-'));
  const temp = join(repo, '.pro-tester');
  mkdirSync(join(temp, 'results', runId), { recursive: true });
  writeFileSync(join(temp, 'results', runId, 'probe-1.json'), '{"findings":[]}');
  writeFileSync(join(temp, 'f_abc.test.mjs'), '// 用例');
  const home = mkdtempSync(join(tmpdir(), 'clean-home-'));
  const sessionsRoot = join(home, 'sessions');
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  mkdirSync(join(sessionsRoot, '--Users-vian-Documents-projects-demo--', sessionId), { recursive: true });
  writeFileSync(join(sessionsRoot, '--Users-vian-Documents-projects-demo--', sessionId, 'session.v4.jsonl.zstd'), 'x'.repeat(2048));
  return { repo, home, sessionsRoot, sessionId };
}

test('清理：删掉这次的草稿、用例文件与探针会话记录，并如实报出释放的体积', async () => {
  const { repo, home, sessionsRoot, sessionId } = scene();
  process.env.DSH_HOME = home; // 会话根 = <DSH_HOME>/sessions（没有 DSH_HOME 就退回 ~/.dsh）
  try {
    const report = await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [sessionId], caseFiles: true });
    assert.deepEqual(report.errors, [], '正常场景不该有失败');
    assert.ok(report.removed.some((path) => path.includes('results/run_1')), '草稿目录要删掉');
    assert.ok(report.removed.some((path) => path.endsWith('.test.mjs')), '跑用例落盘的用例文件也要删掉');
    assert.deepEqual(report.removedSessions, [sessionId], '探针会话记录要删掉');
    assert.ok(report.bytes >= 2048, `释放的体积要算出来（实际 ${report.bytes}）`);
    assert.equal(existsSync(join(repo, '.pro-tester')), false, '空的 .pro-tester 也要收掉：留个空目录同样是在别人仓库里留东西');
    assert.equal(existsSync(join(sessionsRoot, '--Users-vian-Documents-projects-demo--', sessionId)), false);
    assert.match(describeCleanup(report), /清掉 \d+ 个中间文件（[\d.]+ (B|KB|MB)）/, '时间线那句话里要有体积');
  } finally {
    delete process.env.DSH_HOME;
  }
});

test('报告：**批次收尾不碰，清空才清**（报告里的复现命令还指着它，删了就跑不起来了）', async () => {
  const { repo, home, sessionsRoot, sessionId } = scene();
  process.env.DSH_HOME = home;
  try {
    // 落一份报告（与真实落点一致：`<范围根>/.pro-tester/reports/<run id>.md`）。
    const reports = join(repo, '.pro-tester', 'reports');
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(reports, 'run_1.md'), '# 报告\n');

    // 批次收尾（`caseFiles: true`）：**报告必须留着**——这是"证据要能照着跑"的硬要求。
    await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [], caseFiles: true });
    assert.equal(existsSync(join(reports, 'run_1.md')), true, '批次收尾不许删报告');

    // 「清空」（`reportFiles: true`）：整份 `.pro-tester/` 一起走，空目录也收掉。
    const cleared = await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [], caseFiles: true, reportFiles: true });
    assert.ok(cleared.removed.some((path) => path.includes('reports')), '清空要说清删了报告');
    assert.equal(existsSync(join(repo, '.pro-tester')), false, '清空之后 .pro-tester/ 不该留下（它挡掉了"空目录一并收掉"那句）');
  } finally {
    delete process.env.DSH_HOME;
  }
});

test('清理：别的东西一件不碰（插件自己的 run 与证据是产品数据），跳过与失败都如实说', async () => {
  const { repo, home, sessionsRoot, sessionId } = scene();
  process.env.DSH_HOME = home;
  try {
    // 用户自己的文件与插件的状态目录混在一起：只认 .pro-tester/ 与探针会话 id。
    const keep = join(repo, '.pro-tester-keepme.txt');
    writeFileSync(keep, 'keep');
    const report = await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [sessionId, 'no-such-session'], caseFiles: false });
    assert.ok(existsSync(keep), '不在 .pro-tester/ 里的文件不许动');
    assert.ok(report.skipped.some((line) => line.includes('no-such-session')), '找不到的会话要写进 skipped（而不是假装删了）');
    assert.equal(report.removedSessions.length, 1, '只删真的存在的那一个');
    const withCase = await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [], caseFiles: false });
    assert.deepEqual(withCase.skipped.filter((line) => line.includes('没给范围根')), [], '给了范围根就不该说没给');
    assert.match(describeCleanup({ removed: [], removedSessions: [], bytes: 0, errors: [], skipped: [] }), /没有需要清理的/);
  } finally {
    delete process.env.DSH_HOME;
  }
});

test('留痕排查：两个环境变量各自跳过一次清理，并写清为什么', async () => {
  const { repo, home, sessionsRoot, sessionId } = scene();
  process.env.DSH_HOME = home;
  process.env.DSH_PRO_TESTER_KEEP_TEMP = '1';
  process.env.DSH_PRO_TESTER_KEEP_PROBE_SESSIONS = '1';
  try {
    const report = await cleanupProbeArtifacts({ runId: 'run_1', scopeRepo: repo, probeSessionIds: [sessionId], caseFiles: true });
    assert.deepEqual(report.removed, []);
    assert.deepEqual(report.removedSessions, []);
    assert.equal(report.skipped.length, 2, '两个跳过原因都要写出来');
    assert.ok(existsSync(join(repo, '.pro-tester', 'results', 'run_1', 'probe-1.json')));
    assert.ok(existsSync(join(sessionsRoot, '--Users-vian-Documents-projects-demo--', sessionId)));
  } finally {
    delete process.env.DSH_HOME;
    delete process.env.DSH_PRO_TESTER_KEEP_TEMP;
    delete process.env.DSH_PRO_TESTER_KEEP_PROBE_SESSIONS;
  }
});

test('缩写命令要认出来（报告里当场标"不可复跑"），完整命令不许误伤', () => {
  const abbreviated = [
    'bash "…/skills/web-info-search/search.sh" "查询词"',
    'bash <dsh-plugin-pro-tester>/skills/web-info-search/search.sh "查询词"',
    'bash .pro-tester 的 web-info-search/search.sh "查询词"',
    'bash $REPO/skills/x.sh',
  ];
  for (const command of abbreviated) assert.equal(isAbbreviatedCommand(command), true, `该认出来：${command}`);
  const fine = [
    'bash /Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-pro-tester/skills/web-info-search/search.sh "查询词" --count 5',
    'node --import tsx --test test/x.test.ts',
    'grep -rn "TODO" src/',
  ];
  for (const command of fine) assert.equal(isAbbreviatedCommand(command), false, `不许误伤：${command}`);

  // 报告里的证据块要带上那句话（判据与面板同一份）。
  const lines = evidenceBlock([{ id: 'ev_1', command: abbreviated[0]!, output: '命中 3 条', exitCode: 0, at: 1, source: 't_1' } as never]);
  assert.ok(lines.some((line) => line.includes('命令被缩写过')), '报告里要标出来');
  const clean = evidenceBlock([{ id: 'ev_2', command: fine[0]!, output: 'ok', exitCode: 0, at: 1, source: 't_1' } as never]);
  assert.ok(!clean.some((line) => line.includes('命令被缩写过')), '完整命令不加这句');
});

test('体积说成人话（时间线、报告共用一份）', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
});

test('清空是"这份 run 彻底不要了"的时刻：这时连用例文件一起清（批次收尾时不动它）', async () => {
  const { panelDeps } = await import('./helpers/panel-deps.js');
  const { panelHandlers } = await import('../src/pro-tester/panel-rpc/handlers.js');
  const { createRun } = await import('../src/pro-tester/persistence/mutations.js');
  const deps = panelDeps('clear-cleanup');

  // 造一份"已经跑过一次"的 run：清空要能从中拿到 runId / 范围根 / 探针会话 id。
  // **不走「新建」端点**：那个端点会顺手派探针（新建 = 开始），后台那一批的收尾清理会与本用例抢同一份 store。
  const run = createRun('清空清理', { paths: ['src'] });
  // 现场按**真 run id** 摆：草稿目录名对不上就说明不了"清的是这一次的"。
  const { repo, home, sessionsRoot, sessionId } = scene(run.id);
  process.env.DSH_HOME = home;
  try {
    run.scope.repo = repo;
    run.tasks.push({ id: 't_1', label: '探针', area: 'a', prompt: 'p', provider: 'spawn', state: 'ok', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 1, childId: sessionId } as never);
    deps.store.set(run);

    const calls: { caseFiles?: boolean; runId: string; probeSessionIds?: string[] }[] = [];
    (deps as unknown as Record<string, unknown>).cleanup = async (request: { caseFiles?: boolean; runId: string; probeSessionIds?: string[] }) => {
      calls.push(request);
      // 用真的清理实现，才能断言文件真的没了（这里验的是"清空这条路把它交出去了 + 交对了参数"）。
      return cleanupProbeArtifacts({ ...request, scopeRepo: repo, caseFiles: true });
    };

    const reply = (await panelHandlers['pro-tester/clear']!({ sessionId: 's_1' }, { ...deps, log: () => undefined, sessionCwd: () => repo } as never)) as { cleared: boolean; cleanup?: string };
    assert.equal(reply.cleared, true);
    assert.equal(calls.length, 1, '清空要走一次收尾清理');
    assert.equal(calls[0]!.caseFiles, true, '清空时**连用例文件一起清**（run 没了，复现命令也无从谈起）');
    assert.ok(calls[0]!.probeSessionIds?.includes(sessionId), '探针会话记录也在这次清理里');
    assert.equal(existsSync(join(repo, '.pro-tester')), false, '清空之后 .pro-tester/ 整份不该留下');
    assert.equal(existsSync(join(sessionsRoot, '--Users-vian-Documents-projects-demo--', sessionId)), false, '探针会话记录也要清掉');
    assert.match(String(reply.cleanup), /清掉/, '回执里要说清清了什么');
  } finally {
    delete process.env.DSH_HOME;
  }
});
