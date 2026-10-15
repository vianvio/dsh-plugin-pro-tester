// 能不能在 Node 里把**真的**状态条容器加载起来（拿它的 createStatusBar / apply）？
import { createRequire } from 'node:module';
const req = createRequire('/Users/vian/Documents/projects/dsh-plugins/dsh-plugin-pro-tester/noop.cjs');
let loaded = null;
globalThis.window = { __ModuleLoader__: { load: (spec) => { loaded = spec.factory(req); } } };
await import('/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js');
console.log('EXPORTS=', Object.keys(loaded ?? {}).join(','));
const bar = loaded.createStatusBar();
bar.register({ id: 'x', order: 1, label: 'L', status: 'S', tone: 'idle', dot: true });
console.log('LIST=', bar.list().length, 'UPDATE_UNKNOWN=', bar.update('nope', { label: 'z' }));
console.log('UNREG_DISPOSER_TYPE=', typeof bar.register({ id: 'y', order: 1, label: 'L' }));
