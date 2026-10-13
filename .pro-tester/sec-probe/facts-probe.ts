import { readFileSync } from 'node:fs';
import { safetyFacts } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/analysis/facts/safety.ts';

const REPO = '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester';

async function run(label: string, root: string, files: string[]): Promise<void> {
  const facts = await safetyFacts.collect({ root, files, repoRoot: root });
  console.log(`\n########## ${label}（${files.length} 个文件） ##########`);
  for (const fact of facts) console.log(`\n$ ${fact.command}\n${fact.output}`);
}

// 1) 假密钥夹具
await run('实验 A：含假密钥的夹具', '/tmp/sec-probe/fixture', ['/tmp/sec-probe/fixture/leaky.ts']);

// 2) 未提交改动那 36 个文件（宿主事实采集的范围）
const changed = readFileSync('.pro-tester/sec-probe/changed.txt', 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  .map((rel) => `${REPO}/${rel}`);
await run('实验 B：未提交改动的源码文件', REPO, changed);

// 3) 全仓（不按改动筛）
const all = readFileSync('.pro-tester/sec-probe/all.txt', 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  .map((rel) => `${REPO}/${rel}`);
await run('实验 C：全仓所有文件（含文档与事实工具自身）', REPO, all);
