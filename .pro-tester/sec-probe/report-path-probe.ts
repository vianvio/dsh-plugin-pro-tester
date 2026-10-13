import { mkdirSync, rmSync, statSync, symlinkSync, existsSync, readFileSync } from 'node:fs';
import { reportFileIo, reportDirOf, displayPathOf } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/host/report-io.ts';

const REPO = '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester';
const OUT = '/tmp/sec-probe/outside-root';
rmSync(OUT, { recursive: true, force: true });
rmSync('/tmp/sec-probe/symlink-victim', { recursive: true, force: true });

const mkRun = (repo: string, id = 'r_deadbeef') => ({ id, scope: { repo, paths: [], targets: [] } }) as never;

// 1) scope.repo 是数据：写进 cwd（工作区）之外
const w1 = await reportFileIo.write({ run: mkRun(OUT), markdown: '# 报告\n', cwd: REPO });
console.log('1) 工作区 =', REPO);
console.log('   scope.repo =', OUT, '→ 落点 =', w1.path);
console.log('   在工作区里吗：', w1.path.startsWith(REPO + '/'), '| 文件存在：', existsSync(w1.path));
console.log('   文件权限 =', (statSync(w1.path).mode & 0o777).toString(8), '目录权限 =', (statSync(OUT + '/.pro-tester/reports').mode & 0o777).toString(8));

// 2) repo 里带 .. —— resolve 会把它规范化到别处
const w2 = await reportFileIo.write({ run: mkRun('/tmp/sec-probe/dotted/../dotted2'), markdown: '# 报告\n', cwd: REPO });
console.log('2) repo 带 .. → 落点 =', w2.path);

// 3) 目标目录里的 reports 是符号链接：writeFile 跟着它走
mkdirSync(OUT + '/.pro-tester', { recursive: true });
rmSync(OUT + '/.pro-tester/reports-two', { recursive: true, force: true });
mkdirSync('/tmp/sec-probe/symlink-victim', { recursive: true });
symlinkSync('/tmp/sec-probe/symlink-victim', OUT + '/.pro-tester/reports-two');
const w3 = await reportFileIo.write({ run: mkRun(OUT.replace('/outside-root', '/outside-root'), 'r_cafe0001'), markdown: '# 报告\n', cwd: REPO, previous: undefined });
console.log('3) （目录符号链接见下一条实验；本次落点 =', w3.path, '）');

// 4) reportDirOf / displayPathOf 的判据
console.log('4) reportDirOf(repo=/etc) =', reportDirOf({ scope: { repo: '/etc' } } as never, REPO));
console.log('   displayPathOf(/tmp/sec-probe/outside-root/x.md, 工作区) =', displayPathOf('/tmp/sec-probe/outside-root/x.md', REPO));
