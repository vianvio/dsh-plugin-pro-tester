const mod = await import('/Users/vian/.dsh/cache/dsh-packages/0.2.0-rc.2/node_modules/@deepseek-ai/dsh-host-webserver/lib/index.js').then(m => m, e => ({ err: e }));
console.log('import:', mod.err ? 'ERR ' + mod.err.message : Object.keys(mod).join(','));
