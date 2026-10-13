import { safetyFacts } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/analysis/facts/safety.ts';
import { renderFacts } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/analysis/collect.ts';
import { childPrompt } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/dispatch/prompt.ts';
import { redactSecrets } from '/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/src/pro-tester/domain/redact.ts';

const SECRET = 's3cr3tV4lue-DO-NOT-LEAK-9f8e7d6c';
const scope = { root: '/tmp/sec-probe/fixture', repoRoot: '/tmp/sec-probe/fixture', files: ['/tmp/sec-probe/fixture/leaky.ts'] };
const facts = await safetyFacts.collect(scope);
const factsText = renderFacts(facts);                       // dispatch/pool.ts:175 用的就是这一句
const prompt = childPrompt({ runTitle: 't', scope: '/tmp/sec-probe/fixture', taskLabel: 'L', taskArea: 'A', taskPrompt: 'P', facts: factsText }, '', '');

console.log('原文密钥：', SECRET);
console.log('事实输出里的那一行：');
for (const line of factsText.split('\n')) if (line.includes('长字面量') || line.includes('像密钥')) console.log('   ', line);
console.log('事实文本里含密钥前 8 位：', factsText.includes(SECRET.slice(0, 8)));
console.log('探针提示词里含密钥前 8 位：', prompt.includes(SECRET.slice(0, 8)), '| 提示词长度：', prompt.length);
console.log('（对照）过一遍 redactSecrets 之后再进提示词：', redactSecrets(prompt).includes(SECRET.slice(0, 8)));
