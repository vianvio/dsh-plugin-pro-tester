// vendored：plugin-shared | 同步锚点与基线校验和见 src/utils/VENDOR.json（改了这里先同步、再更新基线）
/**
 * 画在 DSH 地盘上的东西，颜色只能来自两个地方之一：**DSH 的主题变量**（带备选名），或者**继承**。
 *
 * 两条规矩都是踩出来的：
 *
 *  1. **变量名会随版本改**。`--dsw-alias-text-primary` 在 DSH 0.1.5-rc.2 里叫 `--dsw-alias-label-primary`。
 *     每个变量都带备选名，两个版本的叫法都试一遍。
 *  2. **兜底绝不用系统色**。`Canvas`/`CanvasText` 跟着 macOS 外观走，而 DSH 的主题是独立的：浅色外观 +
 *     暗色主题就是"黑字画在黑底上"（面板"什么都看不见"的第二个独立成因）；反过来深色外观 + 浅色主题
 *     就是"白底浅字"。兜底用 `inherit`——画在谁的地盘上，就继承谁的颜色。
 *
 * 这条规矩对两个插件一样有效，所以放在共享目录，而不是各自的 UI 文件里。
 */
export const THEME = {
  background: 'var(--dsw-alias-bg-base,var(--dsw-alias-bg-primary,inherit))',
  color: 'var(--dsw-alias-text-primary,var(--dsw-alias-label-primary,inherit))',
  borderColor: 'var(--dsw-alias-border-l3,var(--dsw-alias-border-secondary,#8883))',
  border: '1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-secondary,#8883))',
} as const;
