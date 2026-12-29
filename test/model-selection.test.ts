import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { subagentsOf } from '../src/pro-tester/host/services.js';
import { currentModelOptions, type ModelSelectionProjection } from '../src/pro-tester/host/model-selection.js';
import { startResident, drainResident } from '../src/pro-tester/host/resident.js';
import { reuseSeam } from '../src/pro-tester/host/panel-wiring.js';
import { clearRoster } from '../src/pro-tester/host/reuse.js';

const previous = Object.freeze({ provider: 'pi-bridge', model: 'pi@seat:glm5.2%2Fglm-5.2', reasoningEffort: 'medium' });
const selected = Object.freeze({ provider: 'codex-app-bridge', model: 'codex-app@seat:codex%2Fgpt-6.1-sol', reasoningEffort: 'high' });
const parent = () => ({ options: previous, session: { requestHeader: () => ({ config: previous }) } });
const signal = new AbortController().signal;
const child = () => ({ id: 'child', result: Promise.resolve({}), dispose: async () => undefined });
const ctxOf = (platform: unknown, projections?: ModelSelectionProjection, defaults?: unknown) => {
  const services: Record<string, unknown> = { subagents: platform, sessionProjections: projections, agentDefaultModel: defaults };
  return { get: (name: string) => services[name] } as never;
};

test('切到 GPT 后直接启动：两个 SDK 入口都覆盖旧 GLM 请求，且不修改主 agent', async () => {
  for (const version of ['0.2.0', '0.2.1']) {
    const live = parent();
    const requests: Record<string, any>[] = [];
    const record = async (request: Record<string, any>) => { requests.push(request); return child(); };
    const platform = {
      list: () => ['spawn', 'fork'],
      ...(version === '0.2.0'
        ? { start: (_provider: string, request: Record<string, any>) => record(request) }
        : { startActivation: async (spec: Record<string, any>) => ({ ...await record(spec.request), childId: 'child' }) }),
    };
    let pending: unknown = selected;
    const projections: ModelSelectionProjection = { stateOf: (session, key) => {
      assert.equal(session, live.session);
      assert.equal(key, 'modelSelection');
      return { pending, lastUsed: previous };
    } };
    const seam = subagentsOf(ctxOf(platform, projections))!;
    for (const provider of ['spawn', 'fork']) {
      await seam.start(provider, { parent: live, signal, prompt: [], agentOptions: { maxTokens: 123 } });
      assert.deepEqual(requests.at(-1)?.agentOptions, { ...selected, maxTokens: 123 });
      assert.equal(requests.at(-1)?.parent, live);
    }
    // 同一个已创建的 seam 每次调用都重读当前选择，不把第一次 GPT 选择缓存下来。
    pending = { provider: 'another-bridge', model: 'other-model' };
    await seam.start('spawn', { parent: live, signal, prompt: [] });
    assert.deepEqual(requests.at(-1)?.agentOptions, { provider: 'another-bridge', model: 'other-model', reasoningEffort: undefined });
    assert.equal(live.options, previous);
    assert.equal(live.session.requestHeader().config, previous);
  }
});

test('没有 pending 时跟随主对话实际模型；初次请求前使用当前默认模型；旧宿主可回落创建配置', () => {
  const live = parent();
  assert.deepEqual(currentModelOptions(live, { stateOf: () => ({ pending: null, lastUsed: previous }) }), previous);
  assert.deepEqual(currentModelOptions(live), previous);
  assert.deepEqual(currentModelOptions({ session: {}, options: previous }, undefined, { currentSelection: () => selected }), selected);
  assert.deepEqual(currentModelOptions({ session: {}, options: previous }), previous);
  assert.equal(currentModelOptions(undefined), undefined);
  assert.equal(currentModelOptions({ options: { provider: 'incomplete' } }), undefined);
  const resolved = currentModelOptions({ session: { requestHeader: () => ({ config: previous, adapterDefaults: { reasoningEffort: true } }) } });
  assert.deepEqual(resolved, { provider: previous.provider, model: previous.model });
});

test('同模型取消思考档位：显式清除旧 effort，保留其它子代理选项', async () => {
  const live = parent();
  const { reasoningEffort: _old, ...withoutEffort } = previous;
  let options: Record<string, unknown> | undefined;
  const seam = subagentsOf(ctxOf({
    list: () => ['spawn'],
    start: async (_provider: string, request: Record<string, any>) => { options = request.agentOptions; return child(); },
  }, { stateOf: () => ({ pending: withoutEffort, lastUsed: previous }) }))!;
  await seam.start('spawn', { parent: live, signal, prompt: [], agentOptions: { reasoningEffort: 'medium', maxTokens: 321 } });
  assert.deepEqual(options, { ...withoutEffort, reasoningEffort: undefined, maxTokens: 321 });
  assert.equal(Object.hasOwn(options!, 'reasoningEffort'), true, 'SDK 的对象合并必须收到显式 undefined 才能清除旧值');
});

test('模型选择按主会话读取，不串到其它会话', () => {
  const a = parent();
  const b = parent();
  const projections: ModelSelectionProjection = { stateOf: (session) => ({ pending: session === a.session ? selected : previous }) };
  assert.deepEqual(currentModelOptions(a, projections), selected);
  assert.deepEqual(currentModelOptions(b, projections), previous);
});

test('常驻子代理两种入口也使用最新选择；经归一化服务仍可释放', async () => {
  for (const version of ['0.2.0', '0.2.1']) {
    const live = parent();
    const requests: Record<string, any>[] = [];
    const record = async (spec: Record<string, any>) => {
      requests.push(spec.request);
      return { ...child(), childId: spec.childId ?? 'resident-child' };
    };
    const platform = {
      list: () => ['spawn'],
      ...(version === '0.2.0'
        ? { start: async () => child(), startContinuable: record }
        : { startActivation: record }),
    };
    const service = subagentsOf(ctxOf(platform, { stateOf: () => ({ pending: selected }) }))!;
    const started = await startResident(service, { parent: live, provider: 'spawn', label: '分析', text: 'prompt', signal });
    assert.ok(started);
    assert.deepEqual(requests[0]?.agentOptions, selected);
    assert.equal(requests[0]?.parent, live);
    await drainResident(service, live, [started.childId]);
  }
});

test('重跑时模型 / provider / 思考档位改变都不复用旧模型的子代理', () => {
  const sessionId = randomUUID();
  const live = parent();
  let pending: unknown = previous;
  const service = subagentsOf(ctxOf({ list: () => ['spawn'], start: async () => child() }, {
    stateOf: () => ({ pending, lastUsed: previous }),
  }))!;
  const reuse = reuseSeam({ service, sessionId, signalFor: () => signal });
  try {
    reuse.keep('same-run-direction', 'glm-child', live);
    assert.equal(reuse.take('same-run-direction', live)?.childId, 'glm-child');
    pending = selected;
    assert.equal(reuse.take('same-run-direction', live), undefined);
    reuse.keep('same-run-direction', 'gpt-child', live);
    assert.equal(reuse.take('same-run-direction', live)?.childId, 'gpt-child');
    for (const change of [{ model: 'new-model' }, { provider: 'new-provider' }, { reasoningEffort: 'low' }, { reasoningEffort: undefined }]) {
      pending = { ...selected, ...change };
      assert.equal(reuse.take('same-run-direction', live), undefined);
    }
    pending = selected;
    assert.equal(reuse.take('same-run-direction', live)?.childId, 'gpt-child');
  } finally { clearRoster(sessionId); }
});

test('capProbeEffort 开关：默认透传原思考档位，开启后将 high/xhigh/max 封顶为 medium', () => {
  const xhigh = { provider: 'antigravity-bridge', model: 'antigravity@seat:gemini', reasoningEffort: 'xhigh' };
  const low = { provider: 'antigravity-bridge', model: 'antigravity@seat:gemini', reasoningEffort: 'low' };
  const prevEnv = process.env.DSH_PRO_TESTER_CAP_PROBE_EFFORT;
  try {
    process.env.DSH_PRO_TESTER_CAP_PROBE_EFFORT = '0';
    assert.deepEqual(currentModelOptions({ session: {} }, { stateOf: () => ({ pending: xhigh }) }), xhigh);

    process.env.DSH_PRO_TESTER_CAP_PROBE_EFFORT = '1';
    assert.deepEqual(
      currentModelOptions({ session: {} }, { stateOf: () => ({ pending: xhigh }) }),
      { ...xhigh, reasoningEffort: 'medium' },
    );
    assert.deepEqual(
      currentModelOptions({ session: {} }, { stateOf: () => ({ pending: { ...xhigh, reasoningEffort: 'max' } }) }),
      { ...xhigh, reasoningEffort: 'medium' },
    );
    assert.deepEqual(currentModelOptions({ session: {} }, { stateOf: () => ({ pending: low }) }), low, '低档位不应被抬高');
  } finally {
    if (prevEnv === undefined) delete process.env.DSH_PRO_TESTER_CAP_PROBE_EFFORT;
    else process.env.DSH_PRO_TESTER_CAP_PROBE_EFFORT = prevEnv;
  }
});

test('DSH 0.4.0：优先读取 sessionProjections.getProjections(modelSelection)，不触发已弃用的 stateOf', () => {
  const live = parent();
  const forbidStateOf = () => { throw new Error('有 getProjections 时不应调用已弃用的 stateOf'); };
  assert.deepEqual(
    currentModelOptions(live, {
      getProjections: (session, keys) => {
        assert.equal(session, live.session);
        assert.deepEqual(keys, ['modelSelection']);
        return { values: { modelSelection: { next: selected, lastUsed: previous } } };
      },
      stateOf: forbidStateOf,
    }),
    selected,
  );
  // 投影尚无选择（next/lastUsed 为 null）时回落到 requestHeader（剥离 adapterDefaults）与默认模型
  assert.deepEqual(
    currentModelOptions(
      { session: { requestHeader: () => ({ config: previous, adapterDefaults: { reasoningEffort: true } }) } },
      {
        getProjections: () => ({ values: { modelSelection: { next: null, lastUsed: null } } }),
        stateOf: forbidStateOf,
      },
    ),
    { provider: previous.provider, model: previous.model },
  );
  // 投影出错时安全降级到默认模型，不阻断派发
  assert.deepEqual(
    currentModelOptions(
      { session: {} },
      { getProjections: () => ({ values: {}, error: new Error('projection error') }), stateOf: forbidStateOf },
      { currentSelection: () => selected },
    ),
    selected,
  );
});
