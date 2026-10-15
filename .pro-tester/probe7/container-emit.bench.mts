/**
 * 探针 7 基准④：容器（dsh-plugin-status-bar）在收到"内容没变的 update"时会不会惊动订阅者。
 *
 * 直接加载 profile 里那份真实产物（不重写一份替身），只读，不写盘。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const CLIENT = '/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js';

interface Bar {
  register(item: unknown): () => void;
  update(id: string, patch: unknown): boolean;
  list(): unknown[];
}

let exported: { createStatusBar?: () => Bar } | undefined;
(globalThis as { window?: unknown }).window = {
  __ModuleLoader__: {
    load: ({ factory }: { factory: (req: (name: string) => unknown) => unknown }) => {
      exported = factory((name: string) => require(name)) as { createStatusBar?: () => Bar };
    },
  },
};

await import(pathToFileURL(CLIENT).href);
const createStatusBar = exported?.createStatusBar;
if (!createStatusBar) throw new Error('没有从真实产物里拿到 createStatusBar——基准④不成立');

const bar = createStatusBar();
let notifications = 0;
bar.subscribe(() => { notifications += 1; });

const item = { id: 'pro-tester-fix', order: 30, label: '修复中', status: '剩 2/3', tone: 'running', dot: true };
bar.register(item);
const afterRegister = notifications;

// 复刻接线层的行为：每 5 秒把**同一份内容**再 update 一次（60 秒 = 12 次）。
for (let i = 0; i < 12; i += 1) bar.update('pro-tester-fix', item);
const afterUpdates = notifications;

console.log(`[基准④] register 之后的订阅者通知 = ${afterRegister} 次（注册本身会通知，正常）`);
console.log(`[基准④] 内容完全没变的 update 12 次 → 订阅者又被通知 = ${afterUpdates - afterRegister} 次`);
console.log(`[基准④] 容器 revision = ${(bar as unknown as { revision: () => number }).revision?.()}`);
console.log(`[基准④] 结论：容器的 update 只要 id 命中就 emit（client.js 的 update: changed=true 无条件置位）`);
