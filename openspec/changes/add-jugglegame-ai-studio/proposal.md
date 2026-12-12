# Proposal

## Why

游戏工坊当前只交付了**单模板 Remix**：从「破潮者」复制副本、隔离试玩、保存船速、导出离线 ZIP。项目服务只把该模板清单里的 `index.html` 与 `*.webp` 放进试玩和导出快照，因此即使 Agent 写出了新的 `game.js`、CSS 或素材，工坊也不会载入它们。用户拿不到「AI 创作游戏」这条主链路。

参考仓 `D:\workspace\github\opengame`（`main@bf4e9e422c66`）已经具备完整链路：`GameProjects.create` 写起始工程并返回交接指令、16 个 `openmotion_game_*` 工具覆盖读写/校验/试玩/模拟/封面、`logic.js` 确定性规则模拟、无头浏览器自动试玩与自检断点，工程导出由 `GameProjects` 的渠道导出方法提供（6 种格式与 11 个可玩广告网络）。桌面已迁入的模板与工具代码固定在更早的上游 `bf90065fb7`，只取了一个模板和 ZIP 写入器。

本变更把上游的**创作、试玩、导出**三条链路迁进 JuggleWork 游戏工坊，并用 JuggleWork 自己的会话、模型、权限和布局替代上游的 Studio / Super Agent / MCP 服务器，使「一句创意 → Agent 改工程 → 试玩 → 导出」在本地工作区内闭环。

同时统一内部命名：工坊模块在 JuggleWork 内部一律使用 `jugglegame`/`JuggleGame`，不再使用 `opengame`/`openGame` 作为内部标识。上游 `OpenGame` 与 `openmotion_game_*` 只保留在来源、许可与对照文档中，不进入代码标识、IPC、i18n 键、工具名、能力编号与数据目录。

## What Changes

- **内部命名迁移**：模块、文件、类型、IPC、路由、i18n 键、工具名、能力编号、资源包、数据目录与测试名统一改为 `jugglegame`；工作区数据目录 `<workspace>/OpenGame/games/<id>/` 迁移为 `<workspace>/JuggleGame/games/<id>/`，含一次性迁移、旧目录兼容读取与标记文件升级；已保存的导航固定项与扩展开关做值迁移；旧路由保留重定向。
- **创作入口**：工坊首页从「只有一个模板卡」扩展为「创意输入 + 精选模板库」双入口。创意创建草稿工程（`starter` 骨架，按需要选 `arcade-2d`/3D 骨架），模板创建复制可编辑副本；两类都进入同一项目列表与状态机。
- **会话交接**：宿主把 `brief + gameId` 交给当前工作区的 JuggleWork 会话，建立 `workspaceId + sessionId + gameId` 绑定；复用现有模型选择、流式输出和取消，模型凭据不出宿主。再次进入项目可回到原会话继续修改。
- **Agent 工具桥**：在 OpenCode 插件侧注册 `jugglegame_*` 工具（对应上游 `openmotion_game_*` 的子集，映射表只出现在来源文档），经受信会话上下文解析绑定后调用工作区游戏服务；工具与 UI 共用一个写入口、一个队列和同一修订号。面向用户不暴露上游工具名或内部路径。
- **整树修订**：修订号从「仅 `game.json` 摘要」改为覆盖整个工程树（`game.json` + 可玩源码 + 素材），过期写入返回冲突并要求重读；播放状态、试玩结果、导出产物都绑定修订号。
- **试玩**：
  - 手动试玩沿用现有隔离 `WebContentsView`、独立虚拟 HTTPS 源、CSP 与只读快照；
  - 新增**自动试玩**：在独立离屏 WebContents 中加载同一快照，脚本化按键/点击/等待/截图，校验 `window.__omGame.runSelfTests()`（钩子名沿用上游契约以兼容既有模板）、关键资源加载、非纯色画面、脚本输入后的画面/状态响应，产出截图与联系表；
  - 新增**规则模拟**：对带 `logic.js` 的模板在受限执行环境中确定性跑 `idle`/`reference` 路线，输出终局与紧凑时间线；
  - 新增**封面截取**：从真实画面截取 16:9 或 9:16 封面并拒绝空白帧。
- **导出**：新增导出前静态校验（入口脚本/样式缺失、被预览阻断的外链、可玩广告禁 CDN、计划文件缺失告警），导出 HTML5 ZIP（离线可运行）与单文件 playable HTML（`playableAd` 工程），导出前后端一致地基于同一已校验快照。多平台渠道导出（`playable`/`douyin_minigame`/`taptap`/`playgama`/`openpaas`/`zip` 与 11 个广告网络）作为后续变更，不在本 change 首版范围内。
- **界面**：工坊页面改为 JuggleWork 三栏布局（模板/项目栏 + 试玩画布 + 创作与检查面板），复用 `AppNavigationRail` + `AppInsetSurface`、`dls-*` 设计 token、10 个 locale 文案、键盘与辅助技术可达；窄屏降级为单列，不新增调色板或私有组件风格。
- **打包与来源**：`modules/juggleGame` 保留上游游戏领域语义（`game.json` 契约、模板、校验口径、试玩断言、导出格式），扩展 bundle 与 `manifest.json` 校验；`NOTICE.txt` 记录上游修订、模板来源与内部改名映射，只纳入可分发、可校验的模板子集。

## Capabilities

### New Capabilities

- `jugglegame-authoring`：创意与模板双入口创建、会话绑定与交接、Agent 工具桥与单一写入口、整树修订冲突、草稿到可玩的状态机、精选模板库与来源标注。
- `jugglegame-playtest`：沙箱手动试玩、自动试玩脚本与断言、自检钩子契约、截图与联系表、`logic.js` 规则模拟、封面截取、结果与修订绑定及降级报告。
- `jugglegame-export`：导出前校验、HTML5 ZIP 与单文件 playable 产物、工程备份与可运行包的区分、断网解压验收、许可与来源声明；渠道导出为后续能力。
- `desktop-jugglegame`：工作区游戏入口、三栏工坊布局、创作与检查面板、状态与进度，以及隔离试玩与离线导出交互（承接原 `desktop-opengame` 的可观察行为）。

### Modified Capabilities

- `desktop-opengame`：本变更移除该能力编号，要求由 `desktop-jugglegame` 承接其全部可观察行为，两个原有场景必须在新编号下继续成立。这是命名迁移的登记项，不是功能删除。

## Impact

- 代码落点：
  - `modules/juggleGame/`（原 `modules/openGame/`）：工程服务（列表/创建/读写/修订/校验/快照/导出）、模板库、`playtest.mjs`、`simulate.mjs`、`validate.mjs`、`exportPackage.mjs`、`templates/` 精选集合。
  - `apps/desktop/electron/juggleGameRuntime.mjs`（原 `openGameRuntime.mjs`）：新增自动试玩离屏视图、封面截取、导出前校验与进度事件；沿用独立分区、自定义协议、30 秒请求超时与 `layout` 机制。
  - `apps/desktop/scripts/buildJuggleGame.mjs`、`openGameSmoke.mjs` → `juggleGameSmoke.mjs`：资源构建与冒烟脚本。
  - `apps/server/src/opencode-plugins/`：新增 `jugglegame` 工具桥插件与上游工具名映射，复用 `jugglework-mcp-workspace-policy` 的身份与工作区解析。
  - `packages/types/src/desktop-ipc.ts`：`OpenGame*` 类型与 `openGame*` IPC 改名为 `JuggleGame*`/`juggleGame*`，并扩展试玩、校验、导出与状态查询动作。
  - `apps/app/src/react-app/shell/juggleGamePage.tsx`（原 `openGamePage.tsx`）、`useJuggleGameEnabled.ts`：三栏工坊界面；路由 `/workspace/:id/jugglegame` 并保留旧路径重定向。
  - `apps/app/src/i18n/locales/*.ts`：`opengame.*` 键改为 `jugglegame.*`，补 10 个 locale 文案。
  - `apps/desktop/electron-builder.yml`、`NOTICE.txt`、`resources/juggleGame`：资源打包、`manifest.json` 版本与来源映射。
- 数据与兼容：
  - 工程目录 `<workspace>/JuggleGame/games/<gameId>/`；检测到旧 `<workspace>/OpenGame/` 时做一次性迁移，迁移失败保留原目录并提示，不静默丢弃。
  - 标记文件 `.jugglework-jugglegame-v1`；读到旧标记 `.jugglework-opengame-v1` 时按迁移处理。
  - 已保存的导航固定项 `"opengame"` 与扩展开关偏好读取时映射为新值；旧路由 `/workspace/:id/opengame` 重定向到新路径。
- 安全边界：游戏源不接 Electron preload、宿主令牌或工具接口；自动试玩与手动试玩共用同一分区与协议边界；Agent 工具只能写当前会话绑定的项目。
- 前置条件：现有工作区入口、隔离预览、ZIP 导出、资源哈希校验与冒烟脚本在改名后必须保持通过。
- 风险与待确认项：自动试玩依赖 Electron 自带 Chromium 的离屏渲染与 SwiftShader（上游用系统 Chrome/Edge），需在 P2 实测；渠道导出涉及平台合规、体积上限与授权，建议独立变更；旧数据目录迁移需覆盖「新旧目录同时存在」的分支。
