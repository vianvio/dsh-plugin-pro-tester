/**
 * 复核 f_6c043d60：发现卡片上那颗「已验证 / 仅静态」的 chip 是否还在（单条发现能不能一眼看出等级）。
 *
 * 关键：**只渲染单张卡片**，不带抬头那行筛选标签——抬头按批给数，判断"等级还在不在"
 * 的第一现场是卡片本体（否则拿抬头统计当成卡片 chip，会把没修记成修了）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FindingCard } from '../src/pro-tester/panel/finding-card.js';
import { runWithFindings } from '../test/helpers/panel-fixture.js';

function cardOf(run: ReturnType<typeof runWithFindings>, id: string, open: boolean): string {
  const finding = run.findings.find((item) => item.id === id);
  assert.ok(finding, `找不到发现 ${id}`);
  return renderToStaticMarkup(
    createElement(FindingCard, {
      finding,
      evidence: run.evidence,
      open,
      onToggle: () => undefined,
      status: 'open',
    } as never),
  );
}

test('复核：卡片上仍看得见「已验证 / 仅静态」（open=true）', () => {
  const run = runWithFindings();
  const [verifiedFinding, staticFinding] = run.findings;
  assert.equal(verifiedFinding!.evidenceLevel, 'verified', '前提：第一条是已验证');
  assert.equal(staticFinding!.evidenceLevel, 'static', '前提：第二条是仅静态');

  const verifiedCard = cardOf(run, verifiedFinding!.id, true);
  const staticCard = cardOf(run, staticFinding!.id, true);

  // 把卡片顶部那行 chip 的真实 HTML 打出来（复核要看现场，不只看结论）。
  console.log('[verified card chip row]', verifiedCard.slice(0, 900));
  console.log('[static card chip row]', staticCard.slice(0, 900));

  assert.match(verifiedCard, />已验证</, '卡片的 chip 里要有「已验证」');
  assert.match(staticCard, />仅静态</, '卡片的 chip 里要有「仅静态」');
});
