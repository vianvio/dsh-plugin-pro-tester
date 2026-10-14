/**
 * 事实：**可删减**——哪些代码没有任何运行期路径走到它，哪些抽象只有一个实现者，哪里留着痕迹。
 *
 * 这个方向回答的是"删掉它会不会有人疼"：默认没人会主动清理代码，于是死代码、自成一圈的空转结构、
 * 只有一处引用的包装层会一直长。事实把**可查的量**摆出来，判断（该不该删、删了会不会疼）归 skill 与探针。
 *
 * 五份事实的分工：
 *
 * 1. **运行期入口**——谁是被真正执行的文件（判据在 `analysis/entries.ts`，与测试面事实共用一份）；
 * 2. **从入口走不到的源文件**——分开列"只被测试引用"与"谁都没引用"，后者按**自成一圈的簇**分组：
 *    一个簇里几个文件互相 import、外面没有入边，就是那类"看着像个子系统、其实没人到得了"的代码；
 * 3. **名字在别处出现过吗**——上面那批文件的**名字**（文件名与路径字符串）出现在别处（配置、文档、
 *    prompt、脚本）就说明有静态图外的引用可能：这份**必须**摆出来，否则"走不到"会被直接读成"可以删"；
 * 4. **导出符号的引用面**——全仓没人引用的导出 / 只被本文件引用的导出 / 只被测试引用的导出 /
 *    只被"走不到的文件"引用的导出（最后一种就是自闭环的一部分）；
 * 5. **单实现者的抽象与单引用点的导出**——过度抽象的客观形状（一个接口一个实现者、一个导出一处引用）；
 * 6. **残留痕迹**——标记（TODO/FIXME/@deprecated/遗留…）、被注释掉的代码、纯转发文件、只剩注释的空壳。
 *
 * 边界（事实原文里也写着）：引用计数只数**源码标识符**；可达性只沿**相对 import 边**走。
 * 动态加载、字符串引用、shell 互调都不在图里——所以"走不到"是线索，"删了跑一遍测试全绿"才是证据。
 */
import { isSourceFile, isTestPath, listAllFilesUnder, listFilesUnder, showPath } from '../fs.js';
import { componentsOf, exportedSymbols, implementorsOf, mentionsIn, reachableFrom, referenceIndex } from '../deletion.js';
import { barrelOf, commentOnly, commentedCodeIn, markersIn } from '../residue.js';
import { NOT_STATIC_NOTE, runtimeEntries } from '../entries.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines, withUnreadable } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_ROWS = 40;
const MAX_CLUSTERS = 12;
const MAX_MENTIONS = 10;

/** 文件行数（按换行数；`wc -l` 那份在 size 事实里）。 */
const linesOf = (source: SourceAccess, file: string): number => source.text(file).split('\n').length;

export const deletableFacts: FactProvider = {
  id: 'deletable',
  label: '可删减：运行期入口、从入口走不到的源文件（含自成一圈的簇）、名字在别处出现、导出符号的引用面、单实现者的抽象、残留痕迹',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const repoFiles = listFilesUnder(scope.repoRoot);
    const sources = repoFiles.filter((file) => !isTestPath(file));
    const tests = repoFiles.filter((file) => isTestPath(file));
    const scopeSet = new Set(scope.files);
    const inScope = (file: string): string => (scopeSet.has(file) ? '［本次范围内］' : '');
    const show = (file: string): string => `${inScope(file)}${showPath(scope.root, file)}`;

    const entries = runtimeEntries(scope.repoRoot, source);
    const graphEntries = entries.map((entry) => entry.file).filter((file) => isSourceFile(file));
    const fromEntries = reachableFrom(graphEntries, source);
    const fromTests = reachableFrom(tests, source);
    const lost = sources.filter((file) => !fromEntries.has(file)).sort((left, right) => Number(scopeSet.has(right)) - Number(scopeSet.has(left)) || left.localeCompare(right));
    // 分两组：**只被测试引用**（真实业务路径到不了，测试撑着）与**谁都没引用**（连测试也没碰）。
    const onlyTests = lost.filter((file) => fromTests.has(file));
    const nobody = lost.filter((file) => !fromTests.has(file));
    const clusters = componentsOf(nobody, source).sort(
      (left, right) => Number(right.some((file) => scopeSet.has(file))) - Number(left.some((file) => scopeSet.has(file))) || right.length - left.length,
    );
    const unreachable = new Set(nobody);

    // ── 4/5：导出符号的引用面（全仓源码上数一次，所有导出符号共用这份索引）。
    const symbols = sources
      .flatMap((file) => exportedSymbols(source, file).map((symbol) => ({ ...symbol, file })))
      // **不按范围过滤**：一个导出"有没有人用"是仓库级的属性，只列范围里的会把结论变成"范围里没人用"
      // （而范围外的引用恰恰是它活着的证据）。范围内的排在前面，抬头如实报两个数。
      .sort((left, right) => Number(scopeSet.has(right.file)) - Number(scopeSet.has(left.file)) || left.file.localeCompare(right.file) || left.line - right.line);
    const names = new Set(symbols.map((symbol) => symbol.name));
    // **含测试**：测试的引用也是引用（"只被测试引用"是一整类；漏掉它就会掉进"没有任何引用"）。
    const index = referenceIndex(repoFiles, source, names);
    const implemented = implementorsOf(repoFiles, source, names);
    const entryFiles = new Set(entries.map((entry) => entry.file));
    const classify = (symbol: { name: string; file: string }): { kind: string; detail: string } | null => {
      const hits = index.get(symbol.name) ?? [];
      const total = hits.reduce((sum, hit) => sum + hit.count, 0) - 1; // 减去声明处那一次
      const details = (list: typeof hits): string => list.map((hit) => `${showPath(scope.root, hit.file)}:${hit.line}`).join('、');
      if (total <= 0) return { kind: '全仓没有任何引用', detail: '（只在声明处出现过）' };
      if (hits.every((hit) => hit.file === symbol.file)) return { kind: '只被本文件引用', detail: `本文件 ${total} 处` };
      if (hits.every((hit) => hit.file === symbol.file || isTestPath(hit.file))) return { kind: '只被测试引用', detail: details(hits.filter((hit) => hit.file !== symbol.file)) };
      if (hits.every((hit) => hit.file === symbol.file || unreachable.has(hit.file))) return { kind: '只被走不到的文件引用', detail: details(hits.filter((hit) => hit.file !== symbol.file)) };
      return total === 1 ? { kind: '只有一处引用（转发/包装的形状）', detail: details(hits.filter((hit) => hit.file !== symbol.file)) } : null;
    };
    const verdicts = symbols.map((symbol) => ({ symbol, verdict: classify(symbol) }));
    // 入口文件（package.json main / 构建入口 / scripts）导出的东西，别处没人引用是**它的正常工作方式**：
    // 单独数一下写在抬头里，不混进清单（混进去会把真线索淹掉）。入口文件内部的死导出就查不到了——
    // 这个代价写在抬头里。
    const entrySurface = verdicts.filter((row) => row.verdict?.kind === '全仓没有任何引用' && entryFiles.has(row.symbol.file)).length;
    // 同一个名字在 A 里被声明、在 B 里被 `export { x } from './a.js'` 转发时，B 那行是同一条判据的副本
    // （引用计数已经算进 A 那行）：只留声明那一行，免得同一条线索报两遍。
    const declared = new Set(symbols.filter((symbol) => symbol.kind !== 're-export').map((symbol) => symbol.name));
    // 价值排序（仓库级跑一遍就会明白）：没人引用的、只被走不到的文件引用的、只被测试引用的最值得看；
    // 「只被本文件引用」在**全仓**范围里是噪声——每个内部用的 const/interface 都会命中它（首版 523 个导出
    // 整屏都是这类），所以它只在**本次范围内**报（"你这次动的文件里，这个导出别处没人用"）。
    const RANK: Record<string, number> = {
      '全仓没有任何引用': 0,
      '只被走不到的文件引用': 1,
      '只被测试引用': 2,
      '只有一处引用（转发/包装的形状）': 3,
      '只被本文件引用': 4,
    };
    const selfOnlyOutOfScope = verdicts.filter((row) => row.verdict?.kind === '只被本文件引用' && !scopeSet.has(row.symbol.file)).length;
    const refRows = verdicts
      .filter((row): row is { symbol: typeof symbols[number]; verdict: { kind: string; detail: string } } => row.verdict !== null && !(row.verdict.kind === '全仓没有任何引用' && entryFiles.has(row.symbol.file)))
      .filter((row) => !(row.symbol.kind === 're-export' && declared.has(row.symbol.name)))
      .filter((row) => !(row.verdict.kind === '只被本文件引用' && scopeSet.size > 0 && !scopeSet.has(row.symbol.file)))
      .sort((left, right) => Number(scopeSet.has(right.symbol.file)) - Number(scopeSet.has(left.symbol.file)) || (RANK[left.verdict.kind] ?? 9) - (RANK[right.verdict.kind] ?? 9) || left.symbol.file.localeCompare(right.symbol.file) || left.symbol.line - right.symbol.line);

    const singleImpl = symbols
      .filter((symbol) => symbol.kind === 'interface' || symbol.kind === 'type' || symbol.kind === 'class')
      .map((symbol) => ({ symbol, users: (implemented.get(symbol.name) ?? []).filter((hit) => hit.file !== symbol.file) }))
      // 实现者只有一个、且**不是测试里的替身**才算：有替身说明这个接缝被真用过（不是白拿的间接层）。
      .filter((row) => row.users.length === 1 && row.users[0]!.count === 1 && !isTestPath(row.users[0]!.file));

    // ── 3：候选（走不到的文件 + 没人引用的导出）的名字出现在别处吗。
    //
    // 全仓、**不按扩展名筛**（一个名字可能出现在 `.json`/`.md`/`.sh` 里，只查源码会误判成"没人引用"）。
    // 从前这里挂着一句 `.filter((file) => !isSourceFile(file) || true)`——`|| true` 让整个 filter 恒真，
    // 等于没写；现在**不筛**就是本意，直接说出来，别留一个看起来在筛的死代码。
    // 体量与类型由 `listAllFilesUnder` 把关（20 MB 上限，见 `analysis/fs.ts`）。
    const elsewhere = listAllFilesUnder(scope.repoRoot);
    const mentionRows: string[] = [];
    for (const file of nobody.slice(0, MAX_MENTIONS)) {
      const base = showPath(scope.repoRoot, file).replace(/\.[^.]+$/, '');
      const hits = mentionsIn(elsewhere.filter((other) => other !== file), source, base.split('/').pop()!);
      if (hits.length) mentionRows.push(`${show(file)} ← 名字「${base.split('/').pop()}」还出现在：${hits.map((hit) => hit.replace('\u0000', ':')).join('、')}`);
    }
    for (const { symbol } of refRows.filter((row) => row.verdict.kind === '全仓没有任何引用').slice(0, MAX_MENTIONS)) {
      const hits = mentionsIn(elsewhere.filter((other) => other !== symbol.file), source, symbol.name);
      if (hits.length) mentionRows.push(`${symbol.name}（${show(symbol.file)}:${symbol.line}）← 还出现在：${hits.map((hit) => hit.replace('\u0000', ':')).join('、')}`);
    }

    // ── 6：残留痕迹（只在本次范围上，仓库级的标记会把噪声摊平）。
    const scopeSources = (scopeSet.size ? scope.files : sources).filter((file) => isSourceFile(file) && !isTestPath(file));
    const markerRows = scopeSources.flatMap((file) => {
      const raw = source.text(file);
      return markersIn(raw).map((marker) => `${show(file)}:${marker.line} ${marker.keyword}：${marker.text}`)
        .concat(commentedCodeIn(raw).map((hit) => `${show(file)}:${hit.line} 被注释掉的代码：${hit.text}`));
    });
    const barrelRows = scopeSources.filter((file) => barrelOf(source.text(file))).map((file) => `${show(file)} → ${barrelOf(source.text(file))}`);
    const shellRows = scopeSources.filter((file) => commentOnly(source.text(file))).map((file) => `${show(file)}（${linesOf(source, file)} 行，代码里一个标识符都没有）`);
    const unreadable = unreadableLines(source, [...new Set([...scopeSources, ...sources])], scope.root);

    return [
      {
        command: 'pro-tester:facts/deletable（运行期入口：每个入口凭什么算入口）',
        output: withUnreadable(
          entries.length
            ? entries.map((entry) => `${showPath(scope.root, entry.file)}  ← ${entry.why}`).join('\n')
            : '（没有识别出运行期入口：没有 package.json、没有构建配置，也没有 bin/ 与惯例入口——"走不到"在这台机器上没有意义，别拿它当结论）',
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/deletable（从运行期入口走不到的源文件：只被测试引用的 / 谁都没引用的按簇分组）`,
        output: withUnreadable(
          [
            `入口 ${graphEntries.length} 个；仓库源文件 ${sources.length} 个；走不到 ${lost.length} 个。`,
            '',
            onlyTests.length
              ? `**只被测试引用**（运行期入口到不了、测试 import 得到）${onlyTests.length} 个：\n${truncatedList(onlyTests.map(show), '', MAX_ROWS)}`
              : '**只被测试引用**：没有（每个走不到的文件连测试也没碰，见下）。',
            '',
            nobody.length
              ? `**谁都没引用**${nobody.length} 个，按互相 import 的簇分组（同一簇互相引用 = 自成一圈）：\n${truncatedList(
                  clusters.slice(0, MAX_CLUSTERS).map((group) => {
                    const lines = group.reduce((sum, file) => sum + linesOf(source, file), 0);
                    const shape = group.length > 1 ? '自成一圈' : '孤立文件';
                    return `簇（${group.length} 个文件 / 约 ${lines} 行 / ${shape}）：${group.map(show).join(' → ')}`;
                  }),
                  '',
                  MAX_CLUSTERS,
                  (rest) => `…（还有 ${rest} 个簇未列出）`,
                )}`
              : '**谁都没引用**：没有。',
            '',
            NOT_STATIC_NOTE,
          ].join('\n'),
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deletable（上面那批的名字在别处出现过吗：动态引用 / 配置 / 文档 / 脚本）',
        output: withUnreadable(
          mentionRows.length
            ? `${truncatedList(mentionRows, '', MAX_ROWS)}\n\n命中就意味着**有静态图外的引用可能**：拿它当"可以删"之前先看这几处（上面这些命中里，源码文件里的命中是字符串/注释，非源码文件是配置或文档）。`
            : '没有命中：上面那批的名字在仓库的其它文件里（含配置、文档、脚本）没有再出现过。',
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/deletable（导出符号的引用面：只在代码上数，字符串/注释/配置不算；范围内 ${symbols.filter((symbol) => scopeSet.has(symbol.file)).length} 个 / 仓库共 ${symbols.length} 个导出；入口文件的公开导出 ${entrySurface} 个没人引用属正常，未列出且不问${selfOnlyOutOfScope ? `；范围外"只被本文件引用"的导出 ${selfOnlyOutOfScope} 个也未列出` : ''}）`,
        output: withUnreadable(
          refRows.length
            ? truncatedList(
                refRows.slice(0, MAX_ROWS).map(({ symbol, verdict }) => `${verdict.kind.padEnd(14, ' ')} ${show(symbol.file)}:${symbol.line} ${symbol.name}（${symbol.kind}）← ${verdict.detail}`),
                '',
                MAX_ROWS,
                (rest) => `…（还有 ${rest} 个未列出）`,
              )
            : `（没有"没人引用 / 只被本文件引用 / 只被测试引用 / 只被走不到的文件引用 / 只有一处引用"的导出符号${selfOnlyOutOfScope ? `；另有 ${selfOnlyOutOfScope} 个"只被本文件引用"的导出在本次范围之外，全仓范围里那类不报` : ''}）`,
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deletable（只有一个实现者的抽象：implements/extends 只出现一处）',
        output: withUnreadable(
          singleImpl.length
            ? truncatedList(
                singleImpl.map(({ symbol, users }) => {
                  const user = users[0]!;
                  return `${show(symbol.file)}:${symbol.line} ${symbol.name}（${symbol.kind}）← 实现者只有 ${showPath(scope.root, user.file)}:${user.line}（测试里没有别的实现者——是接缝还是多余的间接层，要问）`;
                }),
                '',
                MAX_ROWS,
                (rest) => `…（还有 ${rest} 个未列出）`,
              )
            : '（范围内没有"只有一个实现者、测试里也没有替身"的抽象）',
          unreadable,
        ),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/deletable（残留痕迹：标记 / 被注释掉的代码 / 纯转发文件 / 只剩注释的空壳）',
        output: withUnreadable(
          [
            `标记（TODO / FIXME / XXX / HACK / @deprecated / 遗留 / 废弃 / 过时）与被注释掉的代码 ${markerRows.length} 处：\n${truncatedList(markerRows, '（没有）', MAX_ROWS, (rest) => `…（还有 ${rest} 处未列出）`)}`,
            '',
            '',
            `纯转发文件（只有 re-export）${barrelRows.length} 个：\n${truncatedList(barrelRows, '（没有）', MAX_ROWS)}`,
            '',
            `只剩注释/空白的文件 ${shellRows.length} 个：\n${truncatedList(shellRows, '（没有）', MAX_ROWS)}`,
          ].join('\n'),
          unreadable,
        ),
        exitCode: 0,
      },
    ] satisfies Fact[];
  },
};
