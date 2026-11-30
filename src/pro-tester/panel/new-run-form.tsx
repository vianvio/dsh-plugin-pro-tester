/**
 * 新建一次测试（统一入口）：**三种范围来源**，全部走同一套「并行探针 → 发现卡片 → 开始修复 → 校验」闭环。
 *
 * * **按提交记录**（默认）：仓库 → 未提交改动 / 分支 / 提交，多选，默认选代码与行为探测方向；
 * * **按描述**：一句话描述；留空 = 模型自行判断范围；
 * * **治理测试套件**：直接盘点并整合 `.pro-tester/cases/`（重复碎片合并、核心场景与覆盖率达标、规范与野生残留清理），默认选测试套件治理方向。
 */
import { useEffect, useRef, useState } from 'react';
import { GovernancePanel } from './governance.js';
import { Icon } from './icons.js';
import { Spinner } from './parts.js';
import { DirectionPicker } from './direction-picker.js';
import { RepoPicker } from './repo-picker.js';
import type { GovernanceSnapshot } from '../domain/governance.js';
import type { Call, NewRunMode, RepoScan, Selection } from './types.js';

export interface NewRunFormProps {
  call: Call;
  cwd?: string;
  sessionId?: string;
  mode: NewRunMode;
  onMode: (mode: NewRunMode) => void;
  description: string;
  onDescription: (value: string) => void;
  directions: string[];
  onToggleDirection: (id: string) => void;
  onSelectPreset: (ids: string[]) => void;
  repos: RepoScan[] | null;
  reposError: string;
  reposNote?: string;
  loadingRepos: boolean;
  onLoadRepos: () => void;
  selections: Selection[];
  onToggle: (selection: Selection) => void;
  onSelectNone: () => void;
  baseline?: GovernanceSnapshot | null;
  onBaselineChange?: (next: GovernanceSnapshot) => void;
  onBaselineReload?: () => Promise<void> | void;
  initialStep?: 0 | 1;
  busy: boolean;
  onCreate: () => Promise<void>;
}

export function NewRunForm(props: NewRunFormProps) {
  const { call, cwd, sessionId, mode, onMode, description, onDescription, directions, onToggleDirection, onSelectPreset, selections, baseline, onBaselineChange, onBaselineReload, initialStep, onCreate, busy } = props;
  const [step, setStep] = useState<0 | 1>(initialStep ?? 0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  const canContinue = mode !== 'git' || selections.length > 0;
  const scopeLabel =
    mode === 'git'
      ? `已选 ${selections.length} 项改动`
      : mode === 'governance'
        ? description.trim()
          ? `治理 .pro-tester/cases/：${description.trim()}`
          : '治理 .pro-tester/cases/ 测试套件与场景基线'
        : description.trim() || '由模型判断测试范围';

  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    bodyRef.current?.scrollTo({ top: 0 });
    bodyRef.current?.focus();
  }, [step]);

  const modeTab = (id: NewRunMode, label: string, icon: 'branch' | 'edit' | 'layers') => (
    <button key={id} type="button" disabled={busy} aria-pressed={mode === id} onClick={() => onMode(id)}>
      <Icon name={icon} size={15} />
      {label}
    </button>
  );

  return (
    <form
      className="pt-wizard"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !canContinue) return;
        if (step === 0) setStep(1);
        else if (directions.length > 0) void onCreate();
      }}
    >
      <div className="pt-wizard-heading">
        <h1>新建测试</h1>
        <span>步骤 {step + 1} / 2</span>
      </div>
      <nav className="pt-setup-steps" aria-label="新建测试步骤">
        <button type="button" disabled={busy} aria-current={step === 0 ? 'step' : undefined} data-complete={step === 1} onClick={() => setStep(0)}>
          <span className="pt-step-number">{step === 1 ? <Icon name="check" size={13} /> : '01'}</span>
          <span>选择测试范围</span>
        </button>
        <Icon name="chevron" size={14} />
        <button type="button" disabled={busy || !canContinue} aria-current={step === 1 ? 'step' : undefined} onClick={() => setStep(1)}>
          <span className="pt-step-number">02</span>
          <span>配置分析方向</span>
        </button>
      </nav>
      <section className="pt-box pt-wizard-panel" aria-label={step === 0 ? '测试范围' : '分析方向'}>
        <div className="pt-wizard-body" ref={bodyRef} tabIndex={-1}>
          {step === 0 ? (
            <>
              <p className="pt-step-intro">选择要验证的代码改动、一句话描述，或直接对 <code>.pro-tester/cases/</code> 发起统一测试套件治理。</p>
              <div className="pt-mode-switch" role="group" aria-label="范围来源">
                {modeTab('git', '按提交记录', 'branch')}
                {modeTab('describe', '按描述', 'edit')}
                {modeTab('governance', '治理测试套件', 'layers')}
              </div>
              {mode === 'git' ? (
                <RepoPicker {...props} />
              ) : mode === 'describe' ? (
                <div>
                  <label htmlFor="pt-description" className="pt-field-label">这次想验证什么？</label>
                  <textarea
                    id="pt-description"
                    className="pt-description"
                    aria-label="这次测什么"
                    placeholder={'例如：切换模型后，上下文是否正确交接？\n可以补充关注的模块、预期行为和边界情况。'}
                    value={description}
                    disabled={busy}
                    onChange={(event) => onDescription(event.target.value)}
                  />
                  <p className="pt-note">
                    {description.trim() ? '探针会围绕这段描述侦察代码、构造输入并执行验证。' : <>留空 = <strong>模型自行判断范围</strong>，先说明检查了哪些地方，再执行验证。</>}
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div>
                    <label htmlFor="pt-gov-focus" className="pt-field-label">本次治理重点（可选，留空 = 全仓 .pro-tester/cases/ 盘点与整合）</label>
                    <input
                      id="pt-gov-focus"
                      type="text"
                      className="pt-input"
                      placeholder="例如：合并 panel 相关碎片用例，补齐登录链路端到端覆盖"
                      value={description}
                      disabled={busy}
                      onChange={(event) => onDescription(event.target.value)}
                    />
                  </div>
                  <GovernancePanel
                    call={call}
                    cwd={cwd}
                    sessionId={sessionId}
                    state={baseline ?? null}
                    {...(onBaselineChange ? { onStateChange: onBaselineChange } : {})}
                    {...(onBaselineReload ? { onReload: onBaselineReload } : {})}
                    busy={busy}
                    compact
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="pt-scope-review">
                <Icon name={mode === 'git' ? 'branch' : mode === 'governance' ? 'layers' : 'edit'} size={15} />
                <span title={scopeLabel}>{scopeLabel}</span>
                <button type="button" disabled={busy} onClick={() => setStep(0)}>修改范围</button>
              </div>
              <DirectionPicker selected={directions} onToggle={onToggleDirection} onSelectPreset={onSelectPreset} disabled={busy} />
            </>
          )}
        </div>
      </section>
      <footer className="pt-wizard-footer">
        <div className="pt-wizard-feedback" aria-live="polite">
          <strong>
            {busy
              ? '正在派发探针…'
              : step === 0
                ? canContinue
                  ? scopeLabel
                  : '请选择测试范围'
                : directions.length
                  ? `已选 ${directions.length} 个分析方向`
                  : '至少选择一个分析方向'}
          </strong>
          <p className="pt-note">
            {step === 0
              ? mode === 'git' && !selections.length
                ? '先勾一项（未提交改动 / 分支 / 提交）'
                : mode === 'governance'
                  ? '下一步已自动预选「测试套件治理」三方向，可直接执行并进入发现/修复闭环。'
                  : '下一步配置分析方向，当前选择会保留。'
              : '开始后自动采集事实、并行探测，产出发现卡片后可一键「开始修复」与「校验完成情况」。'}
          </p>
        </div>
        <div className="pt-wizard-actions">
          {step === 1 && (
            <button type="button" className="pt-button pt-button-quiet" disabled={busy} onClick={() => setStep(0)}>
              上一步
            </button>
          )}
          <button type="submit" className="pt-button pt-button-primary" disabled={busy || !canContinue || (step === 1 && directions.length === 0)} aria-busy={busy || undefined}>
            {busy ? <Spinner /> : null}
            {busy ? '正在启动' : step === 0 ? '下一步' : '开始执行'}
            <Icon name="arrow" size={15} />
          </button>
        </div>
      </footer>
    </form>
  );
}
