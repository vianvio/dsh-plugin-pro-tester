/**
 * **运行时**判据：被 `.gitignore` 的目录会不会进范围、进事实、进探针提示词。
 *
 * # 为什么要单独一条"运行时"的测试，而不是再加一条源码单测
 *
 * 源码单测只能证明"判据函数在进程里跑得对"。它证明不了另外三件更容易坏的事：
 *
 * 1. **装的是哪一份**：宿主加载的是构建产物 `lib/index.js`（桌面端禁了 loader 缓存清理，改了要重启），
 *    源码绿而产物旧是常态；
 * 2. **真链路有没有绕过去**：事实采集（`analysis/collect.ts`）与范围解析（`analysis/scope.ts`）是
 *    两条路，判据加在走查里、而某条路自己拼文件清单，源码单测照样绿；
 * 3. **这一刻的环境**：`git` 取不到时会不会**静默降级**成"什么都不忽略"——这类降级只有真跑看得见。
 *
 * 所以这里走 `lib/index.js` + 一个最小假宿主 + 真面板端点 + 假子代理（只换模型那一层），
 * **断言打在探针真收到的提示词上**：被 ignore 的路径出现在提示词里，就是这条链没守住。
 *
 * 假子代理换掉的只有模型：范围解析、事实采集、提示词构造、证据归档都是真的那一份。
 *
 * # 今天这条是**红的**
 *
 * 现状（2026-10-15 实测）：`analysis/fs.ts` 的目录走查只看 `SKIP_DIRS` 与"名字以 `.` 开头"，
 * 从不读 `.gitignore`。于是 `tmp-scratch/`（非隐藏、被 ignore）会进 `tests` 那份事实的
 * "没有任何测试引用过的源文件"——探针拿到的输入里就带着一个用户已经声明不要的文件。
 * 修好之后（走查接一个 `git check-ignore` 判据）这条自动转绿，不需要改测试。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeHost, invoker, loadBuiltHost } from './helpers/built-host.js';
import { fakeParent } from './helpers/subagents.js';
import { makeRepo } from './helpers/git-repo.js';

/** 被 ignore 的文件里放一个唯一串：它出现在提示词里，就说明这个文件真的被喂给了探针。 */
const CANARY = 'GITIGNORE_CANARY_9f3c';
/** 没被 ignore 的文件：**探针必须看得见它**。用它给这条测试做真值锚，免得"探针什么都没收到"也算绿。 */
const REAL = 'src/changed.ts';
/** 被 ignore 的目录（**名字不带点**：所以"隐藏目录一律跳"这条兜不住它）。 */
const IGNORED = 'tmp-scratch';

const write = (root: string, name: string, content: string): void => {
  mkdirSync(join(root, name.split('/').slice(0, -1).join('/')), { recursive: true });
  writeFileSync(join(root, name), content);
};

interface ProbeRun {
  /** 每个探针真收到的提示词。 */
  prompts: string[];
  /** `git check-ignore` 对这个目录的结论（空 = 没被 ignore，那这条夹具本身是错的）。 */
  ignoredByGit: string;
}

/** 起一次真跑：真仓库 → 真产物 → 真面板端点 → 探针（子代理是假缝）。 */
async function runOnce(t: { skip: (reason?: string) => void }): Promise<ProbeRun> {
  const host = await loadBuiltHost();
  if (!host) {
    t.skip('还没跑 npm run build（lib/index.js 不在）——运行时判据必须打在产物上');
    throw new Error('unreachable');
  }

  const repo = makeRepo('runtime-gitignore-');
  write(repo.root, '.gitignore', `${IGNORED}/\ngenerated-assets/\n`);
  write(repo.root, 'src/real.ts', 'export const real = 1;\n');
  repo.commit('基线');
  // 被 ignore 的生成/临时代码 + 一处正常改动（正常改动的文件必须在探针的输入里，见 REAL）。
  write(repo.root, `${IGNORED}/junk.ts`, `export const ${CANARY} = 1;\n`);
  write(repo.root, REAL, 'export const changed = 2;\n');

  const prompts: string[] = [];
  const seam = {
    list: () => ['spawn'],
    start: async (_provider: string, request: { label?: string; prompt?: unknown[] }) => {
      prompts.push(String((request.prompt?.[0] as { text?: unknown } | undefined)?.text ?? ''));
      return {
        id: `${request.label}-id`,
        result: Promise.resolve({ stopReason: 'completed', structured: { summary: 'ok', commandsRun: [], findings: [] } }),
        dispose: async () => undefined,
      };
    },
  };
  // 面板那条路按会话 id 拿活 Agent（`agents.get(SessionId(id))`），拿不到就不派探针——那就什么都没验到。
  const parent = { ...fakeParent(), session: { id: 'session-runtime', header: { delegationDepth: 0, cwd: repo.root } } };
  const fake = fakeHost({ seam, agents: { get: (id: unknown) => (String(id) === 'session-runtime' ? parent : undefined) } });
  host.apply(fake.ctx as never);
  const invoke = await invoker(fake.registered[0]!);

  // 范围给 "."（目录展开那条路），方向挑一个会读全仓事实的：`test-gap` 的事实里就有"没人引用的源文件"。
  const created = await invoke('pro-tester/new', { cwd: repo.root, repo: repo.root, sessionId: 'session-runtime', paths: ['src', IGNORED, '.'], strategies: ['test-gap'] });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal((created.result.value.autoDispatch as { started: boolean }).started, true, '新建即开跑没生效，这条测试就什么都没验到');

  // 分派是异步的：等探针自己跑完（只有假缝，不涉模型，通常几百毫秒）。
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const state = await invoke('pro-tester/state', { sessionId: 'session-runtime' });
    const tasks = ((state.result.value.run as { tasks?: { state?: string }[] }).tasks ?? []);
    if (tasks.length && tasks.every((task) => task.state && task.state !== 'running')) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  // 夹具自身的真值：git 自己认不认这个目录被 ignore（不认的话这条测试是假的）。
  const ignoredByGit = repo.git('check-ignore', '--no-index', `${IGNORED}/junk.ts`).trim();
  return { prompts, ignoredByGit };
}

test('运行时：被 .gitignore 的目录不许进探针的输入（范围 / 事实 / 提示词）', async (t) => {
  const { prompts, ignoredByGit } = await runOnce(t);

  assert.match(ignoredByGit, new RegExp(IGNORED), `夹具本身错了：git 不认为 ${IGNORED}/ 被 ignore`);
  assert.ok(prompts.length > 0, '一个探针都没派出去：这条运行时判据没被验到（不是通过）');

  // 真值锚：没被 ignore 的文件必须在探针的输入里——否则"ignored 的没出现"可能只是因为探针什么都没收到。
  assert.ok(
    prompts.some((prompt) => prompt.includes(REAL)),
    `探针的输入里连 ${REAL} 都没有：这次分派没把范围/事实带上，断言 ignored 就是空转`,
  );

  const leaking = prompts.filter((prompt) => prompt.includes(`${IGNORED}/`) || prompt.includes(CANARY));
  assert.deepEqual(
    leaking.map((prompt) => prompt.match(new RegExp(`\\S*${IGNORED}\\S*`, 'g')) ?? []),
    [],
    `被 ignore 的路径进了探针提示词：用户已经声明"这些不是要测的代码"，探针却拿到了它们`,
  );
});

test('运行时：忽略机制有没有在工作，必须是**可观测**的（不是"没看见就是没有"）', async (t) => {
  const { prompts, ignoredByGit } = await runOnce(t);
  assert.match(ignoredByGit, new RegExp(IGNORED), '夹具本身错了：git 不认为它被 ignore');

  // 判据的两面都要有出处：**放行了什么**看得到（范围/事实里有 src/…），**挡掉了什么**也要看得到。
  // 现状是后者完全没有出口——一次走了 gitignore 判据的采集，必须在事实里留下"忽略了哪些、依据是什么"，
  // 否则"忽略生效了"与"根本没跑过判据"在报告里长得一模一样（这条测试就是钉这一点的）。
  const mentionsMechanism = prompts.some((prompt) => /git\s+check-ignore|\.gitignore|忽略了|已忽略/.test(prompt));
  assert.ok(
    mentionsMechanism,
    '探针的输入里没有任何关于"忽略判据"的痕迹：无法区分"忽略生效了"与"判据根本没跑"——降级必须说出来，不能静默通过',
  );
});
