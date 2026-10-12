/**
 * **判词的词面只有一份**：`抓住现象 / 通过 / 超时 / 没跑起来` 只许写在 `domain/case.ts` 里。
 *
 * 真发现 f_ec6b7f01 的原样：同一次超时，时间线写"超时"、报告写"现象被抓住"、面板又写第三种说法
 * ——因为"抓住现象"这件事在五个文件里各判了一次，超时那一档已经分叉。判据收进 `outcomeOfRun`
 * 之后，词面也必须收进一处：面板 chip / 筛选标签 / 报告 / 回话文案**都取 `caseOutcomeLabel`**。
 *
 * 这一条是**文本级**的守卫（第二道）：行为那一层钉在 `case-verdict-mapping.test.ts`——只有那一条
 * 管不住"有人又复制一份字面量"（复制过去的字面量在行为上是等价的，行为测试抓不到）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import test from 'node:test';

import { CASE_OUTCOMES, caseOutcomeLabel, caseOutcomeNote } from '../src/pro-tester/domain/case.js';
import { recordEvidence, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { SRC, sourceFiles, stripComments } from './helpers/source-scan.js';

const OWNER = 'pro-tester/domain/case.ts';

test('四个判词的词面只在 domain/case.ts 里写一次（别处都是"读它"，不是"再写一遍"）', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if (rel === OWNER) continue;
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const outcome of CASE_OUTCOMES) {
      const label = caseOutcomeLabel(outcome);
      // 只认**整段字面量**（后面跟着 `,);]}:?` 或行尾）。第一版规则宽了一格：`它未必"没跑起来"——`
      // 这种**引用式强调**（worker.ts 里跟探针说话的句子）会被误伤——守卫自己误报等于没有守卫。
      if (new RegExp(`['"\`]${label}['"\`](?=\\s*[,);\\]}:?]|\\s*$)`).test(text)) offenders.push(`${rel} → '${label}'`);
    }
  }
  assert.deepEqual(offenders, [], `判词的词面跑到别处去了（会分叉：同一次超时在三处说三种话）：\n${offenders.join('\n')}`);
});

test('判据与解释都只有一份：四个取值各有一句标签、一句解释，谁也没落空', () => {
  const labels = CASE_OUTCOMES.map((outcome) => caseOutcomeLabel(outcome));
  assert.equal(new Set(labels).size, labels.length, '两个取值不许共用同一个词（面板筛选项会撞）');
  for (const outcome of CASE_OUTCOMES) {
    assert.ok(caseOutcomeLabel(outcome).trim().length > 0, `${outcome} 要有中文名`);
    assert.ok(caseOutcomeNote(outcome).trim().length > 0, `${outcome} 要有解释（鼠标停着/报告里跟着数字那句）`);
  }
});

test('报告里写的就是这一份词面：改标签，报告跟着变（不是各写各的）', () => {
  const run = EMPTY_RUN('run_label', '判词', { paths: [], targets: [] });
  const evidence = recordEvidence(run, { command: 'node --test x', output: 'AssertionError', exitCode: 1, source: 'host' });
  recordFinding(run, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    cause: 'handoff.ts:120 判断写反',
    source: 'host',
    evidenceIds: [evidence.id],
    case: { code: 'test(1)', run: { at: 1, exitCode: 1, evidenceId: evidence.id, command: 'node --test x', outcome: 'caught' } },
  });
  const report = renderReport(run, { generatedAt: 0 });
  assert.match(report, new RegExp(caseOutcomeLabel('caught')), '报告里的判词是 domain 给的那一个');
  assert.doesNotMatch(report, /现象被抓住\b/, '报告不许留着第二套说法（真发现 f_78c4eac3 就是这里分叉的）');
});
