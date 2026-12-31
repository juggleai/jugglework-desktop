# 游戏工坊：OpenGame 全量模板迁移与按需分发方案

状态：六批共 417 项已公开上传，桌面默认信任六个独立签名目录。基线：OpenGame `020b931b7f`。第 1–6 节保留原评估，最新进度见第 16 节。

分析对象：`D:\workspace\github\opengame\templates\`（上游仓库当前工作区快照）。结论只针对模板内容本身，不含上游的 Studio / 后端。

## 一、结论先行

**内容层面几乎全是好牌，工程层面不能整体照搬。**

- 内容：475 个模板里 462 个有本地入口，不代表全部能运行。此前抽测 8 个样本，7 个可运行的通过，另 1 个缺入口；详见下表。
- 工程：全量 = **125.8 MiB / 5983 个文件**，而资源包预算是 **8 MiB / 200 个文件**。体积超 15 倍，文件数超 30 倍。这不是调一个常量就能过的事——`performance.test.mjs` 的守卫、安装包尺寸、`import.meta.glob` 的封面打包都会同时崩。

所以问题不是"能不能迁移"，而是"迁多少、怎么分发"。

## 二、实测证据

脚本：临时探针，把模板原样放进 `JuggleGame/games/<uuid>/`（卡片 `id` 改成目录名），再用真实的 `juggleGameRuntime` 打开、校验、试玩、截图、导出、截封面。

| 样本 | 代表什么 | 结果 |
| --- | --- | --- |
| `air-hockey-2pg` | 2D + ESM + sdk.js + 自检钩子 | 7 条自检全过，导出 67 KB / 12 文件，单文件按名拒绝（`module-import`） |
| `3d-mahjong` | three.js 3D，863 KB | 7 条自检全过，WebGL 在沙箱 CSP 下正常，导出 872 KB / 15 文件 |
| `castle-crush` | 自带 `logic.js` | 3 条自检过，规则模拟 `tick 4 / 时间线 4` |
| `sky-runner` | ESM + `logic.js` + 自带 fetch，**77 个文件**（全库最多） | 全流程通过，模拟 `tick 4`，导出 217 KB / 78 文件 |
| `video-jigsaw` | 用 `<video>` + 本地 mp4 | 7 条自检过（`media-src 'self'` 够用） |
| `3ix3eq7jt7nfxngibmkhvh-sv` | AI 流水线自动生成的 id | 6 条自检过，全流程正常 |
| `harbor-skirmish` | 无自检钩子、单文件 HTML、自带 fetch | 豁免自检后通过，且**单文件可玩导出成功 815 KB**——全库少数能出单文件的形态 |
| `gold-miner` | 下载频道模板（仓内只有卡片和封面） | 校验即 `GAME_ENTRY_MISSING`，试玩空白，导出失败 |

封面两张（16:9 与 9:16）在 6 个可运行样本上都成功，`720×1280` 无异常。单轮试玩 3.4–6.6 秒，没有超时风险。

## 三、全量分类

| 档 | 数量 | 含义 |
| --- | --- | --- |
| A 直接可用 | **352** | 有入口 HTML、有 `window.__omGame`、封面文件在仓内、id 合规 |
| B 需小改 | **106** | 100 个只有远程封面 URL、16 个无自检钩子、1 个 id 超长（有重叠） |
| C 需要单独处理 | **4** | 2 个用 Worker（CSP `worker-src 'none'` 会拦），2 个自带 `fetch`（实测未影响） |
| D 仓内没有入口 | **13** | 上游自己走下载频道：只有 `game.json`（+封面），HTML 由 `game-downloads.json` 的 sha256/URL 提供 |

补充数字：

- 有本地入口 **462**；此前评估中缺自检钩子 **20**（另 10 个在 D 里）。没有自检钩子不等于无法试玩，需替代验证。
- 封面文件 375 个，合计 48.2 MiB，平均 132 KB；另有 100 个只有远程 URL（`https://r.open-design.ai/files/...`）。
- 入口用 ES module 的 **445** 个（96%）→ 单文件"可玩"导出会被按名拒绝，只能出 ZIP 运行包。这是现有契约，不是缺陷。
- 自带 `logic.js` 的只有 **10** 个（2%）→ 规则模拟对绝大多数模板不可用。
- 体积：p50 196 KB，p90 856 KB，最大 986 KB（`harbor-skirmish`）；70 个带 three.js，共 59.2 MiB，其中 `three.module.min.js` 每个约 691 KB 重复存放。
- 许可：`provenance.json` 覆盖 435 个模板 / 4021 条文件记录，**全部 MIT**；其中有 141 条标 `open-source-licensed`（three.js 等）。仓库根 `LICENSE` 是 Apache-2.0。来源合规，但逐模板许可不同，`NOTICE.txt` 需要逐条写。

## 四、四条硬约束

1. **资源包预算**：`performance.test.mjs` 要求包 < 8 MiB、文件 < 200。当前包 48 文件 / 1.03 MiB。按 p50 195 KB、每模板约 15 个文件（含封面）估：**文件数先撞墙，约 13 个模板封顶**；体积封顶约 40 个。全量差两个数量级。
2. **封面打包方式**：`jugglegameCover.ts` 用 `import.meta.glob(..., { eager: true })` 把封面内联进渲染进程包。375 张 / 48 MiB 全部进包不可接受，必须改成清单驱动 + 懒加载（或只给随包子集配封面）。
3. **单文件可玩导出**：445 个模板是 ES 模块树，`GAME_PLAYABLE_UNINLINEABLE` 会拒绝。可出单文件的只有极少数单文档模板（实测 `harbor-skirmish`）。
4. **清单与身份**：`templateLibrary.mjs` 要求 id 匹配 `^[a-z0-9][a-z0-9-]{0,40}$`。1 个 42 字符 id 不合规（`ws-e4eb4c78-...-sv`），42 个 `-sv` 自动 id 合规但需要别名/重映射。`game.json` 也没有 `kind` 字段，全部按"模板"处理（`arcade-2d` 骨架仍是我们自己的）。

## 五、迁移时必须做的事（与档位无关）

- **清单生成器**：目前 `templates/manifest.json` 是手抄的 4 条。扩到任何批量都必须有脚本：读 `game.json` + `provenance.json`，固定 `upstreamRevision`，逐文件 sha256，产出 `schemaVersion: 1` 的清单。
- **封面管线**：100 个远程封面要在构建期下载并落地（或者降级成程序化封面），否则卡片是空白图。
- **许可管线**：`NOTICE.txt` 现在按模板逐条写；475 条要生成，且要区分 MIT / Apache-2.0 / 第三方文件。
- **i18n 映射**：上游 `game.json.i18n` 有 `zh-CN/ja/ko/de/fr/ru/es/pt-br/it/tr`；本应用 10 个 locale 里有 6 个能对上（zh/es/fr/ja/pt-BR/ru），`ca/th/vi` 只能回落英文，`ko/de/it/tr` 目前没有落点。
- **D 档 13 个**必须排除或走下载，不能只拷贝目录——否则用户拿到的项目必然校验失败（`GAME_ENTRY_MISSING`）。
- **自检豁免**：30 个模板要在卡片上体现"无可自检"，试玩走 `selfTests: false` 路径，而不是报错。

## 六、三条落地路径

| 路径 | 覆盖 | 一次性成本 | 长期成本 | 关键风险 |
| --- | --- | --- | --- | --- |
| ① 随包子集 | 12–16 个（约 3%） | 低：清单生成器 + 封面管线 + NOTICE 生成 + 预算调整一次 | 几乎为零 | 用户会觉得"模板太少" |
| ② 按需下载模板库 | 462（97%） | 高：目录服务、下载缓存、离线策略、签名/哈希校验、许可随包、模板更新 | 持续：带宽与托管 | 本应用目前只有本地沙箱，没有"从网络取游戏内容"的既有契约，属于新能力 |
| ③ 用户自带模板导入 | 不受限（自己提供） | 中：导入校验（清单 + 哈希 + 入口 + 无符号链接）、来源提示 | 低 | 不做产品化托管，模板质量不可控 |

②不是"顺手加个下载"：本应用的预览 CSP 是 `connect-src 'none'`，网络只存在于主进程；下载缓存、断网、版本回滚、SHA 校验失败的用户可见状态都要设计。上游自己也是分两步走的——475 个进仓库，13 个走 `game-downloads.json` 的 sha256 + CDN。

## 七、推荐实施方案：固定内置集 + 云端目录 + 单模板按需下载

**目标是全量纳入迁移清单，逐个验证后发布；只有能试玩、能复制成可编辑工作区的条目才对用户可见。** 不再扩大内置集。后续新增模板只更新目录，不发新版客户端。第一版不做在线运行服务、不引入第二个游戏引擎、不把整个上游仓库复制进桌面源码。

### 7.1 数量、来源与迁移边界

本次按 Git HEAD 直接核对 `templates/games/*/`：475 份 `game.json`、462 份 `index.html`、435 份 `provenance.json`。`templates/game-edits` 是覆盖文件，不能额外计数；`templates/game-downloads.json` 是资源补全来源，不是新增模板数。上游 `game-projects.ts` 还支持可变模板目录、托管索引和 Prism 环境。界面 500+ 的来源尚未确认，不能把差额当成仓内已有源码。

构建时从指定 Git 版本及获授权的目录快照分别收集条目，按上游命名空间、稳定 ID 和内容摘要对账。对 13 个缺入口项依照上游索引获取并核对大小、哈希；没有可用下载地址或只有演示页面的项保持待补。将另行提供的线上目录按同一流程增量导入。与内置同源的模板只展示一张卡，保留本机版本用于离线兜底。输出逐项报告：来源、版本、规范 ID、重复关系、资源完整性、许可、自检、试玩、创建、失败原因和下一步。全量覆盖率按去重后的来源总数计算，不把缺失项从分母剔除。

### 7.2 组件与职责

```text
OpenGame 固定提交 / 获授权的托管快照
    ↓ 独立发布任务：补资源 → 归一化 → 验证 → 签名
对象存储 / CDN：缩略图、不可变单模板 ZIP、版本清单
    ↑ 发布完成后切换目录版本
jugglework-server（Go）：目录、兼容性、发布/撤回、下载授权
    ↓ 按需获取元数据和短期下载地址
Desktop 主进程：校验、下载、缓存、选择指定版本
    ├─ 试玩：现有隔离查看器，只读加载，不建项目
    └─ 创作：复制可编辑副本 → 独立游戏工作区 → 新建会话
```

| 位置 | 变更范围 |
|---|---|
| 独立发布任务 | 不进入桌面构建链。读取 `game.json`、许可、素材和本地化，映射类型，生成稳定兼容 ID，保存上游原 ID。生成 WebP 缩略图、源码包、文件清单及 NOTICE。相同摘要不重复上传。 |
| `jugglework-server` | 复用 `services/platform_storage.go`、`file_upload_put.go` 的存储配置（OSS、AWS、MinIO）；另增目录查询、发布和读取授权能力。元数据进数据库，二进制进对象存储。业务服务不代跑游戏，也不逐字节转发大包。 |
| Desktop `apps/desktop/electron` | 新增统一模板解析器，内置清单、已验证缓存、远程内容按指定版本解析。`juggleGameRuntime.mjs` 的试玩与 `gameWorkspaceRouter.mjs` 的创作使用同一份解析结果。 |
| Desktop `modules/juggleGame` | `templateLibrary.mjs`、`projectStore.mjs` 与 `service.mjs` 支持读取主进程批准的版本快照，不再限定为安装目录。沿用项目校验、元数据初始化和复制逻辑。 |
| Desktop `apps/app` | `jugglegameCatalog.ts` 改用目录中的类型标签，`juggleGamePage.tsx` 合并内置和远程来源，不能再用本地 `templates` 响应覆盖远程列表。`jugglegameCover.ts` 的 glob 只覆盖内置项。 |
| Desktop `apps/server` | 仍只负责本地工作区和会话。云端模板服务不保存用户项目目录、会话或二次开发成果。 |

### 7.3 分发契约（拟议，不是现有接口）

- `GET /game-templates/catalog`：返回带版本的轻量索引，支持 ETag/304 和压缩。首期 500 级规模整份索引本地搜索、排序、分类计数，视口附近才加载缩略图。仅在压缩索引超过建议阈值 1 MiB 时引入分页和服务端计数。
- `GET /game-templates/{id}/versions/{version}`：返回签名清单、授权下载地址和有效期。签名覆盖 ID、版本、入口、ZIP 大小、解压上限、包摘要、逐文件摘要、最低运行时、许可摘要；短期 URL 独立刷新，不影响缓存键。目录带撤回版本列表与新鲜度，客户端校验签名和版本兼容性。
- 索引记录包含 `id`、`upstreamId`、`version`、`title`、`description`、`i18n`、`genres`、`orientation`、`cover`、`bytes`、`sha256`、`minRuntime`、`capabilities`。玩法标签优先采用上游分类映射，缺失时人工补录；不再靠 4 个固定 ID 判断。展示、试玩、创建锁定同一版本，不静默换包。
- 仅发布任务可以写入；先上传并验证对象，再原子切换目录。撤回或回滚不删除用户副本。客户端只读，下载来源限定可信域名；不向 CDN 发送工作区凭证。第一期不依赖管理控制台。

### 7.4 用户路径与失败处理

1. **打开模板库**：立即显示内置和上次可信目录，后台条件更新；封面失败显示占位，不下载游戏本体。没有网络且首次打开时至少保留内置四项。未缓存项明确标注需联网。
2. **点击试玩**：右侧沿用现有查看器，显示下载进度、取消和重试。命中缓存直接读取；冷启动只取选中版本。主进程将校验后的可玩文件交给现有 `WebContentsView`，沿用独立源、禁止外联和 Node 访问等限制。关闭或切换取消过期请求，不让慢响应覆盖当前画面。试玩不创建工作区或会话。
3. **点击开始创作**：先选目录，取消即退出；校验目录、空间和模板后再注册工作区。若来自试玩，复用完全相同的模板快照。项目服务从临时目录写入独立可编辑副本，检查入口后原子落盘，生成新项目 ID，记录来源、版本、摘要并保留许可；禁止用指向缓存的软链接或硬链接。沿用文件夹命名、游戏工作区隔离、自动建会话、绑定和右上角游戏预览。只对新建内容做失败清理；会话失败保留已建项目并提供重试，不能重复建项目。
4. **再次打开**：预览和二次开发始终读取工作区副本。模板升级、缓存清理、服务器离线均不得覆盖项目。新版只影响后续新建，旧版工作区无需重新下载模板。下载中不阻塞已打开的项目。

### 7.5 体积、缓存和执行边界

- 安装包沿用内置 4 项与现有资源预算，不将远程清单、封面或 ZIP 加入 Vite 或 Electron 静态资源。CI 对空目录、500、1000 条远程目录构建比较资源文件数与体积，要求模板资源增量为零。代码本身的固定增加单独记录。
- 建议缓存上限 512 MiB（含缩略图、下载包、解压产物），按内容哈希去重；同一版本并发只下载一次。按最近使用时间淘汰，保留当前使用项；空间不足先清缓存，再明确提示。用户项目不计入、不清理。首期不拆分公共 JS 依赖；根据流量再决定是否对重复库做分块复用。
- 只用主进程解析受信清单，渲染层仅传 ID/版本，不能指定任意 URL 或本地源目录。临时下载完成后检查签名、包及文件摘要，限制文件数量、压缩比、展开总量，拒绝越界路径、链接、大小写冲突和未登记文件；通过后原子入缓存。继续遵守试玩 32 MiB 资源上限，超限模板单独优化，不全局放宽。
- 发布前审查源码、图片、字体、音乐及第三方依赖的再分发与修改许可。435 份来源文件不等于全部授权；无明确依据的项待审。清除非游戏配置、工作区脚本和外部依赖，不能让项目初始化自动执行模板自带命令。缺 Worker、网络等能力的先适配，不放宽全局沙箱。普通下架停止新分发；安全撤回阻止已知问题版本继续试玩或建新项目。

### 7.6 里程碑与验收

| 阶段 | 交付与放行条件 |
|---|---|
| P0 对账 | 475 项均有状态；将线上清单差异单列，确认可获取源码和授权。测算实际压缩字节及封面流量。 |
| P1 纵向试点 | 选 12 个非内置模板覆盖 2D、3D、横竖屏、多资源、无自检和托管来源；验证真实服务端目录、CDN、安装版桌面端冷/热试玩、创建、发消息修改、预览与重开。 |
| P2 分批放量 | 先发布 50 个，再按类型扩展到全部通过项。每项要经过真实 Electron 入口加载、无缺失资源、交互或自检、复制为工作区、编辑重开验证。无自检的用脚本或人工交互验证，不能只测页面标题。 |
| P3 持续发布 | 固定上游版本增量同步、失败清单、回滚演练。记录目录加载耗时、首帧、缓存命中、下载字节、创建成功率与错误码，不采集项目路径或对话内容。 |

必测故障：断网、过期下载链接、下载中断、重复点击、切换模板、磁盘不足、包校验失败、工作区切换、目录取消、会话绑定失败、离线重开和撤回。验收硬条件：上线条目均可试玩且能创建项目；未经验证不计入已上架；不因目录增长扩大安装资源包；不影响本地工作区和已有游戏。

待核实：上游 500+ 界面对应的目录快照及授权范围；生产对象存储与 CDN 的读取策略。前者影响最终可迁移数量，后者影响下载地址生成方式，不阻塞仓内对账和试点设计。

## 八、首轮实施记录（2026-12-13）

- 从桌面仓库运行 `node scripts/game-templates/inventory.mjs D:/workspace/github/opengame 020b931b7f74a6dec20cd546a1f70a322748a5ca ../reports/opengame-inventory.json`。475 项中 462 有入口；450 项含 LFS 指针，`git lfs ls-files` 在 games 下计 924 条未展开文件，不能用指针文件长度估算生产带宽。16 项来源记录含无法解释的摘要差异。盘点通过不等于允许分发。
- 发布工具 `scripts/game-templates/publish.mjs` 读取审核白名单、固定提交及外部签名密钥，输出 `catalog.json`、`packs/`、`covers/`。目前只接受满足严格条件的经审核 MIT 原创内容。生产前需补全 LFS 实体读取及校验、外部下载项、来源授权和真实样本测试。不得将密钥或模板发布目录放进安装资源。
- MVP 使用静态签名目录和内容寻址包，未启用数据库、对象存储直传或短期授权 URL。Go 配置 `gameTemplates.enabled` 默认关闭，`gameTemplates.directory` 指向发布目录，`gameTemplates.publicKey` 为 Ed25519 原始 32 字节公钥的 Base64。桌面启动时配置 `JUGGLEWORK_GAME_TEMPLATE_URL` 为 HTTPS 服务地址加 `/jwork/api/v1/game-templates`，`JUGGLEWORK_GAME_TEMPLATE_PUBLIC_KEY` 同上。开发时可用 HTTP 回环地址。缺配置时只显示内置库。
- 仅目录及封面按需请求，试玩和创建使用同一版本快照。签名目录绑定整个 ZIP 的 SHA-256；包内校验 ZIP 结构、路径和 CRC。主进程拒绝渲染层直接提供快照。默认缓存 512 MiB，离线只能识别已知撤回。当前内置包仍为 48 文件。
- 验证：`node --test scripts/game-templates/publish.test.mjs apps/desktop/electron/gameTemplateCache.test.mjs modules/juggleGame/verifiedTemplate.test.mjs modules/juggleGame/performance.test.mjs`；在 Go 仓库执行 `go test ./routers/game_templates.go ./routers/game_templates_test.go`。桌面 `apps/desktop/scripts/juggleGameSmoke.mjs` 使用回环测试服务，覆盖签名目录、按需获取、交互、断网创建、清除缓存后重开。非生产联调，尚未完成 12 个真实模板和安装版验收。

## 九、LFS 补全和首批本地试点

- 仅获取 `templates/games/**` 的 Git LFS 对象；`snapshot()` 直接解析固定提交指针，逐个验证本地对象类型、大小和 SHA-256，不依赖工作树签出。924 条引用、524 个不同对象、按引用计 68,046,298 字节，未解析 0。`reports/opengame-inventory.json` 更新后 462 项具备静态入口及资源条件，13 项仍缺入口。原始数据约 190.6 MiB，不计入安装包。
- 在 `apps/desktop` 下用 Electron 运行 `scripts/gameTemplatePilot.mjs <上游仓库目录> <报告路径>`。结果见 `reports/opengame-pilot.json`。12/12 通过沙箱加载、画布和状态检查、模板自检、临时工程复制、重开及再次自检。测试直接使用本地已核验快照，不走生产签名或云分发，不代表已完成手动试玩、创作会话或授权审批。
- 尚待处理：462 项 SDK 文件授权与来源；429 项 SDK 注入前摘要匹配；16 项仍有其他摘要差异。保留生产发布门槛。未向云端上传任何文件。
- 七牛建议对象键：`jugglework` 桶内 `game-templates/v1/packs/<sha256>.zip`、`game-templates/v1/covers/<sha256>.webp`、`game-templates/v1/catalog`（最后发布签名目录，内容来自 catalog.json）。使用独立 HTTPS 分发域名或同路径代理，客户端不持有上传凭据。先验证包与封面再切换目录。尚未配置桶连接或发布域名。

## 十、七牛首批公开资源

首批 12 项去除渠道 SDK 后按 provenance 核对原始 MIT 文件摘要，重跑本地 Electron 试点。报告 `reports/opengame-pilot-clean.json`。使用 `scripts/game-templates/pilot-upload.mjs` 和本机 qshell 将 12 个 ZIP、12 张 WebP、1 份签名目录上传至 `jugglework` 桶的 `game-templates/v1/`。25 个对象逐一匿名 HTTPS 下载比对 SHA-256 成功。未改桶权限。目录地址 `https://downloads.jugglework.cn/game-templates/v1/catalog`，本地副本 `reports/game-templates-v1/catalog.json`，试点公钥 `reports/game-templates-v1/pilot-public.pem`。试点私钥仅在内存生成，未保留。正式滚动发布应另配持久化签名密钥、独立前缀及对应客户端信任配置，不要直接覆盖本批目录。

## 十一、默认接入与第二批

`gameTemplateDefaults.mjs` 默认使用七牛 `game-templates/v1/catalog` 和 `game-templates/v1/batch2/catalog` 两份独立签名目录；两者合计缓存预算 512 MiB。自定义地址和公钥配对时替代默认源，显式设空可关闭。单源失败仍可展示其他来源。第二批 50 项经剥离渠道 SDK、MIT 原始摘要匹配、Electron 自检与复制重开测试，见 `reports/opengame-batch2.json`。公开上传 50 个 ZIP、49 张封面及签名目录，`pinball-rush` 缺可核验的本地封面，使用占位。实测默认解析器从七牛下载并核验全部 62 个包和 61 张封面，合并内置后 66 个不同 ID。未在安装版 UI 逐项验收。后续批次需使用受管持久签名及稳定目录，以免每批都要升级客户端。其余候选未全部完成来源和运行验证。

## 十二、第三批与离线验证

`--batch3` 对应 `scripts/game-templates/batches.mjs` 中的 49 项。Electron 试玩、创建和重开结果见 `reports/opengame-batch3.json`。`game-templates/v1/batch3/` 下 49 个包、43 张封面和签名目录均通过匿名下载摘要校验。默认配置合计 111 个远程模板、104 张封面，含内置共 115 个独立 ID。

桌面仓库执行 `node scripts/game-templates/check-defaults.mjs 111`：空缓存联网校验，随后模拟 Fetch 网络故障，用同一缓存重新创建解析器，核对目录一致性、所有源码包和已登记封面。两阶段均通过；这不是安装版 UI 验收，也不表示从未下载过的模板可离线使用。

## 十三、剩余候选全量筛查

`--batch4` 扫描固定版本，排除此前三批及内置项。223 个模板通过 Electron 试玩、创建及重开。`game-templates/v1/batch4/` 下 223 个包、154 张封面和签名目录均已公开下载验哈希。测试快照 `reports/opengame-batch4.json` 中的 `published:false` 是上传前状态，`skipped` 列出 138 个未发布项（按主因：13 缺入口、19 权利复核、105 来源或文件核验等、1 单独需沙箱复核）。发布目录见 `reports/game-templates-batch4/catalog.json`。

`node scripts/game-templates/check-defaults.mjs 334` 在线及模拟离线均通过：334 个包、258 张封面，加 4 个内置共 338 个不同 ID。475 个上游条目中有 3 个内置项，不能把全部 4 个本地内置项算入上游。

## 十四、第五批正式发布

`reports/opengame-review105.json` 的 79 个通过项经 `scripts/game-templates/batch5.mjs` 重新核对来源并打包。70 个 Three.js 模板将完整许可原文合入受保护的 `NOTICE.txt`，逐包复查许可证与库文件摘要。71 张原封面及 8 张 Electron 截图均由签名目录绑定。正式产物 `reports/game-templates-batch5-release/catalog.json`，截图索引 `reports/batch5-shots/shots.json`。七牛 `game-templates/v1/batch5/` 的 159 个对象均已匿名下载验哈希。签名私钥仅在构建进程内存在，本批不可原地续签。

`node scripts/game-templates/check-defaults.mjs 413` 实测在线与模拟离线均为 413 个包、413 张封面，含内置共 417 个 ID。桌面默认源已更新，旧安装版不会自动获得新增信任配置。

## 十五、25 个旧模板的来源复核（未发布）

`scripts/game-templates/review25.mjs` 对照 SDK 接入前 `4a5b8ff98356923aa3fc1a6b4cfa9856448b014a` 与固定基线，记录 615 条路径、两版文件摘要、仓库 Apache-2.0 许可摘要及各模板 Git 历史。`reports/opengame-review25.json` 为本地核查证据，不是上游逐文件授权声明。

- `castle-crush`、`drift-dash`、`merge-bakery`、`sort-stack` 排除 SDK 和封面后仅保留入口、逻辑和元数据，Electron 试玩、自检、创建、重开均通过。若发布，需要独立的 Apache-2.0 打包策略、原许可与变更说明、实机截图，不得复用 MIT 声明。
- 17 项含图片或 SVG，仍需素材授权依据；其中 `sky-runner` 读取本地 `tuning.json`。另 3 项 `jingyang-ridge`、`periscope-depth`、`rooftop-roast` 需适配旧接口和自检；`harbor-skirmish` 另含内嵌 Three.js，需检查依赖许可及沙箱行为。

## 十六、第六批发布

第十五节的 4 个纯代码候选已发布。`scripts/game-templates/apache6.mjs` 保留 SDK 接入前的入口与逻辑，附完整 Apache-2.0 LICENSE 和 NOTICE.txt；封面来自本批 Electron 试玩截图。`reports/game-templates-batch6-release/catalog.json` 和 `reports/batch6-shots/shots.json` 记录目录及截图。七牛 `game-templates/v1/batch6/` 的 9 个对象均已匿名下载验哈希。`node scripts/game-templates/check-defaults.mjs 417` 在线与模拟离线均通过，含内置共 421 个 ID。旧安装版需要更新默认信任配置。

## 十七、统一模板目录

桌面默认通过 `https://work.jugglework.cn/jwork/api/v1/game-templates/library` 一次请求六批签名目录，完整验证后更新列表。目录由 `jugglework-server` 的 `routers/game_templates_library.json` 维护，服务端运行时不读取七牛目录。七牛仍提供包和封面；旧 CDN 目录文件保留供旧客户端兼容。已验证缓存的路径不变。发布顺序为先部署服务端、确认新接口，再发布桌面端。联调可用 `JUGGLEWORK_GAME_TEMPLATE_LIBRARY_URL` 指向测试接口。

## 十八、第七批（batch8，21 项）

七牛 `game-templates/v1/batch8/` 已有 21 个包（前后两次各 10、11 个）与 11 张原封面。`scripts/game-templates/batch8.mjs <packsDir> <coversDir> <outDir> build|verify|upload` 沿用上传的 ZIP 原文，生成一把新的 Ed25519 密钥签名 `catalog.json`；带 `cover.webp` 的 11 项沿用原封面，其余 10 项（glyph-garden、slime-swell、lane-turret、skyline-courier、pin-rescue、rooftop-roast、jingyang-ridge、sky-runner、gate-legion、periscope-depth）用 Electron 试玩首帧截图，规格 800×450 / 450×800。21 项均为 Apache-2.0，包内带 LICENSE 与 NOTICE.txt。`catalog` 与 10 张截图封面已上传并匿名验哈希；目录公钥写入桌面默认源、服务端测试与本机 `reports/game-templates-batch8-release/`。`node scripts/game-templates/check-defaults.mjs 441` 在线与模拟离线通过：441 个远程条目、442 个唯一 ID（含 4 个内置）。

- 缓存预算从“按来源均分 512 MiB”改为按各批目录字节数比例分配，否则 batch4（69.2 MiB）和 batch5（69.3 MiB）在 8 等分（每源 64 MiB）下会互相挤出。服务端未部署时最后一批回退 CDN 目录，该批在拿到目录前保留均分额度。

## 附：本次分析用到的临时探针

- 全量统计与分档：遍历 `game.json`、文件清单、`provenance.json`，统计入口/钩子/封面/ESM/Worker/fetch/体积分位。
- 运行时实证：`electron` 下用真实 `createJuggleGameRuntime` 走 open → validate → playtest → cover → export（zip / playable）。
- 探针脚本未入库，结论数字均为实测。
