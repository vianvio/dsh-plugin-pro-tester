/**
 * 插件设置表单的两条端点（设置页用；**不是**功能页——功能入口在对话区的「测试专家」）。
 *
 * 为什么要它（用户口径）：DSH 设置里的「测试专家」原来挂的是**功能页本体**——那是把"干活的地方"
 * 塞进了"配置的地方"，用户在那里找不到任何开关。现在设置页只留这张表单：
 * 读当前开关（值 + **来源**）、点一下保存、并把几个只读信息（开关文件在哪、状态目录、版本）摆出来。
 *
 * 两条纪律：
 *
 * 1. **保存只认真布尔**：给了字符串/数字一律拒绝并说清（配置写坏会让下一个开关读不出来）；
 * 2. **回执带"来源"**：用户看到"文件里设的"还是"环境变量压着的"——否则会出现"我在面板上关了，
 *    怎么还开着"这种没法排查的现象（环境变量优先）。
 */
import { CONFIG_FLAGS, configPath, flagSource, readConfig, writeConfigFlag } from '../persistence/config.js';
import { goodTesterHome } from '../persistence/home.js';
import { textOf, type HandlerDeps, type PanelBody, type PanelHandler } from './panel-deps.js';
import type { HostBuildInfo } from '../panel/types.js';

export interface SettingsSnapshot {
  flags: { key: string; label: string; hint: string; value: boolean; source: 'env' | 'file' | 'default' }[];
  paths: { home: string; configFile: string; runs: string };
  /** 面板那条路要用的信息：它在对话区的哪个 tab、宿主半是不是旧代码。 */
  panelHint: { where: string; hostBuild: HostBuildInfo | null };
}

/** 当前设置（面板每次打开都现读：文件改了不用重启宿主）。 */
export function settingsSnapshot(deps: HandlerDeps): SettingsSnapshot {
  const config = readConfig();
  return {
    flags: CONFIG_FLAGS.map((flag) => ({
      key: flag.key,
      label: flag.label,
      hint: flag.hint,
      // 默认开的开关（`defaultOn`）在没有显式设置时也算"开"——面板显示的必须与真实行为一致。
      value: typeof config[flag.key] === 'boolean' ? config[flag.key] === true : process.env[flag.env] === '1' || flag.defaultOn === true,
      source: flagSource(flag.env, flag.key),
    })),
    paths: { home: goodTesterHome(), configFile: configPath(), runs: `${goodTesterHome()}/runs` },
    panelHint: {
      where: '对话区（与「对话 / 轨迹」同一行）的「测试专家」——设置页只放开关，干活的界面在那里。',
      hostBuild: deps.hostBuild?.() ?? null,
    },
  };
}

export const settingsHandlers: Record<'pro-tester/settings' | 'pro-tester/settings-save', PanelHandler> = {
  'pro-tester/settings': async (_body: PanelBody, deps: HandlerDeps) => settingsSnapshot(deps),

  'pro-tester/settings-save': async (body: PanelBody, deps: HandlerDeps) => {
    const key = textOf(body, 'key') ?? '';
    const flag = CONFIG_FLAGS.find((item) => item.key === key);
    if (!flag) throw new Error(`没有这个开关：${key || '（空）'}。这台插件认识的开关：${CONFIG_FLAGS.map((item) => item.key).join('、')}。`);
    const value = (body as { value?: unknown }).value;
    if (typeof value !== 'boolean') throw new Error(`开关 ${key} 只认真布尔（true / false），收到的是 ${JSON.stringify(value)}。`);
    writeConfigFlag(key, value);
    deps.log('设置已写入开关文件', { key, value, configFile: configPath() });
    return settingsSnapshot(deps);
  },
};
