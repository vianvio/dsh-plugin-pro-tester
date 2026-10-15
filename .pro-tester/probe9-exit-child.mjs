// 子进程：装上 watch-wire（注册 5 秒轮询），跑完它登记的全部 disposer，
// 然后**什么都不做**——不调 process.exit()、不清任何句柄。能不能自己退出就是结论。
// 用法：node --import tsx .pro-tester/probe9-exit-child.mjs <watch-wire 模块绝对路径>
const modulePath = process.argv[2];
if (!modulePath) {
  console.error('[child] 缺少模块路径');
  process.exit(2);
}
const { wireWatch } = await import(modulePath);

/** 忠实照 cordis 的语义收集 disposer：effect 体同步跑，返回的函数就是注销函数。 */
const disposers = [];
const ctx = {
  effect(fn) {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
    return dispose;
  },
  // 容器不来：这条 inject 回调永远不跑（模拟 status-bar 不在）
  inject() {},
  get() {
    return undefined;
  },
};

wireWatch({ ctx, call: async () => null, registerFallback: () => () => {} });
console.log(`[child] disposer 数=${disposers.length}`);

if (process.env.PROBE9_SKIP_DISPOSERS === '1') {
  // 变异检验：disposer 不跑（= 注册没有释放路径）
  console.log('[child] 变异：不跑 disposer');
} else {
  for (const dispose of disposers) dispose();
  console.log('[child] 已跑完全部 disposer');
}
// 到此为止：剩下的交给事件循环
