/**
 * 「交回之前先自己校一遍」这条链路：**资产路径解析 → 按任务渲染 → 真的出现在子代理的提示词里**。
 *
 * 为什么钉到"提示词里有没有那条命令"这一层：这套设计的分工是**子代理自己校**
 * （宿主不再做事后校验与重试，结果照原链路用 `structured_output` 交回）。那么"子代理到底有没有
 * 拿到校验器路径与 schema 路径"就是这条设计的**全部**——少一个路径，它就没法自校，而症状与今天
 * 一模一样（整轮白跑），只是没人看得出来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractCheckRecipe } from '../src/pro-tester/method/contract-check.js';
import { contractRecipeNow, resolveContractAssets, schemaFor } from '../src/pro-tester/analysis/json-contract.js';
import { draftPathFor, fillProbeSelfChecks } from '../src/pro-tester/dispatch/self-check.js';
import type { DispatchTaskInput } from '../src/pro-tester/dispatch/seam.js';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { scratchPath } from './helpers/scratch.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('资产解析（源码布局）：校验器与两份 schema 都找得到', () => {
  const assets = resolveContractAssets();
  assert.ok(assets, '仓库里必须能解析到 skills/json-contract/ 那三份资产');
  for (const path of [assets.validator, assets.probeSchema, assets.checkSchema]) {
    assert.ok(existsSync(path), `${path} 应该在磁盘上`);
    assert.ok(path.startsWith(REPO), `解析出来的应该是仓库里那份（实际 ${path}）`);
  }
  assert.match(assets.validator, /skills\/json-contract\/validate\.mjs$/);
  assert.equal(schemaFor(assets, 'probe'), assets.probeSchema);
  assert.equal(schemaFor(assets, 'check'), assets.checkSchema);
});

test('资产解析（产物布局）：装在 profile 的 node_modules 下时走 ../skills/…', () => {
  // 产物里 `lib/index.js` 的上一级才是包根：`../skills/…`。用注入的 exists 假装只有这一种布局存在。
  const moduleUrl = 'file:///profile/node_modules/dsh-plugin-pro-tester/lib/index.js';
  const seen: string[] = [];
  const assets = resolveContractAssets({
    moduleUrl,
    exists: (path) => {
      seen.push(path);
      return path.startsWith('/profile/node_modules/dsh-plugin-pro-tester/skills/json-contract/');
    },
  });
  assert.ok(assets, '产物布局下也要解析得到');
  assert.equal(assets.validator, '/profile/node_modules/dsh-plugin-pro-tester/skills/json-contract/validate.mjs');
  // URL 解析会把 `lib/../` 归一化掉，所以"第一次尝试"看的是落点即包根那份。
  assert.equal(seen[0], '/profile/node_modules/dsh-plugin-pro-tester/skills/json-contract/validate.mjs', '第一次尝试就是包根那份（../skills/…）');
});

test('资产解析：少一份就当没有（宁可如实说没有，也不给一条跑不通的命令）', () => {
  const assets = resolveContractAssets({ exists: (path) => !path.endsWith('validate.mjs') });
  assert.equal(assets, undefined);
});

test('自校正文（有路径）：命令、两个路径、退出码语义、以及"通过之前不要交回"都在', () => {
  const text = contractCheckRecipe({ resultPath: '/repo/.pro-tester/results/run-1/probe-1.json', kind: 'probe', validator: '/plugin/skills/json-contract/validate.mjs', schema: '/plugin/skills/json-contract/probe.result.schema.json' });
  assert.match(text, /node "\/plugin\/skills\/json-contract\/validate\.mjs" "\/repo\/\.pro-tester\/results\/run-1\/probe-1\.json" --schema "\/plugin\/skills\/json-contract\/probe\.result\.schema\.json"/);
  assert.match(text, /退出码 0/, '要说清三种退出码的含义——它是子代理唯一的判据');
  assert.match(text, /退出码 1/);
  assert.match(text, /退出码 2/);
  assert.match(text, /直到 0/, '要让它一直改到通过（自重试就是这一步）');
  assert.match(text, /JSON 校准工具/, '这一段的名字要与需求一致：交回前调用校准工具');
  assert.match(text, /权威交付物/, '校验通过的文件就是权威交付物，宿主会直接读取');
  assert.doesNotMatch(text, /宿主不读它/, '不能再出现与 RESULT_FILE_CONTRACT 矛盾的旧文案');
});

test('自校正文（没有校验器）：如实说没有 + 给手检清单，绝不假装校过', () => {
  const text = contractCheckRecipe({ resultPath: '/repo/draft.json', kind: 'check' });
  assert.match(text, /没找到/, '找不到就要说找不到');
  assert.match(text, /未做契约自校/, '要让它把"没自校"如实写进结论');
  assert.match(text, /没转义的 ASCII 双引号/, '手检清单里要有最常见的那条');
  assert.doesNotMatch(text, /node "/, '没有校验器就不该给一条跑不通的命令');
});

test('草稿落在 `.pro-tester/` 下：自动算插件的产物，不会变成"这次改了这些文件"', async () => {
  // 范围与往下扫读的是同一份 `ARTIFACT_DIRS`（真事故：跑一次用例之后，下一次测试的范围里多出
  // 插件自己的痕迹）。草稿在 `.pro-tester/results/` 下，同样要被认出来。
  const { isArtifactPath } = await import('../src/pro-tester/domain/skip-dirs.js');
  const { buildScope } = await import('../src/pro-tester/domain/scope.js');
  assert.equal(isArtifactPath('.pro-tester/results/run_x/probe-1.json'), true);
  assert.equal(isArtifactPath(draftPathFor(createRun('x', buildScope({ cwd: '/r' })), 'probe-1').replace('/r/', '')), true);
  // 备注：`draftPathFor` 走的是 `run.scope.repo`（`buildScope` 总会给），这里只是拿它核一遍前缀。
});

test('按任务装配：一个任务一个草稿文件，复核那条不重复补', () => {
  const run = createRun('自校装配', { paths: ['src'], repo: '/repo' });
  const tasks: DispatchTaskInput[] = [{ label: 'A', area: 'a', prompt: 'p' }, { label: 'B', area: 'b', prompt: 'p' }, { label: '复核', area: 'a', prompt: 'p', checkOf: 'f_1' }];
  fillProbeSelfChecks({}, run, tasks);
  assert.equal(tasks[0]!.contractCheck?.includes('probe-1.json'), true);
  assert.equal(tasks[1]!.contractCheck?.includes('probe-2.json'), true);
  assert.equal(tasks[2]!.contractCheck, undefined, '复核那条的正文在 checkPrompt 里已经带上了');
  assert.equal(draftPathFor(run, 'probe-1'), `/repo/.pro-tester/results/${run.id}/probe-1.json`);
});

test('端到端：探针与复核拿到的提示词里**真的有**那条校验命令（路径按各自契约选）', async () => {
  const run = createRun('自校端到端', { paths: ['src'], repo: '/repo' });
  const fake = fakeSubagents(() => ({ structured: findingsPayload('自校') }));
  const assets = resolveContractAssets()!;
  const recipe = (input: { resultPath: string; kind: 'probe' | 'check' }): string => contractCheckRecipe({ ...input, validator: assets.validator, schema: schemaFor(assets, input.kind) });

  await dispatch(
    dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, contractRecipe: recipe }),
    { tasks: [{ label: '探针', area: 'a', prompt: '跑' }], wait: true },
  );

  const prompt = fake.prompts[0] ?? '';
  assert.match(prompt, /skills\/json-contract\/validate\.mjs/, '校验器的绝对路径要在提示词里');
  assert.match(prompt, /probe\.result\.schema\.json/, '探针要用探针那份 schema');
  assert.match(prompt, /\.pro-tester\/results\/[^/]+\/probe-1\.json/, '草稿路径要一任务一个');
  assert.doesNotMatch(prompt, /没找到\*\*随插件发布的契约校验器/, '有资产时不该走"没有校验器"那支');
});

test('宿主没注入渲染器时：提示词仍带"没有校验器、请手检并如实说明"（不许安静地不提）', async () => {
  const run = createRun('没有渲染器', { paths: ['src'], repo: '/repo' });
  const fake = fakeSubagents(() => ({ structured: findingsPayload('裸') }));
  await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), {
    tasks: [{ label: '探针', area: 'a', prompt: '跑' }],
    wait: true,
  });
  const prompt = fake.prompts[0] ?? '';
  assert.match(prompt, /没找到\*\*随插件发布的契约校验器/, '没有渲染器就要如实说找不到校验器');
  assert.match(prompt, /未做契约自校/);
  assert.match(prompt, /probe-1\.json/, '草稿路径仍然给出来（交回失败时它是唯一能复查的东西）');
});

test('host 的渲染器：拿真资产渲染，路径都是绝对路径', () => {
  const text = contractRecipeNow({ resultPath: join(scratchPath('draft.json')), kind: 'probe' });
  const assets = resolveContractAssets()!;
  assert.ok(text.includes(assets.validator), '渲染出来的命令要用解析到的校验器');
  assert.ok(text.includes(assets.probeSchema), '探针契约要用探针那份 schema');
});

test('资产随包发布：package.json 的 files 带 skills（不带就"仓库里全绿、装上去没有"）', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { files?: string[] };
  assert.ok(pkg.files?.includes('skills'), `files 必须带 skills：${JSON.stringify(pkg.files)}`);
  for (const file of ['validate.mjs', 'probe.result.schema.json', 'check.result.schema.json', 'README.md']) {
    assert.ok(existsSync(join(REPO, 'skills', 'json-contract', file)), `skills/json-contract/${file} 应该在磁盘上`);
  }
});


