# 游戏工坊：OpenGame 上游与 JuggleWork 桌面对照

核对基线：2026-12-11，JuggleWork Desktop `game@996e241ee`，本机参考仓库 `D:\workspace\github\opengame` 为 `main@bf4e9e422c66`。桌面实际迁入的模板与工具代码固定于更早的上游 `bf90065fb7`，见[来源声明](../modules/juggleGame/NOTICE.txt)。本文以实际源码为准；[桌面集成方案](jugglegame-desktop-plugin.md)里的目标和验收计划不代表已经交付。

## 结论

桌面当前交付的是 **单模板 Remix、隔离试玩、保存船速、离线导出**，不是开箱即用的 AI 游戏创作工具。P0 最小运行链路已有开发态验证记录；P1 的入口、项目持久化和隔离已实现，启停与项目管理只完成了一部分；P2 的 AI 创作未接入；P3 的资源打包代码已接入，但正式安装包尚未验收。

最重要的缺口不只是一个提示词输入框。现有项目服务只会把「破潮者」模板清单里的 `index.html` 和 `.webp` 加入试玩及导出。即使 Agent 写出了新的 `game.js`、CSS 或素材，工坊也不会自动载入它们。要让 AI 真正交付游戏，必须同时打通工程、会话和预览三部分。

## 功能对照

| 能力 | 上游 OpenGame | JuggleWork 当前实现与差距 |
| --- | --- | --- |
| **从创意创建** | `GameProjects.create` 写入起始工程并返回交接指令，Studio 把任务交给可用的 Agent；草稿不等于游戏生成完成。 | 「新建」只是复制「破潮者」。没有创意输入、空白起始工程或项目生成状态；已有项目时自动打开排序第一项，并非恢复最近项目。 |
| **用 AI 继续改** | Studio 能交接项目与用户要求，Agent 读写游戏文件并进行校验。真实生成依赖可用的 Agent / 模型。原样复制模板可以不调用模型。 | 没有 `workspaceId / gameId / sessionId` 绑定、工坊专用工具、同会话续改、进度或取消。模板里保留的 `heroAi` 等元数据不是可用的 AI 功能。 |
| **模板与编辑** | 有多模板和按需获取机制，支持换皮、角色和参数；任意玩法调整通常由 Agent 改文件。游戏 Code 面板主要用于看源码，不是通用编辑器。 | 只有一个离线模板和船速滑杆（`0.6–2.0×`）。没有模板选择、改名、删除、项目导入或源码编辑入口。上游当前 Git 索引包含 475 个模板 `game.json`、462 个模板根 `index.html`；文件数量不代表逐个可玩或可分发。 |
| **项目与修订** | `GameProjects` 管理草稿、文件读写、校验等完整工程操作。 | 有工作区独立目录 `OpenGame/games/<id>/`、目录索引和船速持久化。修订号仅覆盖 `game.json`，能拒绝过期调参，但不能代表源码和素材的整次变更。 |
| **试玩与校验** | 有 iframe 试玩、Chromium 自动试玩，以及对兼容 `logic.js` 的规则模拟；模拟不能替代真实浏览器试玩。 | 已有隔离 `WebContentsView`、独立预览源和手动重载，本身不是网页远程服务；游戏不接宿主桥。缺项目级资源清单、自动校验、修订关联的试玩结果与上次可玩版本恢复。 |
| **导出与发布** | 有 ZIP 打包及发布相关模块。 | 有 HTML5 离线可玩 ZIP，和预览共用同一快照；不是包含 `game.json` 和设计文件的工程备份。没有公共分享或平台发布。构建配置会随包复制资源，但本机检查的现存 `dist-electron/win-unpacked` 不含工坊运行时或资源，不能当作新版本已发布。 |
| **宿主与素材能力** | 有实际 Agent 适配和媒体任务，素材生成需可调用的模型通道。 | 已有本地工作区入口、侧栏固定、受管服务和原生预览。插件开关是本机渲染器偏好，不是工作区独立配置；目前主进程校验调用窗口和工作区，但没有独立重查插件开关/组织策略。素材生成未接入，没必要作为首个 AI 创作闭环的前置条件。 |

## 建议的实施顺序

1. **先让预览和导出支持任意受管 HTML5 项目。** 做一个最小 starter，另选一个与「破潮者」结构不同的离线 2D 示例，显式使用分离的 JS、CSS 和项目素材。给工程独立的文件清单、资源校验和修订；预览与 ZIP 共用已校验的快照。继续限制路径、文件类型、大小和访问边界，不让游戏读取宿主文件、凭据或工具接口。通过标准：新增脚本和素材能在预览和断网 ZIP 中同时运行，而「破潮者」不回归。
2. **把「AI 创建游戏」做成工坊首页的主入口。** 提示词创建草稿，宿主复用 JuggleWork 工作区 Agent 和模型配置，绑定项目与会话。项目写入由同一服务管理，限定到当前工作区和游戏，校验通过后才更新可玩版本。显示生成、失败、取消和预览状态；同一项目可以回到原会话继续修改。模板创建仍保留为无需模型的备选。首条端到端验收：输入「做一个 30 秒躲障碍的小游戏」→ 生成可操作的游戏 → 试玩 → 在原会话要求改为 45 秒 → 验证玩法变化及 ZIP 离线运行。
3. **补权限、失败恢复和安装包验收，再扩功能。** 测试切换工作区后旧任务不能写入新项目、停用后直接调用也被拒绝、过期写入冲突、失败或取消保留上次可玩版本。把创建、试玩、导出纳入自动回归，并在目标平台安装包验证首启和升级保留项目。多模板目录、生图/音频、社区和发布可后置，无需整套移植上游 Studio、账号和媒体网关。

## 证据和验证边界

- 桌面：[现行 OpenSpec](../openspec/specs/desktop-opengame/spec.md)、[工坊页面](../apps/app/src/react-app/shell/juggleGamePage.tsx)、[持久化、快照和导出](../modules/juggleGame/projectStore.mjs)、[Electron 预览运行时](../apps/desktop/electron/juggleGameRuntime.mjs)、[构建资源](../apps/desktop/scripts/buildOpenGame.mjs)、[打包配置](../apps/desktop/electron-builder.yml)。
- 上游（本次比较版本）：[`GameProjects`](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/game-projects.ts)、[Studio 的 Agent 交接](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/studio/src/motion/game/GameStudio.tsx)、[Agent 适配](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/gateway/super-agent-adapters.ts)。
- [桌面 Electron 冒烟脚本](../apps/desktop/scripts/juggleGameSmoke.mjs)覆盖真实模板复制、键盘试玩、调速恢复、拒绝过期修订、离线导出与工作区隔离；文档已有开发态运行记录。脚本直接调用运行时并替代系统保存对话框，不能当作完整桌面 UI 或安装包端到端测试。本次对照是源码和本机产物核查，未重跑冒烟、未调用模型、未验证正式安装包。
