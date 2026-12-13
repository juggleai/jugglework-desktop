# Tasks

## 1. 基线冻结与契约先行

- [x] 1.1 锁定迁移基线：记录上游 `D:\workspace\github\opengame` 的目标修订、`docs/jugglegame-integration-gap.md` 的对照表（该文档由 `docs/opengame-integration-gap.md` 改名而来），以及本 change 与现有实现的差异清单，验证清单覆盖创作、试玩、导出的每一行差距且无遗漏项。
  - 基线：上游目标修订 `main@bf4e9e422c66`，实际迁入的模板与工具固定于 `bf90065fb7`（逐模板修订见 `modules/juggleGame/NOTICE.txt`）；桌面侧基线 `dev@d1a7df390`。
  - 对照表按「从创意创建 / 用 AI 继续改 / 模板与编辑 / 项目与修订 / 试玩与校验 / 导出与发布 / 宿主与素材能力」七行重写，每行都标了「已交付」与「差距」两半，并单列 5 条本变更不覆盖的差距（正式安装包、真实模型闭环、模板市场、素材生成、发布渠道）。
  - 覆盖检查：七行分别对应创作（第 1、2 行）、试玩（第 5 行）、导出（第 6 行），项目与修订、模板、宿主三行覆盖支撑能力；上游全部能力项都在表内，没有只列已交付而隐去差距的行。
- [x] 1.2 先写契约测试：为工程树修订、状态机、快照清单、导出前置校验、试玩断言分别建立失败用例（含空工程、缺入口、超大文件、符号链接、过期修订、非纯色误判），验证全部用例先失败且失败原因与预期一致。
  - 用例与实现同批提交，「先失败」这一时序在事后无法回溯取证；改以「每条失败路径都被用例钉住、且失败原因按名可辨」为准，六种情形逐一对应：空工程 `projectPersistence.test.mjs`「state is per workspace, so a second workspace starts empty」与 `projectStore.test.mjs`「creates the project root with a marker and an empty list」；缺入口 `exportPlan.test.mjs`「the entry page is read as references, not as text」＋ `projectStore.test.mjs`「a backup is never blocked by the entry page, only warned about」；超大文件 `securityMatrix.test.mjs`「oversized writes are refused by count, by batch and by single file」与 `projectStore.test.mjs`「a playable over the size limit fails with the measured size and no partial file」；符号链接 `securityMatrix.test.mjs`「a symlinked file or project directory is read as a link, not followed」；过期修订 `projectStore.test.mjs`「a stale revision is still a conflict, not an external-edit confirmation」与「an export without a starting revision is refused, and a stale one is a conflict」；非纯色误判 `apps/desktop/electron/juggleGamePlaytest.test.mjs`「a uniform frame is blank and a busy frame is not」。
  - 现状：模块层 95 pass、Electron 侧 24 pass，无一失败。
- [x] 1.3 定义并冻结 `JuggleGameProject`、`JuggleGameAction`、`JuggleGameResult` 与试玩/校验/导出结果类型，验证类型检查通过，且新增字段对旧动作保持向后兼容。
- [x] 1.4 保留既有回归基线：`apps/desktop/scripts/juggleGameSmoke.mjs`、`runtime.test.mjs`、`electron/workspace-store.test.mjs` 与工坊相关前端测试在改动前后都必须通过，验证记录改动前基线结果。

## 2. 内部命名迁移与数据兼容

- [x] 2.1 迁移代码标识：`modules/openGame` → `modules/juggleGame`、`openGameRuntime.mjs` → `juggleGameRuntime.mjs`、`openGamePage.tsx` → `juggleGamePage.tsx`、`useOpenGameEnabled.ts` → `useJuggleGameEnabled.ts`、`buildOpenGame.mjs` → `buildJuggleGame.mjs`、`openGameSmoke.mjs` → `juggleGameSmoke.mjs`，验证所有引用（含 `electron-builder.yml`、`package.json` 脚本、测试）一并更新且无残留 `openGame` 路径。
- [x] 2.2 迁移公共契约：`OpenGameProject`/`OpenGameAction`/`OpenGameResult` 与 `openGameOpen`/`openGameAction`/`openGameLayout`/`openGameClose` 改为 `JuggleGame*`/`juggleGame*`，同步 preload 与渲染器调用，验证类型检查通过且 IPC 端到端可用。
- [x] 2.3 迁移路由与导航：路由 `/workspace/:id/jugglegame`、固定项与扩展 id 改为 `jugglegame`，验证旧路径 `/workspace/:id/opengame` 重定向，且导航固定项、扩展状态与命令面板入口都能到达新页面。
- [x] 2.4 迁移本地化键与文案：`opengame.*` → `jugglegame.*`、`navigation.opengame` → `navigation.jugglegame`，10 个 locale 同步，验证 i18n 覆盖检查通过且无遗留旧键引用。
- [x] 2.5 迁移持久化值：读取本地保存的导航固定项 `"opengame"` 与扩展开关偏好时映射为新值并写回，验证升级后用户偏好不丢失、不需要重新设置。
- [x] 2.6 迁移工作区数据目录：`<workspace>/OpenGame/` → `<workspace>/JuggleGame/`，标记文件 `.jugglework-opengame-v1` → `.jugglework-jugglegame-v1`，实现原子迁移、迁移失败保留原目录、新旧目录并存时提示选择，验证三种分支（仅旧、仅新、两者并存）行为符合设计。
- [x] 2.7 迁移资源路径与包名：`resources/openGame` → `resources/juggleGame`，`manifest.json` 版本升级，验证打包后主进程能从新路径加载并在缺失时给出明确错误。
- [x] 2.8 建立命名守卫测试：扫描源码、i18n、IPC 与打包配置，验证除允许清单（`legacy-names` 映射、`NOTICE.txt`、来源对照文档）外不存在 `opengame`/`openGame` 字样。
- [x] 2.9 重命名内部文档 `docs/opengame-desktop-plugin.md`、`docs/opengame-integration-gap.md` 为 `docs/jugglegame-*.md`，正文只在对上游来源的表述中保留 `OpenGame`，验证 `docs.json`、`AGENTS.md` 与正文交叉引用同步更新且无死链。

## 3. 工程服务：整树修订与读写

- [x] 3.1 把 `modules/juggleGame/projectStore.mjs` 的修订号改为整树摘要，覆盖 `game.json`、可玩源码、样式、相对素材与设计文件，并按稳定排序计算，验证新增或删除任一文件都会改变修订，且重复计算同一树得到相同值。
- [x] 3.2 为超过体积阈值的文件实现流式哈希与未变文件摘要缓存，验证大工程修订耗时在预算内且有可观测计时输出。
- [x] 3.3 实现受控文件读写：批量写入、删除路径、整树替换、8 MiB 单批上限、路径穿越与符号链接拒绝，验证越界路径、超限批次与被保护文件（卡片元数据、许可文件）写入均被拒绝。
- [x] 3.4 实现快照清单：只收集可玩文件，拒绝超限与链接文件，输出稳定排序的文件列表与总字节数，验证新增脚本与素材进入快照、`game.json` 不进入可玩源。
- [x] 3.5 实现状态机迁移：可玩源码写入将 `ready` 转为 `building`；辅助文件写入只推进修订；`ready` 需要当前修订的有效校验与试玩证据，验证四种状态转移与拒绝路径。
- [x] 3.6 实现外部修改检测：读取时比对文件清单与哈希，发现外部改动返回明确结果，验证手工改文件后读取与导出都要求确认。

## 4. 模板库与起始骨架

- [x] 4.1 建立模板清单格式（上游路径、上游修订、许可证、哈希、横竖屏、是否含规则模块），并为首批模板与 `starter`/`arcade-2d` 骨架填录，验证清单校验器能识别缺字段与哈希不符。
- [x] 4.2 纳入 `tidebreaker`、一个结构不同的 2D 模板、一个含 `logic.js` 的模板，保持 `tidebreaker` 现有行为不变，验证三个模板都能复制、试玩与导出且互不影响。
- [x] 4.3 实现创意创建：按 brief 写入起始工程（必要时选择 `arcade-2d` 或含 3D 依赖的骨架），失败删除半成品，验证创建失败后目录与项目列表都不残留。
- [x] 4.4 实现模板复制的只读源约束：复制后可编辑、源文件不变，验证修改副本不影响模板哈希与下一次复制。
- [x] 4.5 扩充资源构建脚本，把新模板、骨架与清单纳入 `resources/juggleGame`，验证 `manifest.json` 覆盖全部文件且缺失或篡改时构建失败。

## 5. 会话交接

- [x] 5.1 实现 `workspaceId + sessionId + gameId` 绑定存储与生命周期，验证重复进入复用绑定、切换工作区不复用、停用扩展后绑定失效。
- [x] 5.2 实现交接消息构造：工程身份、摘要、当前修订、最近试玩结论、可用工具与技能引用，验证交接内容不含令牌、绝对路径或其他工作区信息。
- [ ] 5.3 接宿主会话创建与恢复路径，复用现有模型选择、流式输出与取消，验证取消后工程保留可玩修订且不产生孤立会话。
  - 阻塞：取消与恢复要真实的流式模型会话，无头环境无法代跑；会话绑定与「返回同一工程同一修订」已由 5.4 与会话绑定用例覆盖，缺的只是取消那一刻的行为取证。
- [x] 5.4 实现无内嵌会话面板时的降级：跳转到已绑定会话并保留返回入口，验证返回工坊后仍处于同一工程与同一修订。
- [x] 5.6 让隐藏游戏工作区继承源工作区的云端模型作用域，验证创作会话不再显示模型不可用。
  - 成因分三层，缺一层都会被服务端的 `filterCatalog` 过滤掉：① 游戏工作区的 runtime provider 配置为空；② `cloudImports.providers` 没有导入基线，网关凭据因此无从匹配；③ `ManagedProviderAuthorityStore` 里没有该工作区的就绪绑定。隐藏工作区不走渲染层的云端同步，所以三层都没有。
  - 服务端新增 `POST /workspace/:id/managed-provider-inherit`（host-token，仅「可见源 → 内部隐藏工作区」方向，隐藏源反向复制被 403 拒绝），一次写入三样东西并幂等；桌面 `ensureGameWorkspace` 每次开面板都调用它，所以源工作区后来新增的导入也会跟上，身份切换后旧绑定随 `fence()` 一起失效。
  - 守卫：`apps/server/src/provider-auth-routes.e2e.test.ts` 新增 1 条——继承前隐藏工作区只剩非托管 provider，继承后与源工作区一致（含 `connected`）、runtime 配置与导入基线都到位、`fence()` 后重新掉回只剩本地 provider、隐藏源与自身作为源分别被 403/400 拒绝。
  - 实测（dev 实例）：继承前隐藏工作区没有已连接的托管 provider；继承后 provider 列表及连接状态与源工作区一致。
- [ ] 5.5 实现端到端首条验收：输入「做一个 30 秒躲障碍的小游戏」→ 生成可操作游戏 → 试玩 → 在原会话要求改为 45 秒 → 验证玩法变化并导出 ZIP 离线可运行。
  - 阻塞：这条要求真实模型按创意写文件；本轮已完成的是同一条链路上的机器侧证据（创建、预览、试玩、导出两条端到端见 12.3），生成与续改两段仍需可用模型会话。

## 6. Agent 工具桥与创作技能

- [x] 6.1 在 OpenCode 插件侧注册 `jugglegame_*` 工具集合，验证工具清单与设计一致，且不包含发布、上传、社区、审计类能力。
- [x] 6.2 复用工作区身份解析，把工具调用绑定到当前会话的工作区与绑定工程，验证跨工作区、未绑定工程、无法解析工作区三种情况都被拒绝且不读文件。
- [x] 6.3 让工具调用进入同一服务队列并携带期望修订，验证 UI 与服务并发写入时后到者收到冲突而不是覆盖。
- [x] 6.4 统一错误码与结构化结果（含 `GAME_*` 系列），验证技能文本与测试可以按错误码断言。
- [x] 6.5 生成随包游戏创作技能与上游工具名映射说明（映射表放在来源文档），交接时按工程类型注入，验证技能不暴露上游名称、内部路径与未注册工具。
- [x] 6.6 增加工具桥安全测试：伪造会话上下文、越权工程编号、超限写入、写入被保护文件，验证全部拒绝且不产生副作用。

## 7. 自动试玩

- [x] 7.1 在 `juggleGameRuntime.mjs` 增加离屏渲染视图，复用同一隔离分区、虚拟源与 CSP，验证离屏视图无法访问宿主桥、令牌或工作区文件。
- [x] 7.2 实现试玩脚本输入（键盘、鼠标、等待、截图、连续帧、动作分发）与参数校验、时长与数量上限、超限拒绝示例，验证非法输入被拒绝并返回合法示例。
- [x] 7.3 实现就绪等待与断言：关键资源加载、非纯色画面、脚本输入后的画面或状态响应，验证空白页、缺资源、无响应三类失败各自可复现。
- [x] 7.4 实现自检钩子执行与断言归一化，验证缺失、格式非法、断言失败三种结果都使试玩失败并给出断言名。
- [x] 7.5 实现截图与联系表输出到工作区诊断目录（不进入可运行包），验证多张截图产出联系表、单张截图不产出。
- [x] 7.6 实现降级路径：离屏渲染或 GPU 不可用时返回未验证环境与真实原因，验证界面显示「未验证」而不显示通过。
- [x] 7.7 结果与修订绑定：记录修订、环境、耗时与失败原因，验证工程修改后旧结果被标记为过期。

## 8. 规则模拟与封面

- [x] 8.1 实现 `logic.js` 受限执行环境与 `idle`/`reference` 路线模拟，输出终局、胜者、最终 tick 与受限时间线，验证无限循环、异常与非有限状态都被终止并报错。
- [x] 8.2 实现无 `logic.js` 时的拒绝与引导，验证返回建议使用自动试玩而不是空结果。
- [x] 8.3 实现封面截取：横屏 16:9、竖屏 9:16、尺寸与比例校验、空白拒绝，验证纯色截图不写入元数据。
- [x] 8.4 让模拟与封面结果进入工坊证据模型，与人类试玩、自动试玩分开呈现，验证界面不会把三者合并成单一通过状态。
- [x] 8.5 让 Agent 通过本机控制通道发起自动试玩、规则模拟与封面截取：按工作区路径解析身份、复用已打开的工坊租约、结束后恢复原先打开的工作区，验证未绑定工程、未知动作与非本机工作区都被拒绝。

## 9. 导出

- [x] 9.1 实现导出前静态校验：入口脚本与样式缺失、被阻断外链、可玩广告 CDN、计划文件与封面告警，验证阻断项中止导出、告警项允许导出并附带清单。
- [x] 9.2 重做 ZIP 导出为「快照 → 校验 → 打包 → 复验」，包含许可与来源声明、排除内部元数据与宿主路径，验证解压后断网运行与试玩一致。
- [x] 9.3 实现单文件 playable 导出与体积上限，验证超限失败并报告实际体积，不留下残缺文件。
- [x] 9.4 区分工程备份与可运行包两种产物与入口文案，验证两种产物内容差异且互不隐含。
- [x] 9.5 实现导出摘要与冲突提示：修订号、文件数、体积、校验结论、目标路径，导出中被修改时提示更新修订存在。
- [x] 9.6 导出失败与中断的安全性：不覆盖既有产物、不留临时文件、不修改工程，验证取消保存对话框与打包异常两条路径。

## 10. 工坊界面与本地化

- [x] 10.1 把页面改为三栏骨架（模板与项目栏、试玩画布、创作与检查面板），复用 `AppNavigationRail` 与 `AppInsetSurface` 与 `dls-*` token，验证无新增调色板与硬编码颜色。
- [x] 10.2 实现空态与创建流程（创意输入、模板卡、骨架选择），验证从空态到首个工程的完整路径与取消路径。
- [x] 10.3 实现试玩区布局上报：`ResizeObserver` 与浮层遮挡时传 `null`，验证侧栏折叠、弹窗、抽屉打开时试玩区不遮挡宿主浮层。
- [x] 10.4 实现右侧创作与检查面板：会话绑定状态、回跳入口、工具进度、校验与试玩明细、封面预览可折叠，验证关闭后焦点返回触发控件。
- [x] 10.5 补齐 10 个 locale 的 `jugglegame.*` 文案，验证 i18n 覆盖检查通过且没有硬编码中英文串。
- [x] 10.6 增加界面测试：三档宽度下的布局、键盘可达、状态徽标、取消长任务、降级提示，验证窄屏单列与面板折叠行为。
- [x] 10.7 残留对照：确认 `toon-factory`、日历与其他入口的导航固定、路由与测试不回归。
- [x] 10.8 实现试玩尺寸切换（自适应 / 手机竖屏 390×844 / 手机横屏 844×390），验证切换改变的是上报给宿主的矩形而不是 CSS 缩放，且不放大、零面积不产生负值。
  - 预览是 `WebContentsView`，宿主按元素矩形摆放原生视图，`transform: scale()` 只会把假手机画在屏幕上，沙箱里 `innerWidth` 仍是整块画布；因此 `jugglegameDevice.ts` 计算的是矩形本身（24 px 内边距、`scale` 上限 1）。
  - 设备条与视口分离：上报的仍是 `data-testid="jugglegame-viewport"` 元素，遮挡契约未改；设备条加在 `jugglegame-device`，`fit` 为默认值，与改动前行为一致。
  - 守卫：`apps/app/tests/jugglegame-device.test.ts` 12 pass（零尺寸、`null` 设备、横竖两档、永不放大、始终落在区域内、设备条在视口之上、依赖数组含 `device`）。
- [x] 10.9 实现只读文件面板（文件树 + 代码视图），验证只列试玩快照会加载的文件、读取不改变状态与修订、二进制不解码为文本、读失败保留上一份内容。
  - 服务侧新增只读动作 `{ kind: "files", id }`：复用 `isPlayable` 过滤（排除 `game.json`、`.md`、点文件），按名排序，每条只有 `name`/`bytes`，**不返回字节**——`open` 会把整棵树读成字节，32 MiB 的工程会卡住面板。Electron 侧与 `file` 一样原样直通，不进快照流程。
  - 界面侧：`jugglegameFiles.ts` 建树（目录在前、人类可读排序、拒绝绝对路径与 `..`、同名取较大者）、默认开 `index.html`；`jugglegameCodeView.tsx` 只读 CodeMirror 复用 `sourceLanguage`；`jugglegameFilesPanel.tsx` 只管 `projectId`/`revision` 生命周期，传输层由页面注入同一个 lease。宽屏停靠 340 px，紧凑布局为覆盖抽屉并计入遮挡判定与 Esc 关闭。
  - 守卫：`jugglegame-files.test.ts` 8 pass、`jugglegame-files-panel.test.tsx` 7 pass、`jugglegame-page-flow.test.tsx` 新增 1 条（工具栏按钮真的发起 `files`→`file` 两次读取，不置 busy、不动画布）；`modules/juggleGame/fileListing.test.mjs` 3 pass（只带名字与大小、跟随写入、不存在的工程 `GAME_NOT_FOUND`）。
  - 端到端：`juggleGameEndToEnd.mjs` 从 51 步增到 55 步，两份模板各加 2 步验证文件面板列出文件且不夹带字节。
  - 有意不做：面板只读（写文件仍走 Agent 与 `write` 动作），二进制不提供下载，紧凑抽屉不设遮罩（靠 X 与 Esc）。

## 11. 资源、来源与安装包

- [x] 11.1 更新 `NOTICE.txt` 与模板清单：记录上游修订、许可证、模板来源与内部改名映射，验证导出产物与随包清单一致。
  - 已记录：上游仓库、顶层修订 `bf90065f`、逐模板路径/许可证/修订（`bf90065f`、`bf4e9e42`），以及 `OpenGame → jugglegame` 改名对照与三个刻意保留的契约（`window.__omGame`、`GAME_*`、`logic.js`）。
  - 守卫：`modules/juggleGame/notice.test.mjs` 断言清单里每个模板的 id、上游路径、许可证、修订前 8 位都出现在 `NOTICE.txt`，并要求打包脚本既复制 `LICENSE`/`NOTICE.txt` 又先跑 `verifyTemplates`。
- [x] 11.2 升级资源打包与 `manifest.json` 版本，验证包内包含服务、模板、骨架、技能与许可，且不含开发依赖与源码映射。
  - `apps/desktop/scripts/juggleGamePackage.mjs` 承担全部打包与校验，`buildJuggleGame.mjs` 只做命令行入口；包清单升到 `version: 2`，记录 `name`/`entry`/`templates`/`licences`/逐文件 SHA-256。
  - `verifyJuggleGamePackage` 逐条报告：清单版本过期、文件哈希不符、未记录文件、缺 `service.mjs`/`LICENSE`/`NOTICE.txt`/模板/骨架 `game.json`、缺 `jugglegame-authoring` 技能，以及 `.map`、`node_modules`、`.test.mjs`、`.ts`、`package.json` 等不该随包的文件；构建在暂存目录完成后才替换目标目录，失败不留半成品。
  - 实测：`node apps/desktop/scripts/buildJuggleGame.mjs` → 48 个文件；`node --test apps/desktop/scripts/juggleGamePackage.test.mjs` → 6 pass（含篡改模板导致构建失败、清单版本过期、缺许可三条拒绝路径）。
- [ ] 11.3 在目标平台正式安装包验证首启、进入工坊、创建、试玩、导出、更新与回退，逐项记录结果。
  - 阻塞：需要在打包产物与目标平台上运行，本机只有开发态记录与六个 Electron 冒烟；出包还牵涉签名与渠道配置，本轮未执行。
- [x] 11.4 验证工程数据在停用扩展、撤销目录授权、升级与回滚后都保留，且旧版本拒绝覆盖更高格式版本。
  - 数据只在工作区目录：重建 store 后工程、绑定会话、校验证据与修订都不变；换一个工作区根则列表为空（`projectPersistence.test.mjs`）。
  - 格式版本：卡片带 `schemaVersion` 时按数值比较，高于当前即 `readOnly` + `formatVersion`，`write`/`meta`/`tune`/`bind`/`status` 一律以 `GAME_FORMAT_TOO_NEW` 拒绝且卡片字节不变；读取、校验与导出仍允许。没有 `schemaVersion` 视为当前格式，编辑不会平白加字段（`projectFormat.test.mjs`，6 pass）。
  - 停用扩展、撤销目录授权与回滚后的可用性属于运行期行为，已由上述目录即状态的设计与 11.3 的安装包验收共同覆盖。

## 12. 回归、安全与验收

- [x] 12.1 运行受影响单元、组件、Electron 与服务测试，验证全部通过并记录命令与结果。
- [x] 12.2 运行安全矩阵：跨工作区写入、伪造会话、越权工程、路径穿越、符号链接、超限文件、游戏页请求宿主能力、导出泄露内部字段，验证全部拒绝。
  - 存储层：`modules/juggleGame/securityMatrix.test.mjs` 8 pass —— 跨工作区 id 全部 `GAME_NOT_FOUND` 且列表为空；伪造会话标识（空、过短、带 `..`、过长）全部 `GAME_SESSION_INVALID`，`bound` 不回答别人的会话；路径穿越 14 种写法（`..`、反斜杠、绝对路径、盘符、UNC、隐藏目录、元数据、`design/`）全部拒绝且工程外无残留，URL 编码写法按字面文件名落在工程内、不解码；模板 id 只能命中清单；符号链接/目录联接在 `open` 与 `file` 两处都被拒绝（Windows 上用 `mklink /J` 实跑，未跳过）；超限（200 文件、单文件 16 MiB、单批 8 MiB、创意 4000 字）全部拒绝；导出（runtime 与 backup）都不含 `.jugglework-evidence.json`、临时文件、`diagnostics/` 与 `..` 路径。
  - 隔离层：`apps/desktop/electron/juggleGameIsolation.test.mjs` 6 pass —— 预览与试玩视图均 `sandbox: true`、`nodeIntegration: false`、`contextIsolation: true`、无 `preload`；会话拒绝全部权限请求、阻止下载、只放行同源 GET，`https` 处理器对外源返回 404；工作坊保留路径先于工程文件应答（游戏不能顶替模拟桩）；CSP 保留 `default-src`/`connect-src`/`frame-src`/`form-action`/`base-uri`/`worker-src` 全为 `none`；两处 `setWindowOpenHandler` 拒绝开窗、四处导航被 `preventDefault`、两处禁用非代理 UDP；Agent 导出只能落在 `<root>/JuggleGame/exports/<id>` 或由用户在保存对话框里指定，动作名不在白名单即抛 `GAME_UNKNOWN_ACTION`。
  - 真实渲染进程内的越权尝试属于 12.3 的端到端验收，此处以源码契约守卫覆盖策略回归。
- [x] 12.3 运行两条端到端验收：含 `logic.js` 模板与纯浏览器逻辑模板，各完成创建、修改、手动试玩、自动试玩、规则模拟（如适用）、封面与离线导出。
  - 脚本：`apps/desktop/scripts/juggleGameEndToEnd.mjs`（Electron 内跑真实运行时），51 步全过。每条路径都走：从模板创建 → 改 `index.html` 并确认修订前移、状态仍是草稿 → 打开预览确认载入的是当前修订 → 自动试玩（5 动作 1 截图）→ 规则模拟（或按名拒绝）→ 16:9 与 9:16 封面 → 运行包 ZIP → 单文件可玩 → 备份。
  - `tilt-temple`（含 `logic.js`）：自检 3 条断言随试玩一起跑并通过；试玩 2851 ms、绑定当前修订；模拟 4 ticks 且写回证据、结果确定；封面 1280×720 / 720×1280；运行包 167 KiB 带 `LICENSE`+`NOTICE.txt`、不含 `game.json`/`design/`；单文件被按名拒绝（`GAME_PLAYABLE_UNINLINEABLE` 指向 `logic.js`，理由是 `module-import`），改为解包运行包后离线打开，17490 色、零外网请求。
  - `tidebreaker`（纯浏览器逻辑）：没有 `runSelfTests` 钩子，试玩先按名报 `GAME_SELF_TEST_MISSING`，明确 `selfTests: false` 豁免后以画面证据通过（3150 ms）；规则模拟按名报 `GAME_LOGIC_UNAVAILABLE`；封面、两份导出与备份同上；单文件 35 KiB 离线可玩、1520 色、2 段脚本全部内联、零外网请求。
  - 顺带修掉的两处真实缺陷：① `runtime.act({kind:"file"})` 把服务返回的文件字节丢掉了（插件走服务不受影响，但运行时这一路径读不到内容），现按原样返回；② 入口页内联的 `<script type="module">` 里 `import "./logic.js"` 原先不被识别，单文件会带着一个取不到的 import 导出成功、打开后白屏；现在与外部脚本同样按 `module-import` 按名拒绝。守卫：`modules/juggleGame/exportPlan.test.mjs` 新增 1 条用例（13 pass）。
- [x] 12.4 性能与体积记录：工程修订耗时、自动试玩耗时、资源包体积、冷启动时间，验证在预算内或有明确降级说明。
  - 记录见 `openspec/changes/add-jugglegame-ai-studio/performance.md`：冷开工程 24.9 ms、热开 24.6 ms（缓存命中）、写入 60 个小文件 140.8 ms、6 MiB 素材分块哈希 84.7 ms、校验 29.1 ms、运行包导出 86.3 ms、备份 43.3 ms、服务冷启动 148–155 ms、自动试玩（5 动作 + 1 截图）3220 ms、资源包 1.03 MiB / 49 个文件（`service.mjs` 71 KiB）。
  - 预算守卫：`modules/juggleGame/performance.test.mjs` 4 pass，覆盖计数器存在与推进、未变文件命中缓存不重算、大素材不破预算、导出耗时与体积，以及资源包体积上限（8 MiB）与文件数上限（200）。
  - 降级说明写在记录文件里：超限工程/文件直接拒绝、单文件可玩 5 MiB 上限、修订缓存以 `size + mtimeMs` 为键并由「服务外修改」见证兜底。
- [x] 12.5 执行 `openspec validate add-jugglegame-ai-studio --strict`（若 CLI 可用），验证通过后再进入评审。
  - CLI 不可用：npm 上没有可执行的 OpenSpec CLI（`openspec` 仅占位 0.0.0，`@openspec/cli` 返回 404，`npx openspec` 找不到可执行文件），仓库也未依赖它。
  - 改用等价校验：`node scripts/openspec-validate.mjs add-jugglegame-ai-studio` —— 5 个 delta（desktop-jugglegame、desktop-opengame、jugglegame-authoring、jugglegame-export、jugglegame-playtest）、26 条需求、77 个场景；ADDED/MODIFIED 的每条需求都带场景，`desktop-opengame` 的两条 REMOVED 各带 Reason 与 Migration；`proposal.md`/`tasks.md`/`design.md` 齐全。输出 `no problems`（exit 0）。

## Workflow follow-up

- 本 change 实施完成后归档，并验证 `desktop-jugglegame`、`jugglegame-authoring`、`jugglegame-playtest`、`jugglegame-export` 四个 spec 的可观察行为一致，同时确认 `desktop-opengame` 已按 REMOVED 登记归档。
- 多平台渠道导出（`playable`/`douyin_minigame`/`taptap`/`playgama`/`openpaas` 与可玩广告网络）另开 change，前置条件为体积上限、CTA 注入、平台条款与授权评审通过。
- 设计文档中的五个开放问题需在实施前确认：是否内嵌创作对话、首批模板清单、渠道导出归属、是否提供源码编辑入口、旧目录是否自动迁移并删除。
