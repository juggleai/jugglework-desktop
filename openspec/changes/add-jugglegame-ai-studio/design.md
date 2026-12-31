# Design

## Context

本变更跨 `jugglework-desktop`（Electron 主进程、渲染器页面、utility process 游戏服务）与 `jugglework-server`（OpenCode 插件侧 Agent 工具桥），参考上游 `D:\workspace\github\opengame`（`main@bf4e9e422c66`）。

现状基线：

- `modules/openGame/projectStore.mjs` 只实现 `list/remix/open/tune/export`，模板固定为 `tidebreaker`，快照只收集 `index.html` 与 `*.webp`，修订号是 `game.json` 的 SHA-256；
- `apps/desktop/electron/openGameRuntime.mjs` 已具备 utility process 服务、独立 `session.fromPartition`、虚拟 HTTPS 源、CSP、`WebContentsView`、`layout` IPC 与 30 秒超时；
- `apps/app/src/react-app/shell/openGamePage.tsx` 是单页最小实现：模板卡 + 船速滑杆 + 试玩区 + 导出按钮；
- 资源经 `apps/desktop/scripts/buildOpenGame.mjs` 打成 `resources/openGame` 并附 `manifest.json` 哈希；
- 上游 `GameProjects`（`game-projects.ts`）已实现 `create/remix/read/write/validate/playtest/simulate/captureCover/export` 与 `logic.js` 运行器，但依赖 Studio 前端、Super Agent 适配、MCP/HTTP 服务与媒体网关。

目标可观察行为见 `specs/` 下三个新 capability 与 `desktop-jugglegame`，动机见 `proposal.md`。

## Goals / Non-Goals

**Goals:**

- 在本地桌面工作区内闭环「创意或模板 → Agent 创作 → 试玩 → 导出」，且任意新游戏工程（分离 JS/CSS/素材）都能被试玩与导出，不再受模板白名单限制。
- 保持单一写入口与整树修订：UI 与 Agent 的写入经同一服务、同一队列、同一修订号，过期写入必须冲突。
- 让 Agent 能力与用户界面使用同一服务契约，避免出现只有 Agent 能走、或只有 UI 能走的路径。
- 沿用 JuggleWork 的会话、模型、权限、导航、设计 token 与 i18n，不移植上游 Studio、账号体系、Super Agent 与 MCP 服务器。
- 工坊内部标识统一为 `jugglegame`，上游名称只出现在来源与对照语境。
- 试玩与导出共用同一份已校验快照；结果绑定修订号，失败或取消保留上一次可玩版本。

**Non-Goals:**

- 不实现上游的在线多人与房间服务器；新游戏仍以单人或本地同屏为边界。
- 不迁移上游媒体网关、图片/音频/3D 生成能力；本变更不要求素材生成即可交付可试玩游戏。
- 不实现本地商店、社区信息流、微信小游戏上传、云发布与账号体系。
- 不在首版实现多平台渠道导出（`playable`/`douyin_minigame`/`taptap`/`playgama`/`openpaas` 与 11 个广告网络）；它们需要独立的合规、体积与授权评审。
- 不把游戏页面接进宿主桥、模型、令牌或工具接口；也不让游戏源访问工作区其他文件。
- 不保留上游 Studio 的前端路由、设计系统或账号入口。

## Decisions

### 1. 内部命名统一为 jugglegame，上游名称只作来源

工坊在 JuggleWork 内部的标识一律使用 `jugglegame`：目录 `modules/juggleGame`、`resources/juggleGame`、`apps/desktop/electron/juggleGameRuntime.mjs`、`apps/app/src/react-app/shell/juggleGamePage.tsx`、IPC 与类型 `juggleGame*`/`JuggleGame*`、路由 `/workspace/:id/jugglegame`、i18n 前缀 `jugglegame.*`、工具名 `jugglegame_*`、能力编号 `jugglegame-*`、数据目录 `<workspace>/JuggleGame/`、标记文件 `.jugglework-jugglegame-v1`、测试与脚本名。

上游名称 `OpenGame`、`openmotion_game_*`、`GameProjects`、`openmotion://workflow`、`openmotion_get_project` 只允许出现在三类位置：`NOTICE.txt` 与许可证、与上游对照的文档、内部工具名映射表。面向用户的界面与 Agent 回复不得出现上游名称。

理由：上游项目名属于第三方产品标识，留在内部命名里会让代码、日志与用户文案持续暗示另一个产品；同时改名越早成本越低（当前只有单模板原型、未进正式发行包）。替代方案是只改新增代码、保留 `openGame*` 旧标识；拒绝，因为会长期存在两套命名，`openGame`/`jugglegame` 混用会重新引入歧义。

数据兼容策略：进入工坊时先查 `<workspace>/JuggleGame/`；不存在且存在 `<workspace>/OpenGame/` 时做一次性迁移（原子 rename，成功后写新标记）。两者同时存在时不做自动合并，保留两处并提示用户选择，避免把不同来源的工程混在一条索引里。旧标记 `.jugglework-opengame-v1` 按迁移处理。

### 2. 迁移「游戏领域契约与口径」，替换「运行时与外壳」

保留上游可观察语义：`game.json` 卡片字段、`starter`/`arcade-2d` 骨架、静态校验条目、`window.__omGame` 自检契约、`logic.js` 导出函数签名、试玩断言代码（`GAME_ASSET_LOAD_FAILED`、`GAME_BLANK_SCREEN`、`GAME_NO_VISUAL_RESPONSE`、`GAME_SELF_TEST_FAILED`）、ZIP 目录结构。替换：Studio 页面、Super Agent 适配层、MCP/HTTP 管理端、媒体网关。

`window.__omGame` 与 `GAME_*` 错误码刻意不改名：它们写在游戏源码与模板里，改名会让已纳入的模板与既有工程全部失效，收益只有字面统一。改名的边界因此是「JuggleWork 自有标识」，不是「所有字符串」。

### 3. 单一写入口放在 utility process，Agent 与 UI 都走它

`modules/juggleGame` 继续作为唯一写入者，在 `utilityProcess` 中运行，持有工作区 `JuggleGame/games/<gameId>/`。新增 `jugglegame_*` 工具不直接读写文件，而是向该服务发请求；UI 的创建、调参、删除、导出同样经 IPC 到同一服务。服务内维持串行队列与「当前任务」标记，重复请求合并且不并发写入。

理由：上游明确记录「两个进程即使指向同一目录，也不能共享写入队列」。若允许 Agent 用原生文件工具直写工程目录，修订号、状态机、素材清单与导出快照都会失真。替代方案是让 Agent 用内置文件工具写、服务用文件监听重建索引；拒绝，因为监听丢失事件、无法可靠地产生修订冲突，也无法在写入时同步状态机。

### 4. 修订号覆盖整棵树，并显式区分「可玩源码」与「辅助文件」

`revision` 改为工程树内容摘要：`game.json` + 所有可玩文件（入口 HTML、脚本、样式、相对素材）+ 设计文件，按稳定排序和时间戳无关的方式哈希。写入接口携带 `expectedRevision`；不匹配返回冲突并附带当前修订与变更摘要。仅改动非可玩辅助文件（`design/`、`assets/playtests/`）不改变可玩状态，但仍推进修订。

理由：现状修订只覆盖 `game.json`，Agent 改完脚本后旧修订仍然有效，UI 会误判「未变化」。替代方案是逐文件版本；拒绝，因为要枚举几百个文件并让 UI 维护向量时钟，成本高于整树摘要。

### 5. 会话交接使用宿主会话，不引入 Agent 运行时常驻

工坊把 `{ workspaceId, gameId, brief, entry: 'create' | 'continue' }` 提交给宿主；宿主在当前工作区创建或恢复会话，把「工程上下文 + 本次请求 + 可用工具」注入首个用户消息，并记录 `gameId ↔ sessionId` 绑定。模型选择、流式输出、取消、权限确认全部复用现有会话链路。再次进入项目时按绑定恢复。

理由：上游把交接指令塞进 Studio 的对话壳，JuggleWork 已有更完整的会话能力。替代方案是工坊内自建对话面板；若现有会话组件无法嵌入式复用，首版退化为「跳转到已绑定会话页 + 工坊顶部显示绑定与回跳」，二期再评估内嵌面板（见 Open Questions）。

### 6. 工具桥只暴露有语义的操作，并对上游工具名做映射

在 OpenCode 插件侧注册以下工具（与上游对应关系只写进来源文档）：`jugglegame_list_games`、`jugglegame_get_game`、`jugglegame_read_file`、`jugglegame_write_files`（含 `deletePaths`/`replaceAll`）、`jugglegame_update_meta`、`jugglegame_validate`、`jugglegame_playtest`、`jugglegame_simulate`、`jugglegame_capture_cover`、`jugglegame_set_status`，以及本实现新增的 `jugglegame_export`（上游导出是 `GameProjects` 方法而非 Agent 工具）。不暴露发布、微信上传、预告片、社区与合规审计能力。

绑定解析复用 `jugglework-mcp-workspace-policy` 的 `directory → workspaceId` 解析与受信会话上下文；工具调用必须能解析出当前工作区，且 `gameId` 必须在绑定集合内，否则拒绝。工具返回结构化结果，错误码沿用 `GAME_*` 以便技能与测试复用。

理由：工具名是模型可见面，保留上游 16 个工具会让模型调用不存在的发布/上传能力，也会把上游产品名泄露给用户。替代方案是保留原名以复用上游技能文本；拒绝，因为技能文本可以改写映射，而误调用会产生不可恢复的平台副作用。

### 7. 试玩分三层，证据强度不同且必须如实标注

- **手动试玩**：已有沙箱 `WebContentsView`，用户真实操作，作为「人类可玩」证据。
- **自动试玩**：独立离屏 `WebContents`（同一隔离分区、同一虚拟源与 CSP），按脚本执行 `key/mouse/wait/screenshot/burst/action`，等待 `phase !== 'loading'`，执行 `runSelfTests()`，比对关键资源与非纯色画面，产出截图与联系表。判定为「技术证据」，不等于可玩性或手感验收。
- **规则模拟**：仅当存在 `logic.js`，在受限执行环境内跑 `idle`/`reference` 路线，输出终局与最多 100 条时间线快照。判定为「规则证据」，不覆盖渲染。

上游用系统 Chrome/Edge + SwiftShader；本实现改用 Electron 自带 Chromium 离屏渲染。若某平台离屏 GPU 不可用，自动试玩必须返回降级结果（`unverified_env` + 真实原因），不得伪报通过。

理由：三者的失败信息不同，混在一起会让用户把「模拟通过」误读成「画面正常」。替代方案是只保留手动试玩；拒绝，因为 Agent 无法自行发现空白画面和自检失败，创作闭环会退化为盲写代码。

### 8. 导出遵循「快照 → 校验 → 打包 → 复验」

导出动作固定顺序：读取当前修订快照 → 静态校验（阻断级错误直接失败）→ 生成 ZIP 或单文件 → 由宿主写入用户选择路径 → 返回产物摘要（修订、文件数、大小、校验结果）。ZIP 内含可运行文件与 `NOTICE`/`LICENSE`；工程备份（`game.json` + `design/`）与可运行包分离，避免把内部元数据下发到分发物。

渠道导出不在首版：上游 `GAME_CHANNEL_EXPORT_FORMATS` 与 `PLAYABLE_NETWORK_SPECS` 需要平台体积硬上限（3–5 MB）、CTA 注入、MRAID 脚本约束与广告网络条款，属于独立评审范围。

### 9. 界面遵循 JuggleWork 三栏布局与设计 token

页面骨架沿用现有模式：最外层 `absolute inset-0 flex min-h-0 overflow-hidden bg-dls-sidebar mac:titlebar-drag`，内含 `AppNavigationRail` 与 `AppInsetSurface`。内容区为：

- 顶部工具条：工坊标题、项目切换、主操作（新建创作、导入模板、试玩、导出）、状态徽标（draft/building/ready/failed、修订短码）；
- 左栏 `var(--jugglework-left-sidebar-width)`，可折叠：模板库（精选、带来源与类型标签）与我的项目列表；
- 中央：试玩画布（沙箱视图区域，`ResizeObserver` + `juggleGameLayout` 上报，被浮层遮挡时传 `null`）、底部状态条（最近试玩结果、校验摘要、进度）；
- 右栏：创作面板（创意输入、会话绑定状态与回跳、工具调用进度、校验与试玩明细、封面预览），可折叠；窄屏降级为底部抽屉。

所有颜色、边框、圆角、动效使用 `dls-*`/语义 token，不新增调色板；文案进 10 个 locale 的 `jugglegame.*` 键；每个操作按钮与试玩区都有可访问名称，面板关闭后焦点回到触发控件。空态沿用现有卡片 + 表单结构，保持与「更多应用」入口一致的视觉层级。

理由：用户要求遵循 JuggleWork 布局风格；现有 `openGamePage.tsx` 已经是骨架，扩展而不是另起一套可减少设计漂移与回归面。替代方案是移植上游 Studio 的深色工作台；拒绝，因为会形成第二套视觉语言且难以复用现有导航与权限表现。

### 10. 模板与骨架按「可校验、可分发」子集纳入

首批纳入：`tidebreaker`（保留为既有验收样例）、1 个结构不同的 2D 模板、1 个带 `logic.js` 的模板（上游 475 个模板目录中实测 10 个带 `logic.js`），以及 `starter`/`arcade-2d` 骨架。每个模板在清单记录上游路径、修订、许可证与哈希；构建时逐文件校验，缺失或哈希不符则构建失败。

理由：上游模板数量不能作为可玩或可分发依据（475 个目录、262 个模板根 `index.html`），全量纳入会放大体积、许可与回归风险。替代方案是首次使用时在线拉取模板；拒绝，因为正式包禁止首启联网安装与自更新。

### 11. 失败、取消与回滚

创建失败删除半成品目录（沿用上游 `populate` 语义）；会话取消或模型失败保留最近一次可玩快照与状态；导出失败不修改工程；切换工作区、停用插件、切换账号时中止任务并清理进程与绑定；升级读到更高格式版本时提示升级并允许备份，不用旧版本覆盖。改名迁移失败时保留旧目录与旧标记，工坊提示可读范围而不是假装迁移成功。

### 12. 创意创建与交接内容

`create` 以 brief 为输入：标题取首个非空行（去掉尾随标点，最长 60 字），brief 原文存入 `game.json`，起始骨架固定为 `arcade-2d`，调用方可显式指定其它模板。复制发生在 `games/.create-*` 暂存目录，只有 `rename` 成功后目录才出现在项目列表；任何失败路径都删除暂存目录，磁盘与列表都不留半成品。命中 3D 关键词时只追加一条 `GAME_3D_SKELETON_UNAVAILABLE` 告警，不假装存在 3D 骨架。

交接内容在 `apps/app/src/react-app/shell/juggleGameHandoff.ts` 构造（纯函数，便于单测）：工程身份、brief 摘要（≤800 字，换行折成 ` / `）、当前修订、最近校验结论、最近自动试玩结论，以及可选的工具与技能引用（6.5 注册后注入）。每条结论按自身记录的修订判断是否过期，重新校验只刷新校验的时效，不会把旧试玩结论一并刷新；证据写入改为合并，避免校验覆盖试玩结果。

绑定的会话可能已不存在：进入时用 `session.get` 探活，失败则给出「重新开始对话」，新建后重新绑定；绑定回写失败只提示，不丢弃刚创建的会话。右侧面板关闭时提供「在会话页打开」，返回工坊按 `sessionStorage` 记住的最近工程恢复，而不是回落到列表第一个工程。

### 13. 服务外修改以「见证修订」识别

每次由服务自身完成的写入（创建、复制、绑定、调参、写入、改状态）都会在证据文件里记一条 `witness.revision`。读取时用当前整树修订与它比对，不一致即 `externalEdit: true`：说明有人用原生文件工具或外部编辑器改过工程。此时导出会被拒绝（错误码 `GAME_EXTERNAL_EDIT`），必须显式确认后才继续；服务再次写入会刷新见证，标记随之清除。校验属于读取，不刷新见证，避免「跑一次校验就把外部修改洗白」。

过期修订与外部修改是两回事：前者是并发写入冲突（`工程已被修改`），后者是内容来源可疑，两条路径分别报错、分别处理。用户界面在状态徽标旁显示「含服务外修改」，导出按钮改为「确认并导出 ZIP」。

### 14. 修订预算：流式哈希与摘要缓存

超过 2 MiB 的文件按 1 MiB 分块计算摘要，避免大素材整块进内存；未变文件按 `size + mtimeMs` 命中缓存，直接复用上次摘要。计数器（`revisions`/`files`/`hashed`/`cached`/`lastMs`）挂在服务句柄的 `metrics()` 上，便于验收时记录修订耗时而不污染 IPC 契约。已知取舍：缓存按进程生命周期累积、不淘汰，条目只是路径与摘要，单条体量可忽略；若后续工程数量级变化再引入上限。

### 15. 工具桥复用同一服务模块（stdio 传输）

Agent 跑在 OpenCode 引擎进程，工坊服务跑在桌面端。桥接不复刻业务逻辑，而是让同一份 `service.mjs` 增加第二种传输：无 `parentPort` 时按行读写 stdin/stdout，一行一个 `{ id, input }` / `{ id, result | error }`。插件用 `JUGGLEWORK_NODE_RUNTIME` + `ELECTRON_RUN_AS_NODE` 拉起该文件，每个工作区一个常驻子进程，空闲 5 分钟回收，单次调用 30 秒超时。

**已知取舍：这不是一个共享队列。** 界面写入在 Electron 的 utilityProcess 里，工具写入在插件拉起的子进程里，两个进程各有一份内存队列，指向同一目录。真正的串行化来自修订与见证：两者都携带期望修订，后到者收到 `GAME_REVISION_CONFLICT` 而不是覆盖；服务自身写入才刷新见证，跨进程写入会被识别。要做到字面上的单一队列，需要把服务搬到一个双方都能连的 broker（命名管道或独立服务进程），代价是服务生命周期与窗口解绑，与「工坊随窗口启停」冲突，故不采用。任务 6.3 的「同一队列」按此解释：冲突可判定、不覆盖、不丢写。

错误码在服务边界统一赋予（`GAME_REVISION_CONFLICT`/`GAME_NOT_FOUND`/`GAME_FILE_REJECTED` 等），直接抹掉 fs 的 `ENOENT` 之类原始码，插件与测试都按码断言而不匹配中文文案。

工具白名单只含创作动作（列工程、读工程、读文件、写文件、改元数据、校验、改状态）。导出、试玩、封面依赖宿主沙箱与保存对话框，留给 7–9 章；发布、上传、社区、审计类能力不注册——不能调用的能力无法被诱导调用。

### 16. 工具调用的会话归属

工具不接受「随便哪个工程编号」。调用先从上下文取会话身份，再用 `bound` 动作只读工程卡查出该会话绑定的工程（不读修订、不读证据，因此每次调用都便宜）。三种情况在打开任何工程文件之前就被拒绝：无会话身份 `GAME_SESSION_UNAVAILABLE`、会话未绑定工程 `GAME_PROJECT_NOT_BOUND`、编号不是本会话的工程 `GAME_PROJECT_MISMATCH`。这正是「跨工作区取到别人工程」的拦截点——即使 Agent 猜到编号，也只能拿到拒绝。

随包创作技能 `jugglegame-authoring` 只在交接里按名字注入，正文留在 `resources/skills/public-skills/jugglegame-authoring/SKILL.md`，由 `skill.test.mjs` 守卫：不出现上游名称、绝对路径、发布/社区类词汇，且提到的每个工具都必须是已注册工具。交接同时按工程形态给一句话路由：有 `logic.js` 走规则路线，没有就走纯页面路线。

### 17. 自动试玩：第二个视图，不是第二个沙箱

试玩复用一个隐藏的 `BrowserWindow`，它挂在**同一个隔离会话、同一个虚拟 HTTPS 源、同一套 CSP** 上，与预览视图共享沙箱而不是复制一份：没有 preload、没有宿主桥、没有 node、禁导航、禁下载、禁权限、禁外部连接。它在关窗时随运行时一起销毁；上一轮未结束时再调用返回 `GAME_PLAYTEST_BUSY`。

脚本是数据：`{ actions: [...] }` 先经纯模块 `juggleGamePlaytest.mjs` 校验（最多 40 个动作、等待 0–10s、按键 0–2s、指针 0–4096、总时长 ≤60s），非法输入在渲染器创建之前就被拒（`GAME_PLAYTEST_INVALID`），并附一个合法示例。

每次试玩从新文档开始，避免脚本之间串状态。就绪判定是「文档完成，且若页面声明了 `data-state` 则已离开 `loading`」，超时给 `GAME_PLAYTEST_NOT_READY`。断言三类失败：资源 404（`GAME_ASSET_LOAD_FAILED`，读渲染器自己的 `responseStatus`）、纯色画面（`GAME_BLANK_SCREEN`，32×18 网格方差 < 4）、脚本输入后画面签名与 `data-state` 都未变（`GAME_NO_VISUAL_RESPONSE`）。没有输入时只给 `GAME_STATIC_SCREEN` 告警，不冒充通过。

结论不是「通过」两个字，而是一条绑定修订的记录：`{ ok, revision, current, at, ms, environment, failures, warnings }`，经同一队列写入 `playtest` 证据，与 `validate` 证据**合并**而非互相覆盖。读取时按各自修订判定过期，所以改一次文件就把上次试玩变成「已过期」，而不是继续显示「通过」。运行时只记录它真正装载的那份字节对应的修订（`ctx.revision` 在每次 `open`/`write` 刷新时更新），因此结论不会挂到后来才出现的版本上。写证据失败只把 `recorded` 置 false，不把一次真实观察变成异常。

顺带修掉一个真实缺陷：`write` 之前只回工程卡，运行时内存里的快照仍是旧字节，导致写完之后预览与试玩看到的还是旧页面；现在写入后强制拉一次 `open` 快照再加载。

### 18. 截图放在工程之外，联系表自己合成

截图是给人看的证据，不是游戏的一部分，所以写进 `<workspace>/JuggleGame/diagnostics/<id>/<时间戳>/`，与 `games/` 平级而**不在工程树内**。这不是洁癖：截图若落在工程里，写文件本身就会改掉修订，而结论正是绑在那个修订上的——一次试玩会把自己的结论作废。同理，导出打包只走工程树，诊断目录天然进不了 ZIP（单测直接断言归档字节里没有 `shot-1.png` 与 `contact-sheet`）。

联系表的做法值得记一笔。第一版打算复用隐藏 runner，加载一张内联 `data:` 页面再 `capturePage`——被自己的请求过滤器挡了（`ERR_BLOCKED_BY_CLIENT`）。这个失败其实是好消息：那个过滤器正是试玩要证明的东西，为了让缩略图排版而开一个例外是本末倒置。改成纯 JS 合成：`juggleGameSheet.mjs` 解码捕获到的 PNG（8 位非交错、颜色类型 0/2/4/6）、按 `sheetLayout` 的几何最近邻缩放、再用 `zlib` 编码回 PNG。不引入图像库，不新开视图，四张单元测试覆盖往返编码、梯度无损、垃圾输入拒绝与「宽图在高单元里上下留边而非拉伸」。

上限：最多 12 张、合计 12 MB；超限不是试玩失败，而是**不写截图**并在证据里留 `skipped` 说明——观察的结论比它的插图重要。单张截图不生成联系表（`sheet` 恒为 null），服务端也再判一次，调用方要求了也不给。

### 19. 自检钩子是结论的一部分，不是可选项

`window.__omGame.runSelfTests()` 默认执行，只有调用方显式传 `selfTests: false` 才跳过（且非布尔值直接拒绝）。理由：一个「没有自检所以看起来没问题」的本局，比「自检缺了」更容易骗人。三种情况都判失败并各自成码——缺钩子 `GAME_SELF_TEST_MISSING`（附需要实现的契约）、抛异常或返回形状不对 `GAME_SELF_TEST_INVALID`（附合法示例）、断言未通过 `GAME_SELF_TEST_FAILED`（列断言名与 detail）。

钩子返回的是 agent 写的代码，所以形状在纯模块里校验：对象、至少一条、至多 64 条、每项为布尔或 `{pass: boolean, detail?: string}`，detail 截到 200 字符、名字截到 64。**不猜**：`{ok: true}`、`"pass"`、`true` 混在对象里这类近似形状一律拒绝，而不是宽容地当成通过——宽容会让「自检通过」变成一句没人验证过的话。

执行时机在就绪与空白判定之后、脚本输入之前：脚本可能修好棋盘，但那不能证明刚加载时是健康的。`arcade-2d` 骨架没有这个钩子，所以新建工程的首轮试玩会如实失败——这是设计意图，创作技能里已写明契约，补齐后即通过。

### 20. 环境不可用是第三种结论

「通过 / 失败」二分会在无 GPU、离屏渲染起不来、视图创建失败时撒谎：什么都没观察到，却报告一个结论。所以结果带 `verified` 字段，第三态是**未验证**——`ok:false, verified:false`，附 `reason` 与真实环境（平台、架构、Electron/Chromium 版本、`app.isHardwareAccelerationEnabled()`、`app.getGPUFeatureStatus().gpu_compositing`）。

判据落在「有没有可读的帧」上，而不是猜 Chromium 的内部状态：`capturePage()` 返回空图或 0×0 即 `GAME_PLAYTEST_UNVERIFIED`，因为此时连「是否纯色」都无从判断。视图创建失败与页面加载失败同样归入未验证并带上错误原文。未验证也写进证据（`playtest.verified=false`），卡片与交接文案各有专门措辞，`juggleGamePlaytestBadge()` 这个纯函数保证它不会被渲染成「通过」。

冒烟用故障注入证明这条路径：替换试玩视图的 `capturePage` 让它返回空图，断言 `verified=false`、`reason` 提到「帧」、证据落盘、卡片不显示通过；恢复后再跑一次即得到正常结论——「未验证」不会粘住。

### 21. 规则模拟跑在同一个沙箱渲染器里，而不是 Node

`logic.js` 是 agent 写的代码，如果直接在主进程 `import()`，它就有 `require`、有文件系统、有网络，也能永远不返回——那是把宿主交给被评审的对象。所以模拟复用试玩的隔离渲染器：新开一个隐藏视图，同源同隔离分区，`sandbox: true`、无 preload，页面和脚本由工坊自己提供（`/__jugglegame/simulate.html`、`simulate.js`、`rules.mjs` 三个保留路径，工程文件无法遮蔽），再把工程的 `/logic.js` 作为同源模块动态导入。`rules.mjs` 就是单测跑的那个 `juggleGameSimulation.mjs` 原文，所以「单测通过」和「运行时通过」说的是同一份实现。

**时钟必须显式走**。契约里 tick 是一条无玩家的动作（`applyAction(state, null, {type:"tick"}, ctx)`），生成、计时、拾取都在那条分支里；只跑玩家动作会让 `idle` 从「游戏自己跑」退化成「游戏静止」，并安静地报一个看起来合理的 0 分。这一条是拿 `arcade-2d` 试出来的：漏掉 tick 时它 600 tick 仍是 0 分且状态停在 `playing`，补上后才开始得分。

`ctx` 会随 tick 推进再传给 `setup`/`applyAction`/`validateAction`/`isGameOver`。早先传空对象时 `arcade-2d` 的 `nextSpawn` 直接变 `NaN`——`INVALID_STATE` 如实报错，但根因是我们的调用约定错了，不是模板错了。

**终止只能从线程外发生**：同步死循环不响应任何取消信号，所以超时 15 秒后销毁那个渲染器窗口，报 `GAME_SIMULATION_TIMEOUT`，下一次模拟重新建窗（冒烟验证了「超时→销毁→恢复」）。异常透传为 `GAME_SIMULATION_FAILED` 并带上规则自己的报错原文，非有限状态报 `GAME_SIMULATION_INVALID_STATE` 并指出是哪个玩家的哪个字段，被规则 `validateAction` 拒绝的动作报 `GAME_SIMULATION_INVALID_ACTION` 并指出第几 tick。非法计划在主进程就拒绝，连渲染器都不建。

无 `logic.js` 的工程不返回空结果：`GAME_LOGIC_UNAVAILABLE` 附「改用自动试玩，playtest 会驱动真实画面」的引导——模拟没有规则可跑，而试玩看的是画面，两者不能互相顶替。

### 22. 三类证据各占一格，封面按比例命名

证据模型是 `playtest` / `simulate` / `cover` 三个并列字段，加一个 `playtest.via`（`human` | `auto`）。没有聚合字段，也没有「整体通过」：`juggleGameEvidence()` 只返回四行独立结论，测试直接断言返回对象没有 `ok` 字段——想把它压成一个标记的人得先改这个纯函数，而不是在渲染层「顺手」取个与。

`simulate` 记 `scope: "rule-observations"`，`winner`/`tick` 只描述规则；`playtest.via` 由发起方显式传入（UI 按钮传 `human`，Agent 工具不传即 `auto`），一条记录只归入一个徽标。`stale` 逐项独立：改了文件，三项一起过期，但没人会用「模拟仍通过」抵消「试玩已过期」。

**封面落在工程树外，规格原句「写入工程素材」已在 spec 中改为「写入工坊封面目录」**。原因：封面写进 `games/<id>/` 就会改变整树修订，把刚刚通过的试玩与模拟全部作废，而封面本身是派生品、不参与游戏运行。因此封面写 `<workspace>/JuggleGame/covers/<id>/<orientation>-<WxH>.png`，按比例命名（同一比例重拍覆盖同一份产物，而不是堆文件），路径与修订记进 `evidence.cover` 与卡片 `checks.cover`；9.x 打包时按证据路径取图，不靠扫描目录。

封面按目标比例单独开窗（横屏 1280×720、竖屏 720×1280）再裁切，避免从 16:9 画面里「造」出竖屏像素；纯色帧在**写入之前**就拒绝（`GAME_COVER_BLANK`，附方差），所以「纯色不写入元数据」不是写完之后再清理，而是根本没有字节产生。未离开加载态或关键资源失败的页面报 `GAME_COVER_UNREADY`——截一张转圈的加载图当封面比没有封面更糟。

### 23. Agent 的观测走本机回环通道，按路径认领工作区

试玩、模拟、封面都要渲染器，而渲染器在 Electron 主进程里；Agent 插件只连得到 `service.mjs`（`projectStore`）。所以观测另走一条已经存在的通道：`ui-control-server.mjs` 新增 `POST /jugglegame/request`，与 `/office/selection`、`/native-actions/request` 同一套 Bearer 令牌与发现文件（`JUGGLEWORK_UI_CONTROL_DISCOVERY`）。

**按会话工作区路径认领**。插件优先用 OpenCode 会话的 `directory`；上下文只提供 `worktree` 时才使用它。非 Git 会话的 `worktree` 可能是全局项目的 `/`。`workspaceIdForRoot()` 只接受绝对路径，并匹配 `workspaceType === "local"` 且解析后相等的条目。工作区无法认领时返回 `GAME_WORKSPACE_UNAVAILABLE`，桌面控制通道无法发现或未注册时返回 `GAME_BRIDGE_UNAVAILABLE`。

**租约复用而不是新开**：若这个人正在看同一个工作区，直接用它现有的 lease，预览不闪；否则临时开一个 lease，结束时关掉并把原先的工作区（含原 lease）重新打开——一次 Agent 观测不该把别人的画面拆掉。

这一路上抓到一个真 bug：`open()` 会用同一个 lease 重开工作区，而旧子进程的 `exit` 监听器当时只比对 lease，于是「恢复上一个工作区」会被正在退场的旧子进程反手关掉。现在三处生命周期监听（子进程 `exit`/`error`、渲染器 `render-process-gone`）都改为比对 **ctx 身份**，冒烟里「切到别的工坊→Agent 观测→切回」这条路径专门守着它。

Agent 发起的试玩在证据里记为 `via: "auto"`：没有人看着这局，就不能借用「人类试玩」的可信度。工具结果只回标签、尺寸、路径与结论，截图字节和封面 PNG 留在工坊里。

### 24. 导出是「校验 → 快照 → 打包/内联 → 复验」，两种产物各有各的诚实

**产物与格式是两个维度**。`artifact` 只有 `runtime`（给玩家的一包文件）与 `backup`（迁移或继续编辑用的一包文件），`format` 只有 `zip` 与 `playable`（单个自包含 HTML）。允许的组合是 `runtime+zip`、`runtime+playable`、`backup+zip`；`backup+playable` 直接拒，因为一份工程备份不是能贴到广告位的物料。

- `runtime+zip` 带 `LICENSE` 与 `NOTICE.txt`，不带 `game.json`、`design/`、Markdown——卡片和设计笔记是工坊的东西，不是运行件。
- `runtime+playable` 把本地脚本、样式、图片三趟内联进一个文档；`limitBytes = 5 MiB`。CDN 引用、`<video>`/`<audio>` 一类无法内联的标签、ES module 入口都报 `GAME_PLAYABLE_UNINLINEABLE`，宁可失败也不出一份半残的广告。
- `backup` 带 `game.json` 与 `PROJECT-BACKUP.txt`，不带 `NOTICE.txt`：两种产物不能互相暗示。
- 三者都不含 `.jugglework-evidence.json`。证据是工坊的判断记录，不是作品。

**备份豁免的是确认，不是校验**。`runtime` 在工程被工坊之外改过时要人确认（`GAME_EXTERNAL_EDIT`）；`backup` 不要——它存在的理由正是把这种工程原样救出来。反过来说，`backup` 仍然照常报 `issues`，只是不因此阻断。

**失败要什么都不留**。先写同目录隐藏临时文件（`wx`），再 `rename` 到目标：目标要么完整出现，要么根本不出现，中途失败连临时文件一起删。上限超了、引用坏了、目录不可写，都停在写出之前，工程修订不动。

**Agent 不能挑路径**。`save: "workspace"` 时落在 `<root>/JuggleGame/exports/<projectId>/<revision 前 8 位>-<artifact>.zip|.html`，不弹保存框；人点按钮时走 `dialog.showSaveDialog`，取消返回 `{ exported: false, canceled: true }` —— 取消是决定，不是失败。

**修订必须自己说出来**。导出以某个修订为起点：缺修订直接拒（「导出需要以当前修订为起点」），修订过期按冲突处理。写完重新 `open` 一次，若期间工程又变了，`revisionChanged: true` 只作为提示——产物对的还是它开始时那份。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| Electron 离屏渲染与 SwiftShader 在部分平台不可用 | 自动试玩降级，创作闭环证据变弱 | P2 先在目标平台实测；无法渲染时明确返回 `unverified_env`，UI 显示「未验证」而非通过 |
| 整树哈希对大批量素材的成本 | 大工程修订计算变慢 | 按文件大小阈值走流式哈希，缓存未变文件摘要（以 mtime+size 命中），并对超过预算的工程给出可观测耗时 |
| Agent 工具与原生文件工具并存，用户手动编辑绕过服务 | 修订号失真、导出与预览不一致 | 文档与技能明确「工程只经工具写」；服务在读取时校验文件清单与哈希，发现外部改动即标记为外部修改并要求确认 |
| 会话交接依赖模型可用性 | 无模型时创作不可用 | 模板与骨架创建不调用模型；无模型时保留「复制模板即可试玩」路径并给出明确提示 |
| 改名迁移与旧数据目录并存 | 用户看不到旧工程或重复索引 | 一次性原子迁移 + 新旧目录并存时显式选择 + 迁移失败保留原目录 |
| 模板与素材许可 | 分发风险 | 只纳入有明确来源与许可的子集，`NOTICE.txt` 与清单记录上游修订、来源与改名映射 |
| 三栏布局在小屏拥挤 | 可用性下降 | 窄屏单列 + 抽屉，沿用现有断点与侧栏折叠语义 |

## Migration Plan

1. 先做命名迁移与服务契约扩展（`jugglegame` 标识、整树修订、校验、快照、模板库），保持现有 `tidebreaker` 与船速调参路径不变，跑通改名后的冒烟脚本。
2. 接入创作入口与会话交接，补工具桥；用「一句话创意 → 可试玩」端到端验收。
3. 接入自动试玩、规则模拟与封面截取，跑通带 `logic.js` 与不带 `logic.js` 两类样例。
4. 导出重做为「快照 → 校验 → 打包 → 复验」，并用断网解压试玩验收。
5. 切换工坊界面到三栏布局与 10 个 locale 文案，补齐键盘与辅助技术测试。
6. 资源打包与 `manifest.json` 升级，正式安装包验收后开放入口。

回滚：工坊开关保持默认关闭；出现回归可关闭新入口并停用服务，工程数据留在工作区。改名回滚只需把标识改回旧值并保留迁移后的目录，不反向搬迁数据。

## Open Questions

1. ~~创作对话是否必须内嵌在工坊右栏？若现有会话组件无法安全嵌入，首版采用「跳转已绑定会话页 + 回跳」，是否可接受？~~
   已定为**必须内嵌**。实现方式沿用 `file-window-conversation.tsx` 的最小装配：`LocalProvider` + `SessionShellConfigProvider` + `SessionDesktopConfigProvider` + `WorkspaceProvider` + `ReactSessionRuntime` + `SessionSurface`（`hostKind: "file"`、`isControlTarget: false`），会话 id 由工程卡片 `game.json` 的 `sessionId` 持久化，`bind` 动作带修订校验。入口在工坊页右栏（`data-testid="jugglegame-chat"`），未绑定会话时显示「开始创作对话」，创建后写回工程。工程身份以 `systemContext` 注入，不含令牌、绝对路径或其它工作区。
2. ~~首批模板清单是否按「`tidebreaker` + 1 个 2D + 1 个 `logic.js`」三条起步，还是需要指定具体模板 ID？~~
   已按此口径落地：`tidebreaker`（横屏，0.51 MB）、`arkanoid-blocks`（竖屏，分离式 `src/`，MIT，0.09 MB）、`tilt-temple`（竖屏，含 `logic.js` 与 `sdk.js`，0.15 MB）。清单在 `modules/juggleGame/templates/manifest.json`，逐文件记录 SHA-256、上游路径、上游修订、许可证、横竖屏与是否含规则模块；构建与首次复制前都会校验。骨架已直接纳用上游 `templates/game-kits/arcade-2d`（`client.js` 原样，补一张 `game.json` 以满足工程契约），登记为 `kind: "kit"`。
`coop-3d` 未纳入：其 `client.js` 在模块顶层执行 `new WebSocket(roomUrl)`，在沙箱 `connect-src 'none'` 下会直接抛错且阻断后续渲染；它还依赖 `vendor/three`（约 1.07 MB）与 `characters/Mage.glb`，并需要房间服务，与首版「不做在线多人」冲突。
若后续要 3D 起点，上游有 66 个自包含 3D 游戏（各约 0.7–0.95 MB，自带 `vendor/three.module.min.js`、无 `logic.js`），可作为 3D 参考模板单独评估，不并入本 change。
3. 渠道导出（可玩广告与平台包）是否要纳入本 change 的后续阶段，还是另开 change 单独评审合规与授权？
4. 是否允许用户直接在工坊内编辑源码文件（类 Code 面板），还是只保留 Agent 修改与有限元数据编辑？
5. ~~旧 `<workspace>/OpenGame/` 目录是否要自动迁移并删除旧目录，还是只做「读取兼容 + 提示用户手动迁移」？~~
   已定为**不迁移、直接删除**：仅当目录带本模块标记 `LEGACY_MARKER` 时才递归删除旧工程；未带标记的同名目录一律保留并回报 `legacyDirectory: true`，避免误删用户数据。
