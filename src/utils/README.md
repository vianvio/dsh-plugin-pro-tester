# src/utils —— 从 plugin-shared 复制进来的最小集合（vendored）

这些文件来自共享仓库的 `plugin-shared`（agent-mesh 桌面插件的公共源码）。复制而不是用符号链接，
是为了**这个仓库 clone 下来就能构建**：以前 `vendor/plugin-shared` 指向本机的绝对路径，
别人拿到仓库跑 `npm run build` 会直接失败。

这里只放**本插件真正用到**的部分，传递依赖也一并带上：

| 文件 | 用途 | 用在哪 |
| --- | --- | --- |
| `diag.ts` | 统一日志（`sharedLog` / `logRpc`） | 宿主半、客户端半、RPC |
| `host-build.ts` | 构建指纹（产物路径 + mtime） | `host/diagnostics.ts` |
| `rpc-channel.ts` | 面板 RPC 通道的注册（POST 路由 + 信封） | `host/install.ts` |
| `host-scope.ts` | 在声明了服务的 cordis 作用域里注册通道 | `host/install.ts` |
| `right-panel.ts` | 让出右侧栏（DSH 版本间能力探测） | `client.tsx` |
| `rpc-error.ts` | 把"宿主半没上线（HTTP 405）"翻译成可照做的提示 | `client.tsx` |
| `theme.ts` | DSH 主题变量（带备选名与 `inherit` 兜底） | `dock/dock-layout.ts` |
| `dock/dock-store.ts` | 多个插件共用的右侧 dock 面板注册表 | `panel/toggle.tsx` |
| `dock/dock-layout.ts` | dock 落在网格哪一行（纯函数） | `dock/dock.tsx` |
| `dock/dock.tsx` | dock 容器（`DockHost`） | `client.tsx` |

**没有复制**的：`panel-boundary.tsx` 等本插件没用到的文件。

## 同步纪律

每个文件的头一行都标着 `vendored：…`（`test/architecture.test.ts` 会检查这个标记）：

* **改动要么先改共享仓库再同步过来，要么改完反向同步回去**——两份分叉比符号链接更难发现；
* 同步时**只同步这张表里的文件**，别顺手把没用的也拿进来；
* 这里的东西不参与本仓库的业务分层：它只被 `host/` 与 `panel/` 使用（守卫里 `utils` 层只允许
  被这两层依赖，且自身只允许 `react` / `react-dom` / `node:*`）。
