/** DSH owns the appearance setting. These palettes only fill in missing host tokens. */
const LIGHT = {
  background: '#ffffff', surface: '#f7f8fa', elevated: '#ffffff', border: '#d7d9df',
  color: '#0f1115', muted: '#60646c', accent: '#4176e6', primary: '#0f1115', onPrimary: '#ffffff',
  neutral: '#f0f1f4', ok: '#22c55e', warn: '#dd8629', bad: '#dc2626',
  code: '#f1f3f5', hover: '#2021240a', mask: '#00000066', shadow: '#00000026',
} as const;
const DARK: Record<keyof typeof LIGHT, string> = {
  background: '#151517', surface: '#232324', elevated: '#2c2c2e', border: '#444448',
  color: '#f0f0f2', muted: '#b4b4bc', accent: '#7aaaff', primary: '#f0f0f2', onPrimary: '#171719',
  neutral: '#303034', ok: '#22c55e', warn: '#dd8629', bad: '#f87171',
  code: '#1b1b1d', hover: '#ffffff14', mask: '#00000099', shadow: '#00000080',
};
const nameOf = (key: string) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const declarations = (palette: Record<keyof typeof LIGHT, string>) =>
  Object.entries(palette).map(([key, value]) => `--pt-fallback-${nameOf(key)}:${value}`).join(';');

/** Same selector as dsh-client-ui-theme. No OS media query can override an explicit DSH choice. */
export const THEME_STYLE = `
:where(.pt-app,.pt-theme){${declarations(LIGHT)};color-scheme:inherit}
body[data-ds-dark-theme] :where(.pt-app,.pt-theme){${declarations(DARK)}}
`;
const fallback = (key: keyof typeof LIGHT) => `var(--pt-fallback-${nameOf(key)}, ${LIGHT[key]})`;
const host = (key: keyof typeof LIGHT, ...tokens: string[]) => tokens.reduceRight((value, token) => `var(${token}, ${value})`, fallback(key));
const foreground = host('color', '--dsw-alias-text-primary', '--dsw-alias-label-primary');
// Blend status labels toward the host foreground so small text remains readable on both canvases.
const label = (color: string, share: number) => `color-mix(in srgb, ${color} ${share}%, ${foreground})`;

export const COLORS = {
  background: host('background', '--dsw-alias-bg-base', '--dsw-alias-bg-primary'),
  surface: host('surface', '--dsw-alias-bg-layer-1'),
  elevated: host('elevated', '--dsw-alias-bg-layer-2'),
  border: host('border', '--dsw-alias-border-l3', '--dsw-alias-border-secondary'),
  color: foreground,
  muted: host('muted', '--dsw-alias-text-secondary', '--dsw-alias-label-secondary'),
  accent: label(host('accent', '--dsw-alias-state-business-primary', '--dsw-alias-link'), 92),
  primary: host('primary', '--dsw-alias-button-primary-fill'),
  onPrimary: host('onPrimary', '--dsw-alias-label-primary-foreground', '--dsw-alias-label-primary-inverted'),
  neutral: host('neutral', '--dsw-alias-interactive-bg-hover-solid'),
  ok: label(host('ok', '--dsw-alias-state-success-primary'), 60),
  warn: label(host('warn', '--dsw-alias-state-warn-label', '--dsw-alias-state-warn-primary'), 70),
  bad: label(host('bad', '--dsw-alias-state-error-primary'), 92),
  code: host('code', '--dsw-alias-markdown-code-block'),
  hover: host('hover', '--dsw-alias-interactive-bg-hover'),
  mask: host('mask', '--dsw-alias-bg-mask-1'),
  shadow: fallback('shadow'),
} as const;

/** CSS colors may be variables or color-mix expressions, so appending hex alpha is invalid. */
export const tint = (color: string, opacity: number): string => `color-mix(in srgb, ${color} ${opacity}%, transparent)`;
export const severityColor = (severity: string): string =>
  severity === 'blocker' ? COLORS.bad : severity === 'major' ? COLORS.warn : COLORS.muted;
