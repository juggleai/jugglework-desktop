# OpenGame 迁入 JuggleWork 桌面端的技术方案

2026-12-09 · P0 已在本机 Electron 开发环境验证

建议以 **「游戏工坊」（OpenGame）** 作为 JuggleWork Desktop 的内置独立插件。用户从「更多应用」打开，也可以固定到左侧导航。进入后可选择模板或输入创意，让当前工作区的 Agent 修改游戏，在同一页面试玩，最后导出可离线运行的游戏包。

**日历提供入口范例，漫剧工厂提供运行范例。** OpenGame 保留自己的游戏工程格式、编辑界面和本地服务。JuggleWork 负责工作区身份、会话、启停和发行。首版建议随桌面安装包交付、按工作区启用、首次使用时启动。市场单独下载或热更新需要独立的分发协议，可在产品需要时另行实施。

## 当前可用版本

在 `jugglework-desktop` 下执行 `pnpm --dir apps/desktop dev:electron`。进入本地工作区后，从「更多应用 → 游戏工坊」打开，填写项目名并从「破潮者」模板创建副本。可用键盘试玩、调整船速，或导出 ZIP 并解压后打开 `index.html`。工作区源码位于 `OpenGame/games/<id>/`。内置插件目录提供 OpenGame 开关，目前沿用桌面端已有的本机偏好；导航固定是独立操作。

当前实现保留模板源码、资源、`game.json.remixState`、上游调参注入和 ZIP 写入器。工作区适配器随 Electron 的 utility process 启动，只接受主进程消息。游戏在单独的沙箱 WebContentsView 中运行，每个项目使用独立的虚拟 HTTPS 源。资源由内存快照提供，无需监听 TCP 端口、安装系统 Node 或访问模板 CDN。[项目适配器](../modules/juggleGame/projectStore.mjs) · [桌面运行时](../apps/desktop/electron/juggleGameRuntime.mjs)

本机实测覆盖真实模板复制、素材载入、游戏计时推进、键盘暂停、船速调到 1.6 倍并重启恢复、过期修订拒绝，以及导出 ZIP 断网重新试玩。测试使用临时工作区，并用临时目标路径替代人工保存对话框。原型资源约 0.55 MiB，包含模板和服务，不含宿主 Electron 与渲染器；本机一次服务冷启动约 52 ms，计时到返回项目列表。可用以下命令复测。

```sh
node apps/desktop/scripts/buildOpenGame.mjs
pnpm --dir apps/desktop exec electron scripts/juggleGameSmoke.mjs
```

下文为整体设计。完整 GameProjects、Agent 创作、更多模板、按工作区启停及各平台正式安装包验收仍属后续阶段。

## 1. 源码评审

评审基线为本地 OpenGame `main@bf90065fb7` 与 JuggleWork Desktop `dev@254e13a09`。下面的路径指向本次评审的工作树。

| 发现 | 对迁移的影响 |
| --- | --- |
| OpenGame 的 `GameProjects` 管理草稿、模板复制、文件读写、校验和 ZIP 导出。HTTP 与工具分发可共用同一实例。变更队列在实例内，游戏保存在传入根目录的 `games/<id>/`。 | 保留游戏领域服务；Studio 和 Agent 的写入汇入同一个进程、同一个实例。两个进程即使指向同一目录，也不能共享写入队列。[游戏服务](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/game-projects.ts) |
| `create` 返回草稿和 Agent 指令。Studio 再把项目身份和用户要求交给 Super Agent。上游 `.mcp.json` 默认配置 v2 内核，仓库同时保留 `openmotion_game_*` 工具。Remix 返回的指令还会引用 `opendesign_verify` 等通用工具。 | 单独导入 Codex 插件清单，无法提供桌面入口或完整创作流程。迁移时需显式适配会话交接、工具名和最终产物回显。[Studio 交接](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/studio/src/motion/game/gameSuperAgent.ts) · [MCP 配置](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/.mcp.json) · [内核分发](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/kernel-dispatcher.ts) |
| 上游为符合条件的内置单机模板提供按游戏分源的本地只读预览。自建和 Remix 工程不满足 `canUseIsolatedPreview`，也可能引用 Studio 资产库的绝对 URL。 | 必须先打通「自己改过的游戏」在独立源加载入口和素材。仅演示模板首页，会漏掉用户最常走的路径。[独立监听器](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/gateway/local-game-preview.ts) · [游戏 HTTP 处理](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/game-projects.ts) |
| 游戏服务顶层导入发布、素材、HyperFrames 和验证模块。上游要求 Node ≥22.18.0。本机干净 checkout 直接加载游戏测试时，首先缺少的是发布模块引入的 `@hyperframes/core`。 | 从上游固定版本出发，先测量运行依赖、资源路径与产物大小，再拆分重依赖。只复制 `GameStudio.tsx` 或 `game-projects.ts` 不能构成可发布插件。[运行依赖](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/package.json) · [游戏服务导入](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/game-projects.ts) |
| 日历是全局 `/calendar` 页面；漫剧工厂使用 `/workspace/:id/toon-factory`、类型化 IPC、受管子进程和隔离的 `WebContentsView`。两者在导航中显式注册。扩展清单支持本地服务、MCP 和会话栏贡献，应用主导航另有自己的注册代码。 | 游戏工坊复用工作区级页面模式。扩展清单用于目录展示和启用状态，主导航、路由、原生能力仍要在可信宿主接线。[路由](../apps/app/src/react-app/shell/workspace-routes.ts) · [导航固定项](../apps/app/src/react-app/shell/app-navigation-pins.ts) · [扩展清单](../apps/app/src/app/extensions.ts) · [漫剧工厂运行时](../apps/desktop/electron/toonFactoryRuntime.mjs) |

### 本次验证结果

- 在固定版本的临时副本安装锁定的生产依赖，使用 Node 24.21.0 跑了 4 项上游定向用例。3 项通过，分别覆盖改名后保留标题、模板只读且可复制、模板独立预览限于本游戏。1 项失败，原因为一键 Remix 的交接指令与测试期望的 `opendesign_verify` 文案不匹配。该用例在此之前的模板文件复制断言已通过。[项目用例](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/tests/game-projects.test.ts) · [预览用例](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/tests/local-game-preview.test.ts)
- 另用真实内置模板 Tidebreaker（破潮者）完成 Remix，写入项目文件，用新的服务实例重新读取，得到 `validate.passed = true` 并导出 536,708 字节的 ZIP，验证了 ZIP 文件头。该模板没有 `logic.js`，静态校验结果只覆盖文件层。本次未在浏览器里玩通关，也未验证该 ZIP 解压后的离线运行。
- 现有漫剧工厂运行时的 36 项测试全部通过。它们提供宿主生命周期和授权清理的回归基线；游戏工坊的 Electron 集成、真实模型调用和安装包验收属于实施阶段。[宿主测试](../apps/desktop/electron/toonFactoryRuntime.test.mjs)

## 2. 首版功能边界

| 用户动作 | 首版交付 |
| --- | --- |
| 打开游戏工坊 | 「更多应用」入口、固定到导航、工作区内的项目列表、最近项目。首版面向桌面本地工作区，网页或远程工作区显示可用范围。 |
| 创建和改编 | 从创意建立单机 HTML5 草稿，或把精选离线模板复制为独立项目。显示模板来源、项目标题和状态，可再次打开编辑。建议用「破潮者」作首个验证样例，另选一个具备规则脚本的 2D 样例。 |
| 让 Agent 改游戏 | 将当前项目绑定到 JuggleWork 会话，支持初次生成和继续修改，显示进度、取消及失败原因。交付后能回到同一个项目预览。 |
| 试玩和导出 | 在隔离页面运行游戏，展示最新一次校验结果。有 `logic.js` 的样例附规则模拟；无此脚本的样例走浏览器交互。由用户选择目标导出 HTML5 ZIP。工程源文件留在工作区，导出包用于运行和交付。 |

二期可按独立能力增加图片和音频生成、更多模板、实时参数调整、封面和录像。社区推荐、公共分享、微信小游戏发布分别依赖内容源、托管服务和平台凭据；各自验收后再开放入口。首版的创建、改编、试玩与导出可以用本地素材完成，AI 创作仍依赖用户已配置且可用的模型。

## 3. 组件与调用路径

| 组件 | 建议落点与职责 |
| --- | --- |
| 宿主页面与扩展 | 在 `apps/app/src/app/extensions.ts` 登记内置扩展 `jugglegame`。在 `workspace-routes.ts`、`workspace-app-route.tsx`、`app-navigation-rail.tsx`、`app-navigation-pins.ts` 登记 `/workspace/:workspaceId/jugglegame`，补充文案和固定状态。工作区启用状态与个人固定偏好分开保存。 |
| Electron 主进程 | 在 `packages/types/src/desktop-ipc.ts` 与主进程注册 open、status、layout、hide、restart、close 等最小接口。主窗口负责启停和布局，复用漫剧工厂的调用方校验、就绪握手、遮罩时隐藏原生视图、退出清理模式。游戏工坊使用独立实例、端口和浏览器分区。 |
| 插件代码及构建 | 建议新增 `jugglework-desktop/modules/juggleGame/`，记录上游提交、锁文件及本地适配。单独构建 game-only Studio 入口、Node 服务入口、工作流、模板与运行资源。保留 Studio 现成的创意、项目、试玩组件，替换通向上游账号、全局路由和 Super Agent 的交接点。 |
| 游戏服务 | 以 `GameProjects` 为唯一写入口，为 Studio 提供项目列表、创建、Remix、读写、校验和导出。Agent 工具经宿主适配层调用同一服务。管理端只监听随机 loopback 端口，游戏页面仅接触自己的只读预览源。 |
| 会话与模型 | 插件提交 brief 和项目 ID，宿主创建或恢复当前工作区的 OpenCode 会话，沿用现有模型选择、流式输出和取消机制。首版的模型凭据留在宿主。二期媒体任务可复用现有 provider/任务服务，按游戏素材需要增加适配。[现有模型代理参考](../apps/server/src/routes/toonflow.ts) |

一次「把船开快一点」应按以下顺序完成。

1. Studio 把指令和当前项目交给宿主。宿主查出真实工作区与会话，建立 `workspaceId + sessionId + gameId` 绑定。重新进入项目可恢复之前的会话。
2. Agent 收到项目摘要、可用工具和与本次请求有关的游戏工作流。首版工具集覆盖读取项目、读写文件、校验、试玩。模板复制、导出由明确的 UI 动作触发。用适配器把上游工作流中的工具名映射到实际注册的工具，再用行为测试验证；避免把上游完整 handoff 原样塞给宿主 Agent。
3. 工具桥从可信会话上下文取绑定，再交给该工作区的游戏服务。UI 和 Agent 共用写入队列；为写入加上项目修订号，过期编辑返回冲突并要求重读。成功写入后通知 Studio 哪个游戏发生了变化，保留会话和预览位置。
4. 校验、试玩结果关联本次修订。可试玩状态与 Agent 任务状态分别显示。失败或取消时保留上次可运行的版本，并允许用户继续修改。相同请求重试复用任务 ID，避免重复创建项目。

## 4. 数据、预览与发行

**工程归属。** 建议在宿主解析出的本地工作区下使用 `OpenGame/games/<gameId>/`，保留上游 `game.json`、`index.html`、相对素材路径及可选 `design/`。已有同名非托管目录应提示用户另选位置。只读模板位于应用资源区，下载缓存与日志位于按身份和工作区划分的应用数据区。索引可从 `game.json` 重建；停用插件、撤销目录授权、升级或回滚应用均保留用户工程。未来导入旧工程时，先复制到临时目录并校验，再登记新 ID，保留来源信息。

**预览隔离。** 可信 Studio 使用沙箱化的 `WebContentsView`。运行游戏的文档使用独立源，按当前游戏和修订只读提供入口及资产；将已授权的资产库引用解析为项目相对资源或只读映射。预览请求不携带管理端令牌，不接通 Electron preload、宿主模型或工具接口。对预览和自动试玩采用同样的资源边界。含规则脚本的校验或模拟放在可终止、资源受限的独立执行环境，避免与持有工作区凭据的进程共享执行上下文。

**启停与权限。** 第一次进入时先核对插件启用状态、受支持的工作区和资源清单，再启动服务。离开页面隐藏视图，活动任务持有运行时，空闲后回收。同一工作区的重复打开合并为一次启动。切换身份、工作区、停用插件或退出时撤销旧会话绑定和临时令牌，中止相关任务并清理进程；重新启用后从磁盘恢复项目。原生 IPC、Agent 工具和写接口分别校验作用域，不能仅凭侧栏是否可见决定权限。[宿主身份切换逻辑](../apps/app/src/app/lib/toon-factory-auth-lifecycle.ts) · [现有工具调用身份解析](../apps/server/src/opencode-plugins/jugglework-mcp-workspace-policy.ts)

**随包交付。** 以 `resources/juggleGame/` 作为拟议产物目录，包含前端、服务、运行依赖、精选模板、许可证和带版本及哈希的清单，通过 Electron 构建的 `extraResources` 引入。P0 先验证 Electron 自带的 Node 能否运行编译后的入口及第三方依赖；若不兼容，再评估随包携带固定版本的 Node。正式包内禁止首启执行 npm 安装或自更新。构建按实际分发资产核对模板、字体、音视频和第三方代码的来源与许可。本次 checkout 有 475 个模板元数据文件，数量不能作为完整可玩或可分发模板数。[上游模板交付](https://github.com/nexu-io/opengame/blob/bf90065fb7687a0f9a325a515c012502a5f17ba0/docs/opengame-architecture.md) · [宿主打包范例](../docs/toon-factory-release.md)

**上线与回滚。** 先对验证通过的平台开放工作区开关。插件的构建清单记录上游提交、插件版本、宿主接口版本和工程格式版本。遇到回归可关闭新入口并停止服务，或随桌面版本回退插件包。读取到更高版本的工程格式时提示升级并允许备份，避免旧版覆盖数据。

## 5. 实施顺序与验收

| 阶段 | 工作及通过条件 |
| --- | --- |
| P0　验证技术边界 | 在临时本地工作区嵌入一个最小 Game Studio 页面。无系统 Node、无外网下载依赖时，从包内启动服务；复制「破潮者」，修改一个可见行为，在独立源中实际操控，确认贴图、声音及刷新正常。记录产物体积、冷启动时间和所需浏览器。此步决定运行时组合和预览资产方案。 |
| P1　打通宿主与工程 | 完成入口、固定、启停、工作区项目列表及持久化。两个工作区各建同名游戏，往返切换并重启桌面，项目内容保持独立。停用后直接路由与工具调用都被拦截，重新启用后工程可恢复。日历和漫剧工厂的原有入口、固定状态及运行时测试继续通过。 |
| P2　打通 AI 创作 | 从一句创意生成一个有可操作目标的游戏；再在同一会话修改规则并看到结果。并发编辑需返回冲突，取消或模型失败保留可恢复版本；切换工作区后旧任务不能写入新项目。用实际可用的 JuggleWork 模型走完整链路。 |
| P3　交付与发布 | 分别用含 `logic.js` 和仅浏览器逻辑的样例验收。导出 ZIP，在临时目录解压并用本地静态服务断网试玩，核对素材齐全和项目可继续编辑。在拟支持平台的真实安装包验证首次启动、更新、回退、进程退出与用户数据保留。平台结果逐项记录。 |

后续优先用第二个模板验证工程服务的通用性，再接入 P2 的工作区会话。用户生成的任意 HTML5 工程需要独立的资产清单与修订校验；当前预览和导出收录「破潮者」模板的可运行文件。
