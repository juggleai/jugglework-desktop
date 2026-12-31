# OpenCode v2.5.0 升级评估

评估日期：2026-12-09。JuggleWork Desktop `dev` 基线：`254e13a09`，引擎 `v1.19.6`。候选：[OpenCode v2.5.0 正式版](https://github.com/anomalyco/opencode/releases/tag/v2.5.0)，源码 `e6b216fd824d02493c7696e0dd012ddead3e6135`。上半部分是源码、包元数据和发布清单评估；已验证的候选行为见文末实施进度。

## 建议

**保留 v1.19.6 为默认；用独立数据目录验证 v2.5.0，在 JuggleWork 的引擎边界做版本化适配，再决定是否灰度。** 这不是只改 `constants.json` 的升级：托管启动、会话/SSE、插件和历史数据都存在已确认的契约变化。`@opencode-ai/sdk/v2/client` 只是当前 `@opencode-ai/sdk@1.19.6` 的导出路径，不等于运行 OpenCode 2.x。新包是 [`@opencode/sdk@2.5.0`](https://registry.npmjs.org/@opencode%2fsdk/2.5.0) 和 [`@opencode/plugin@2.5.0`](https://registry.npmjs.org/@opencode%2fplugin/2.5.0)；新 SDK 不导出旧的 `/v2/client`，不能直接换依赖名或版本号。这里的候选是正式 sidecar，不是 `cli-rs` 预览，也不替换 JuggleWork Desktop 界面。

## 升级必要性：v2 比当前 v1 多带来什么

**短期不必正式升级；中期值得验证。** 目前最有价值的不是界面玩法，而是长任务被引擎重启打断后的恢复、长会话的压缩等待，以及上游后续维护。现有生产 413 不构成升级理由；没有实测证据表明切换会普遍提速、降低成本、解决双窗口重复或改善模型回答质量。

| 增量 | v1.19.6 → v2.5.0 | 对 JuggleWork 的价值 |
| --- | --- | --- |
| 长任务跨重启恢复 | v1 已持久化历史、工具记录，也已有 `queue/steer`。v2 增强了[服务重启后唤醒已标记的会话和队列](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/session/execution/restart.ts#L1099-L1120)，部分后台任务可接管；[inbox](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/session.ts#L664-L704)可查询、取消和调整投递模式。 | **高潜力，尤其是无人值守 worker。** 不等于机器重启后所有工具都能续跑，也不保证外部操作恰好一次。JuggleWork 本地 Goal 当前的产品语义是遇到重启中断暂停、由用户继续，而不是重放。是否开放自动续跑是产品和权限决策。 |
| 长上下文与诊断 | v1 已有自动/手动压缩和超限恢复。v2 引入[滚动检查点和后台预摘要](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/session/compaction.ts#L275-L440)，可减少等待、尽量复用缓存前缀；没用到的预摘要也会耗 token。[消息可记录](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/schema/src/session-message.ts#L244-L252) `firstToken` 和 `streamed`，有助于区分模型延迟和工具收尾。 | **中高，取决于长会话占比。** 同模型、同线路比较 P95 压缩等待、恢复率、缓存命中、总 token 和费用；不可从源码推算普遍提速或节省比例，也不能以此替代网关字节预检。 |
| MCP 和 Provider | [v2.4.5](https://github.com/anomalyco/opencode/releases/tag/v2.4.5) 增加 MCP 工具目录缓存、调用时重连；[v2.5.0](https://github.com/anomalyco/opencode/releases/tag/v2.5.0) 对协商新协议、配置与认证匹配的远端 MCP 连接跨目录复用。另有 Copilot、Bedrock、Workers AI 和 [Gemini 原生音视频读取](https://github.com/anomalyco/opencode/releases/tag/v2.4.6)等具体改进。 | **按需求。** 如果高并发多目录的 MCP 连接数是瓶颈，或必用模型/认证在 v1 卡住，收益明确；尚未证实 JuggleWork Connect 能命中池化条件。先测连接数、目录加载耗时及跨工作区/组织隔离，不把上游个别 provider 修复等同于国内网关改善。 |
| 目标、自动化和界面 | v2 提供[`/goal`](https://github.com/anomalyco/opencode/releases/tag/v2.2.1)、[定时和事件自动化](https://github.com/anomalyco/opencode/releases/tag/v2.4.0)，上游 Desktop/TUI 还有全局会话搜索和媒体界面。 | **不是换引擎的直接收益。** JuggleWork 已有自己的 Goal、自动化和会话界面。上游功能需另行接入并保留本产品的权限、停止与审计语义；不建议同时接入两套调度器。 |

**维护方向。** [上游 issue 的机器人回复](https://github.com/anomalyco/opencode/issues/66321#issuecomment-7157449035)称 1.x 处于仅接收关键修复的维护阶段，不计划回移普通功能；未查到正式 EOL 日期或安全修复服务承诺。参考[官方 v1 → v2 迁移指南](https://opencode.ai/docs/migrate-v1/)，不把维护模式误读为已经停止支持。

**何时值得启动正式迁移：**① 原本就有跨重启续跑的明确需求，且同一批样例证明 v2 恢复得更好、不重复外部写入、不绕过人工确认；② 长会话或多目录 MCP 的问题有可测量的改善，且没有不可接受的成本或隔离回退；③ 必用模型/认证或关键安全修复只在 v2 可用，v1 无可接受的替代方案。任一成立再排正式迁移；如果做隔离验证，优先对比「重启时正在运行且后面还排了一条消息」和「长会话压缩后继续」。不要先迁用户库或对接生产。

## 必须适配的范围

| 优先级 | 项目 | 已确认的差异和建议处理方式 |
| --- | --- | --- |
| P0 | 托管启动、认证与工作区路由 | `apps/server/src/managed-opencode.ts` 只认 `opencode server listening …`，v2.5.0 前台输出 `server listening on …`；Desktop 直连分支也生成随机 Basic 用户名，v2 固定为 `opencode`。旧密码环境变量仍兼容，但应显式设置随机密码、不接收未认证监听，并用经过认证的 `/api/info` 做候选就绪检查，不把 stdout 或端口通当成健康。验证重启、清理、代理前缀、CORS、目录映射与工作区隔离。涉及 `apps/desktop/electron/runtime.mjs`、`apps/server/src/server.ts`。上游：[启动](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/cli/src/server-process.ts#L226-L231)、[认证](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/server/src/auth.ts#L20-L48)、[服务信息](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/server.ts)。 |
| P0 | 会话命令与交互 | 现有常规链路依赖 `/session/*` 的 `prompt_async`、消息读取、状态和中止；queue/steer 另走旧 SDK 的 `client.v2.session.prompt`。v2.5.0 的 [`/api/session/*`](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/session.ts) 即使路径相同也不能照搬请求：prompt 现在用 `text` 加 `files/agents/skills`，返回 inbox 项，不等于消息已经写入 transcript 或运行已结束。适配创建/继续、普通发送、不中断排队与插话、稳定消息 ID 和断线重试、中止、手动 `/compact`、模型切换、命令、父子会话权限及问答（会话 `form`）；单独验证 `noReply`，不能假定 `resume: false` 等价，因为后者只入队。还要覆盖 JuggleWork 自动化的直接 SDK 调用。入口：`apps/server/src/opencode-admission.ts`、`apps/server/src/routes/{sessions,interactions}.ts`、`apps/app/src/app/lib/opencode.ts`。 |
| P0 | 消息、分页与实时同步 | 现有历史是旧 `/session/:id/message` 裸 `[{info, parts}]`，`before` + `X-Next-Cursor`；[新分页](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/message.ts#L101-L116) 是结构化 `data/cursor`，按 `order/cursor` 取消息，inbox 不在历史中。用转换层保持上层消息、工具/子代理、附件、费用、压缩和任务进度语义。旧 `/event` 的 `message.*`、`session.status/idle`、`todo.updated` 不能仅靠换地址继续消费；[v2 `/api/event`](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/event.ts#L67-L80) 是易失流，断线时事件会丢，必须按快照恢复，不能把现有 `Last-Event-ID` 当成可靠回放。主窗口、文件窗口、Electron 远控各有消费者；CLI 轮询 JuggleWork 快照，也依赖同一读模型。入口：`apps/server/src/session-read-model.ts`、`apps/app/src/react-app/domains/session/sync/session-sync.ts`、`apps/desktop/electron/{file-window-conversation,managed-runtime-sse-client,remote-session-projector}.mjs`。 |
| P0 | 插件与安全行为 | `apps/server/src/jugglework-runtime-config.ts` 注入 11 个内置插件条目，`jugglework-extensions-plugin-path.ts` 指向单个 `.ts/.js`。上游仍识别旧 `plugin` 键，但[跳过配置中的本地文件路径](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/config/plugin/source.ts#L138-L161)，且[加载器要求默认导出的 `id` + `setup`/`effect`](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/plugin/module.ts#L185-L201)。要调整插件包入口和打包，并移植 hook 参数、完成事件与拒绝语义。确认门控、原生写入确认、MCP/工具工作区隔离必须先验收；**确认前不执行、插件未加载或策略判定失败时不能静默放行**。再测 Office 附件、截图历史、provider 请求转换、自定义工具、浏览器及第三方插件。文件存在、工具注册或旧单测通过均不能代替真实行为验证。 |
| P0 | 旧会话迁移、蓝图和回滚 | 上游提供 [v1 历史迁移实现](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/database/v1-migration.bun.ts) 和[迁移状态 API](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/migration.ts)，但不保证 JuggleWork 的附件、工具状态、权限、账号、本地引用及历史操作完全保真。迁移已有工具名映射（如 `bash`→`shell`、`task`→`subagent`），也存在旧附件不可用的标记；不能用记录数相同判断成功，也不能把旧 `todowrite` 投影直接当作 v2 的任务进度。`apps/server/src/opencode-db.ts` 的蓝图功能在创建会话后**直写**旧 `session/message/part` 表，新结构不同；用公开契约重做导入，或在 v2 灰度明确关闭物化。可评估[实验导入 API](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/protocol/src/groups/session.ts#L230-L246)，不能假设已经满足蓝图等价性。禁止 v1/v2 共用写库。回滚需恢复升级前引擎、插件及一致性备份；灰度期间新增的 v2 数据应保留供恢复或导出，不承诺自动降回 v1。 |
| P0 核心 / P1 长尾 | Provider、MCP、配置和 OAuth | v2 [配置转换器](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/config/normalize.ts) 仍接受部分旧键，且[旧 Provider 映射](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/v1/config/migrate.ts) 会转换 `npm`、`baseURL` 和 `limit.context/input/output`；实际有效值、凭据注入、路由、保险开关仍需验证。`compaction.auto` 被识别，`reserved` 映射成 `buffer`；`prune/tail_turns` 和仅有 `enabled` 的旧 MCP 条目会被忽略，不可依赖它们维持原行为。优先验收国内 Cloud provider、BYOK、工具调用、MCP 列表/启停、OAuth 登录/刷新/注销、同一 MCP 在不同工作区和组织的隔离；v2.5.0 对使用新协议的远端 MCP 连接默认跨目录复用，必要时先设 `pool: false`，仍要验证隔离。随后再验证长尾 provider、媒体/附件、桌面策略和用户插件。不要为引擎换代先改 Cloud 模型网关协议；先验证现有 OpenAI-compatible `/chat/completions` / Responses 请求是否仍符合契约。 |
| P0 发包 | 桌面、CLI、容器 | macOS/Linux/Windows 各有 x64、arm64 正式归档；Desktop 部分 x64 选择 `-baseline`，不能复用非 baseline SHA-256。统一 `constants.json`、SDK/lockfile、`apps/cli/distribution/`、`apps/desktop/scripts/prepare-sidecar.mjs`、`packaging/docker/Dockerfile` 的版本、归档和摘要，更新插件文件清单、许可证、测试夹具和版本探测。CLI 和 Desktop 应在解包前核验各自归档；用最终制品验证 `doctor`、启动和签名/公证，不能只验源码模式。连接已有 JuggleWork Server 的 CLI 不启动本机 sidecar，但仍需连通前后端兼容矩阵；裸 OpenCode 远程连接是一条独立兼容路径。 |

另需按调用清点文件/变更、终端 PTY、Git/worktree、自动化和插件管理 API。这些不必阻止隔离样机，但如果灰度用户依赖相应功能，必须先验证或明确关闭，不能用聊天通过替代。

## 推进与放行门槛

1. **隔离验证（预计 1–2 个工程日）。** 固定 tag、SHA 和单个平台（macOS arm64），用临时 `HOME`、XDG、配置、数据库、一次性工作区和模拟模型。记录认证 `/api/info`、会话提交/中止、历史分页、SSE、权限和插件注册的实际契约；至少跑一次真实 hook 拒绝测试，证明不是“加载了但没生效”。同时用合成 v1 库验证迁移状态及失败后的恢复。不要在真实工作区直接挂候选引擎。
2. **核心适配（隔离验证通过后，预计 5–10 个工程日）。** 在 JuggleWork Server 引擎访问层做 v1/v2 分支，上层先保留现有 JuggleWork 工作区 HTTP/会话读模型和事件契约；Desktop 直连、App SDK 直连和 Electron 远控等绕过 Server 的调用要单独纳入适配或明确限用。按引擎的实际能力选择适配器；写请求只走一条路径，不能因超时就改走另一版本重发。加入断网/重连、双窗口、历史分页交错、工具确认、子会话权限和跨工作区凭据夹具。
3. **灰度与完整发布（整体粗估 2–4 周，含上两阶段）。** 工程估算，不是排期承诺；主要变量是插件 hook 的行为等价性、旧历史/蓝图保真、第三方插件和平台矩阵。先内测自管桌面，再测 CLI/worker、远控与新旧 Server 混连；国内测试用代表性 gateway provider 做端到端回归。先新会话，验证迁移备份/恢复后再允许用户升级旧工作区。以无重复执行、无跨工作区访问、待确认可追踪、断线后快照能收敛、以及回滚演练通过为放行条件，不以会话能出字或 `/health` 成功代替。

## 与国内生产 413 的关系

v2 核心的[压缩实现](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/session/compaction.ts#L645-L725) 对已识别的 `payload-too-large` 会尝试去媒体并缩小摘要请求，但这不是发送前按 JuggleWork 网关上限对最终 HTTP 请求体做检查，也尚未用国内网关的 `413 request_too_large` 返回验证。**不把 v2 升级当作这次 413 的修复。** 网关字节预算、超限提示、压缩后重新测量和禁止原样重试应独立规划，不依赖引擎换代。

## 实施进度：隔离候选已验证，默认尚未切换

实施清单见 `openspec/changes/upgrade-opencode-v2/tasks.md`。官方 macOS arm64 归档通过 SHA-256 `992307bd3be830513e7b4825865e2b73b26f246231aec5fe13f21f09297744e8` 校验，二进制报告 `2.5.0`。受管候选仅监听 loopback，使用独立临时配置与数据库；要求匿名 `/api/info` 返回 `401`，认证后返回预期版本及子进程 PID。现有桌面、CLI 和容器默认值未切换。

从仓库根目录运行 `bun run apps/desktop/scripts/probe-opencode-v2.ts /absolute/path/to/opencode` 可复验。探针用本机模拟模型，验证创建、发送、历史和中止，并确认两种不兼容语义：同一 ID 改内容仍返回首次入队结果；取消项后用旧 ID 重试可以重新入队。产品会话必须持久记录请求指纹和取消意图后才可接入；仅靠上游成功回执不能保证不重放。探针不证明插件确认、生产 provider 或历史迁移已兼容。

验证结果：托管启动、候选会话传输和原有准入测试共 51 项通过；旧路径生命周期及会话读模型 32 项通过；会话写入 E2E 以充足时限重跑，111 项通过（约 58 秒）；Server 类型检查和 OpenSpec strict 校验通过。

后续已将持久化防重放日志接入隔离探针：提交前只记录请求指纹和状态，不存提示正文；已确认的相同请求返回本地回执，变更内容报冲突；未确认请求不自动重发，取消意图在发出 DELETE 前落盘。真实 v2.5.0 验证了 SQLite 关闭重开后旧请求仍不能重新入队；同批 54 项定向测试和 Server 类型检查通过。此保护尚未接到产品工作区路由；仍需接入版本选择和权限校验，并对未确认的请求做只读对账，不能把引擎的 DELETE 成功当作“消息未执行”。

本轮已加入 inbox/历史的只读对账、权限及表单传输、历史分页和投影，以及 CLI 六平台候选制品清单。54 项定向测试和 Server 类型检查通过。真实 macOS arm64 候选验证了丢回执后只读查回，以及无害工具被显式拒绝时执行 0 次、放行时执行 1 次。合成 v1 SQLite 副本迁移后可读，重启无重复，源库哈希不变；不代表真实历史和蓝图可以直接迁移。

**默认切换阻塞：** 上游 [OpenAI 流解析](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/ai/src/protocols/openai-chat.ts#L1268-L1307) 可先发工具调用，再发最终文本结束事件；[runner](https://github.com/anomalyco/opencode/blob/v2.5.0/packages/core/src/session/runner/step.ts#L147-L180) 会立即派发工具。旧插件依靠完成文本判断确认，不能用异步监听、查询历史或固定延时等价替换。可选方向：保留官方二进制、改用宿主强制的结构化动作审批；或保留旧口头确认行为、自维护引擎顺序补丁。两种方向都须验证同一响应里同时出现确认文字与工具调用时无提前副作用，且保护缺失时拒绝执行。现有默认不变，未完成的产品接入和打包任务保持开放。

**已选方案 1：官方引擎 + 宿主结构化审批。** 受管候选只接受模型/provider 配置，并注入 `tool.use` 拒绝策略；仅配置普通 `permission` 时，真实候选的 `shell` 查询曾返回 `allow`。修正后，真实引擎在没有审批插件、甚至会话自带通配 `allow` 时，对 shell、写入和无害测试工具的权限查询均返回 `deny`，普通会话探针通过。25 项启动和现有原生确认回归以及 Server 类型检查通过。此验证限于隔离配置和权限接口，不等于所有执行入口已封闭。下一步是将 v2 工具接入只准备、不执行的宿主提案流程，并实际验证“同一模型响应发出确认文本和调用时，用户点击前零副作用；点击后只执行被冻结的操作一次”。

补充：独立的真实插件探针已在同一模型响应中发出确认文字和无害工具调用。显式前置拒绝时执行 0 次，单独的放行对照执行 1 次；该对照没有经过产品审批卡，不计作产品链路通过。

本轮增加日历、会议和 IM 的 v2 宿主侧提案适配器：只调用现有准备服务，不返回冻结执行参数；同一调用不会重复准备，工作区或轮次归属不明时拒绝。提案领取、取消和完成只接受专用 `host-token`，不再接受通用 `owner` bearer。75 项 Server 定向测试、4 项 Electron 桥接测试、Server 类型检查及 OpenSpec strict 校验通过。适配器尚未注册到真实 v2 产品会话：工具上下文只有 assistant 消息 ID 和调用 ID，公开历史没有 v1 的 `parentID`，仍要建立可验证的用户轮次关联后再开放。默认引擎不变。

真实 `v2.5.0` 已通过**宿主独占、单次输入**的 IM 提案验证。新建会话只能由探针提交一次；宿主按精确 ID 核对已投递的用户消息及助手消息中的运行中工具、调用 ID 和参数。确认文字与 IM 工具调用来自同一模型响应：只生成 1 个待审批提案，模拟宿主领取前 0 次写入，领取后测试接收端记录 1 次，再次领取被拒绝。没有发送真实 IM。77 项 Server 定向测试和类型检查通过。复验入口：`apps/desktop/scripts/probe-opencode-v2-native-proposal.ts`，参数为官方 macOS arm64 候选二进制的绝对路径。共享会话可能在一步内消费多条输入，不能用这个方案猜归属；产品路由、真实 Electron 确认卡和缺插件的端到端拒绝仍待验收。
### 2.5d：产品路由到 Electron 确认卡（已通过）

在 macOS arm64 上，以官方 `v2.5.0` 二进制、临时工作区和本地模拟模型运行。宿主新建独占根会话，只提交一次输入。模型在同一响应中给出确认提示并调用 `jugglework_prepare_im`；工具通过产品 HTTP 路由准备提案，只拿到公开回执。随后关闭准备权限，Electron 44.0.0 的实际确认卡通过产品提案列表读取**同一 ID**，验收脚本不再创建提案或预先领取。

| 场景 | 观察到的结果 |
| --- | --- |
| 同一账号和组织，双击卡片的 `Send` | 点击前 0 次写入；点击后领取和完成各 1 次，内存接收端记录 1 次。目标、正文和 `tid` 与领取时的冻结载荷一致。后端为 `succeeded`，再次领取返回 `409 native_action_proposal_used`。 |
| 准备后切换组织，再点击 `Send` | 写入始终为 0。后端为 `failed`，卡片显示“账号或组织已切换”，再次领取返回 409。 |
| 未加载准备插件 | 引擎请求了模拟模型，但模型可用工具中没有 IM 准备工具；准备次数和提案数均为 0。此例不声称验证所有其他工具的拒绝策略。 |

**复跑**：在仓库根目录，将 `CANDIDATE` 设为已解包的官方 macOS arm64 `opencode` 绝对路径。脚本核对二进制 SHA-256，使用临时数据库和 Electron 配置，不接真实 IM。

```sh
for mode in confirm changed-organization missing-plugin; do
  bun run apps/desktop/scripts/accept-exclusive-v2-card.ts "$CANDIDATE" "$mode" || exit 1
done
```

日历、会议和 IM 均有产品 HTTP 路由测试，只有 IM 跑了真实引擎到 Electron 确认卡的整链。该结果不放行共享或多输入会话，也不是发布包验收。默认引擎仍为 `v1.19.6`。

### 2.2b、2.3：工作区消息、权限与表单

宿主可显式为一个已授权的本机工作区选择独立候选进程。客户端不能指定引擎地址、版本或目录，也不能通过工作区命令访问准备插件的专用会话。该绑定只认领本次创建的根会话，不在重启后自动认领旧会话。尚未映射的旧 `runs/start`、创建会话并同时提交首条输入等命令不会回退到 v1。

- **真实 macOS arm64 v2.5.0，产品 HTTP。** 引擎成功接收排队消息后，测试在宿主侧丢弃一次回执；同 ID 重试只读 inbox，整个场景只有一次上游 prompt POST。更改内容或投递模式不能复用 ID，取消后不能重新入队。受控上游另验证：inbox 找不到时按精确消息 ID 读历史；两处都无证据则返回 `outcome_unconfirmed`，不重发。取消成功只表示已请求移除待投递项，不证明消息从未执行。
- **权限与表单。** 真实引擎上验证了新建会话的空交互快照；有待处理请求的路径使用受控上游和实际产品 HTTP，覆盖子会话归属、远程根绑定、协作者权限、审批上限及本地与远程并发回复。只有上游返回 `204` 才报告已结算；回执不明时保留预约，不再次写入或切换旧协议。单次结算限于本次绑定生命周期，不声称可跨进程重启恢复。
- **复验。** 在单独的临时 HOME/XDG 和仅回环网络中，设 `JW_TEST_V2_BINARY` 为已解包的官方 macOS arm64 二进制绝对路径，从仓库根目录运行 `bun test --timeout 30000 apps/server/src/opencode-v2-*.test.ts`（60 项通过，包含真实候选用例）。另使用干净临时 HOME 运行 `bun test --timeout 30000 apps/server/src/session-mutation.e2e.test.ts`（111 项通过）。不要为整个旧回归套件指定同一个 `JUGGLEWORK_RUNTIME_DB`，否则不同用例会共享运行记录。

### 2.4：产品读取与断线恢复（部分通过）

- 候选工作区的会话详情、`messages` 和 `snapshot` 已接入产品 GET 路由。续页游标绑定本次候选实例和会话；遇到越界、篡改或不一致的上游分页证据时拒绝。快照返回 `busy` / `idle`，三条路由均不允许缓存。
- `GET /workspace/:id/session-read-capabilities` 只对宿主显式绑定且当前仍获授权的本机候选返回 `product-snapshot`；探测不启动引擎、不返回引擎地址或凭据。普通 v1 不宣告该能力。`SessionReadBoundary` 从可信桌面桥获取本机产品 Server 的连接，单飞轮询快照；隐藏、切换或关闭时取消在途读取，候选快照失败不转给旧 SDK。
- 真实 macOS arm64 v2.5.0 在收到首个原生 SSE 文本增量后断线；模型完成后只用 GET 恢复，从 `busy` 收敛到 `idle`。同一会话中，App 产品 HTTP 客户端、Electron 文件窗口的授权与响应投影链路、CLI API 客户端读回的完整快照一致；App 和文件窗口还能用游标读回唯一的原始输入。此次断线后记录 38 次上游 GET、零次恢复写入，全程仅一次 prompt；重复读取时消息和 part ID 不变。
- 同一断线场景已在独立 Electron 44.0.0 窗口挂载实际 `SessionReadBoundary`。先关闭测试的原生 SSE 订阅，等组件通过产品快照渲染 `busy`，再让本地合成模型发送最终增量。组件只通过 Chromium 原生 HTTP 读取能力与快照；`idle` 及下一次轮询后，DOM 仍只有一条用户输入、一条完整的助手文本。上游全程只提交一次 prompt，断线后没有写入。
- 复跑（依赖已安装，`CANDIDATE` 为官方 macOS arm64 `opencode` 的绝对路径，脚本校验 SHA-256）：
  ```sh
  pnpm --filter @jugglework/types build:electron-runtime
  bun --no-env-file --no-install apps/server/script/accept-v2-product-reads.ts "$CANDIDATE" --electron
  ```
  更新远程根校验后，不带 `--electron` 的 Server / 客户端验收已复跑：10 项通过。
- 隔离边界：现有 macOS Seatbelt 内，Chromium 子进程安装第二层沙箱会报 `Operation not permitted`。专用 fixture 使用 `--no-sandbox` 避免双层冲突，继续继承原有 Seatbelt（Electron 主进程也实测外部 TCP 和文件探针被拒绝）。仅使用临时 HOME/profile 和本地 viewer token，保留上下文隔离，renderer 禁用 Node，网络请求只允许静态 fixture 与两个产品只读接口的精确 URL（含 CORS 预检）。桥仅返回临时 HTTP info。
- **实际 Desktop 启动入口已验证隔离分流。** Electron 在导入普通宿主之前识别可信进程提供的专用 handoff，仅接受空的私有临时工作区和单工作区只读 Server 的 viewer 凭据。凭据留在主进程；构建后的只读页面只通过窄 IPC 读绑定的能力和会话快照。真实 v2 断线后，页面从 `busy` 收敛到 `idle`，不重放 prompt。空工作区不启动引擎；owner 凭据、preload 损坏、renderer 缺失、能力 404 均不能触发旧宿主。普通宿主文件与改动前字节一致；普通启动的完整冒烟和最终安装包未验收。
- 复跑实际 Desktop 入口：用 `JUGGLEWORK_ELECTRON_BUILD=1 pnpm --filter @jugglework/app build --outDir "$RENDERER_DIST" --emptyOutDir` 将 renderer 构建到独立临时目录，再运行 `bun --no-env-file --no-install apps/desktop/scripts/accept-isolated-session-read.ts "$CANDIDATE" "$RENDERER_DIST"`。
- **仍不勾选 2.4。** 远程适配器现在用正式生产校验确认候选绑定拥有的、未归档的根会话，能读取真实详情和 `busy`/`idle` 快照。待处理操作和运行记录仍返回 `501 candidate_remote_read_unsupported`：候选 inbox 不等价于宿主待处理操作 ID、排序与取消，`busy` 也不是宿主 run ID、代次或终态记录。完整远程快照仍不放行，不伪造空状态。

### 2.5：模型提供方 / MCP 隔离和插件故障（部分通过）

在真实 v2.5.0 的两个独立沙箱中，同名 MCP 各自使用本地夹具和合成凭据，禁用的 MCP 未连接；交叉使用引擎 Basic 凭据返回 401，读取对方会话返回 404。插件正常、缺失和 `setup` 抛错时，工具策略均保持默认拒绝，没有 MCP 工具调用或合成插件执行。**缺失或故障插件仍可能让 `/api/info` 返回 200**；必须另验必需插件就绪后才放行对应能力。认证后的上游 provider 目录可能包含凭据，不能直接转发。已验证的是隔离进程和 legacy MCP 握手，未验证产品配置迁移、OAuth 或新协议连接池。

复跑：`bun --no-env-file --no-install apps/desktop/scripts/accept-opencode-v2-isolation.ts "$CANDIDATE"`（使用干净环境和临时工作区）。

独占 IM 提案的**注册证据门禁已接入宿主专用的产品绑定**：宿主为每次隔离启动签发限时、一次性的凭据，核对进程、工作区、插件和已注册工具；只读预热不提交 prompt。真实引擎和 Electron 确认卡复验中，正常确认只写入合成接收端一次，切换组织后为零；缺插件、`setup` 失败、目录显示 `active` 但没有注册回报三种情况，即使 `/api/info` 为 200，也在创建独占会话前被拒绝，模型和准备调用均为零。未发送真实 IM，不为通用工作区打开工具。复跑：`bun --no-env-file --no-install apps/desktop/scripts/accept-exclusive-v2-card.ts "$CANDIDATE" "$MODE"`，`MODE` 为 `confirm`、`changed-organization`、`missing-plugin`、`broken-plugin` 或 `unattested-plugin`。

### 2.6 / 3.1：一致性备份与双引擎回滚（隔离演练通过）

合成旧库在存在已提交、尚未 checkpoint 的 WAL 修改以及未提交写事务时，通过独立只读连接创建一致性快照。真实 v2.5.0 从副本迁移并重启，无重复；恢复路径拒绝选用已迁移的数据库或覆盖现有恢复目标。真实 v1.19.6 从恢复副本导出 2 条消息、5 个 parts，并核对附件 URL、工具结果和 token 计数。源库与停机后的候选库文件保持不变；演练不把 v2 新写入的历史降级回 v1。

复跑：`bun --no-env-file apps/desktop/scripts/probe-opencode-v2-migration.ts "$CANDIDATE" "$LEGACY"`，`LEGACY` 为已验证的 v1.19.6 macOS arm64 独立可执行文件绝对路径。未传 `LEGACY` 时只验 SQLite 恢复，不执行旧引擎导出。

实验导入已在真实 v2 验证三类纯文本 starter（仅助手、助手→用户→助手、仅标题），重启后能回读相同内容和消息 ID，inbox 无待投递消息。回执丢失后，即使精确回读也保持结果不明，不重复 POST；真实 `409` 保持冲突。独立 SQLite 日志在写入前记录尝试，并通过并发、重启和部分批次测试。它不认领会话；产品还需把日志绑定到宿主可验证的持久数据库身份，并处理数据库替换、模板映射、首次打开及所有权。显式候选继续拒绝旧蓝图物化；v1 路径不变。未验证旧 part ID、助手 `parentID`、父子会话或模型切换语义。复跑：`bun --no-env-file --no-install apps/server/script/probe-opencode-v2-blueprint.ts "$CANDIDATE"`。

CLI 候选 sidecar 可用本地归档和固定 SHA-256 离线获取，输出到新临时目录，不进入默认 build/release：在 `apps/cli` 下运行 `bun run acquire:opencode:candidate --target bun-darwin-arm64 --archive "$ARCHIVE"`。实测 macOS arm64 归档可解出 `v2.5.0`；损坏归档在解包前拒绝。其余目标未做真实归档运行，Desktop/容器还需核对所用 `*-baseline` 固定归档。3.1 仍需验证最终 Desktop、CLI 和容器发布包并做整包回滚。未切换默认版本。

### 下一批放行顺序

1. **2.4 / 2.6 的共同前置条件：** 由宿主验证持久候选数据库身份。独立 SQLite 模块已验证换库、旧代次、同代分叉、库提交后宿主尚未发布新锚的情况均拒绝恢复。独立宿主库也已实现恢复前事务撤销及核验新代次后发布：恢复中断、重开锚库后仍拒绝认领旧绑定。两者尚未接入受管启动、停机与恢复流程；生产接线还须保证宿主锚不在候选备份的恢复范围内，并在换库期间独占候选运行时。同代旧快照若未经宿主撤销仍可能匹配，两个库一起回滚也不可识别。没有连续性证据则保留隔离模式；版本和 PID 不能证明运行记录属于当前数据库。
   - 真实 v2.5.0 首次启动时，只有宿主标记、没有引擎表的库会被拒绝。对照流程先让引擎初始化并停机，再写身份标记、发布宿主锚；已验证重启、写入、撤销后用同代备份替换及发布下一代。撤销前的绑定仍不可认领。受管生产流程必须先隔离初始化，在标记和宿主锚确认前不开放会话路由。复跑：`bun --no-env-file --no-install apps/server/script/probe-opencode-v2-database-anchor.ts "$CANDIDATE" --engine-first-control`。
   - 独立受管启动适配层 `apps/server/src/opencode-v2-managed-candidate.ts` 已提供显式 `provision` / `reopen`，持有独占锁且仅在验证绑定后返回引擎句柄。真实候选测试覆盖首次初始化、合成会话重开、并发互斥、宿主锚撤销及强制退出后拒绝自动复用。复跑：`JUGGLEWORK_TEST_V2_MANAGED_BIN="$CANDIDATE" bun --no-env-file --no-install test --isolate apps/server/src/opencode-v2-{managed-candidate,database-identity,database-anchor}.test.ts`（20 项通过）。适配层仅验收 macOS arm64 隔离槽位，尚未被产品宿主调用；受控恢复入口和记录归属仍须接入。
   - **产品接线更新：** `startServer` 现在接受宿主显式的 `verifiedWorkspace`。独立回环监听器只开放 `POST /workspace/:id/sessions` 和 `GET /workspace/:id/sessions/:sessionId`。宿主在引擎沙箱之外持久记录已创建且按 ID 回读确认的根会话。正常停机后以只读模式 `reopen`，需宿主记录、当前数据库绑定和引擎证据吻合才返回详情；不从会话列表补认领。错绑工作区、缺记录、撤销或证据不符均拒绝。真实候选与相关单测共 23 项通过。未接入远程协调器、蓝图路由或默认工作区；上述隔离启动适配层现已被这个专用监听器调用。
   - **Desktop 优先：持久历史重开通过。** 只读 `reopen` 监听器增加 viewer 身份、最小 Server 状态、精确工作区读取能力和会话快照读取；沿用产品历史投影，并在读取前后校验归属。实际 Electron 入口通过 `verified-handoff.json` 推导宿主管理目录，不从 JSON 接受任意工作区路径。第一个 Server 创建根会话并退出，第二个只读重开；窗口读回同一会话的用户与助手正文，下一次轮询无重复。两条历史由测试在引擎停机后写入临时库，未验证桌面发送或真实模型生成。复跑：`bun --no-env-file --no-install apps/desktop/scripts/accept-isolated-session-read.ts "$CANDIDATE" "$RENDERER_DIST" --verified-restart`（macOS arm64、真实候选、已构建 renderer，非最终安装包）。
2. **2.4：桌面单次收发及重开已通过。** 在独立输入窗口键入文本并连续点击两次发送，固定的回环模拟模型只收到一次无工具请求。窗口显示回复；关闭窗口与 Server 后以 viewer 身份重开，会话 ID、两条消息 ID 与正文均一致，只读窗口没有发送接口。此次未向数据库预写历史。另测已发出请求但响应断开时，重复点击及另开输入窗口不会再次 POST。复跑：`bun --no-env-file --no-install apps/desktop/scripts/accept-isolated-session-read.ts "$CANDIDATE" "$RENDERER_DIST" --verified-input`（renderer 须包含输入界面）。下一步在 macOS 候选桌面包中复验；常规多轮窗口和远程运行记录仍未放行。
3. **2.5 / 2.6：** 独占绑定已验证必需插件就绪，仍需验收产品配置和凭据投影及更广的插件/连接器；用绑定后的导入日志接通蓝图模板映射、首次打开及部分失败恢复。
4. **3.1 / 3.2：** 在各目标平台验证最终制品并演练整包回滚；默认切换另行执行。

**macOS arm64 CLI 包进展：** 在 `apps/cli` 运行 `bun run package:candidate --archive "$ARCHIVE"`，离线构建到临时目录。解包核验 manifest 和组件摘要后，CLI 和包内 sidecar 均能启动。首次 `status` 超时发生在 v1 监听文本解析，而非已证实的插件故障。候选入口已改为按 v2 协议启动包内引擎：匿名 401、认证后版本与 PID 匹配、关闭并清理临时状态均通过。`status --json` 明确返回 `candidate_status_unavailable`、`engineReadiness: "verified"` 和退出码 1；这不是目标工作区和活动运行状态通过，也不代表八个插件已验证。稳定构建与发布入口不变。
### macOS arm64 功能候选 `.app`：单轮收发和只读重启

**本机开发入口：** 仓库根目录的 `pnpm dev` 启动完整开发主窗口，仍使用 v1；`pnpm dev:v1` 是独立的 v1 入口，不通过 `pnpm dev`。macOS arm64 的 `pnpm dev:v2:isolated` 是独立单轮验收入口，使用回环模拟模型与临时状态，不取代完整开发窗口，也不迁移现有工作区。候选缺失时用 `JUGGLEWORK_DEV_V2_BINARY=/绝对路径/opencode pnpm dev:v2:isolated` 指定本地候选；不匹配固定摘要时拒绝启动，不回退。完整主窗口接入 v2 仍须适配普通宿主、会话提交及实时同步，不能仅替换引擎 pin。

在全新临时状态中运行包内桌面主程序与专用 Server；二者均在首轮结束后退出。包内窗口输入一条合成消息，回环模型收到 1 次请求并返回一条回复。以新进程只读重开时，工作区、会话 ID、两条消息的顺序、角色、ID 和正文一致；再轮询无重复，没有发送控件或发送桥，模型调用为 0。

每阶段用 macOS `proc_pidpath` 读活进程路径，用 `lsof` 核对映射文件与被哈希文件的设备号和 inode，并核对引擎是包内 Server 的后代。每次命中 `Contents/Resources/sidecars/opencode`，SHA-256 为 `52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815`。主程序名称与 `CFBundleExecutable` 一致，不设 `ELECTRON_FORCE_IS_PACKAGED`，只接受包内 `Contents/Resources/app-dist/isolated-session-read.html`。

复跑（仓库根目录，使用包含输入界面的 Electron renderer 构建）：

```sh
APP=$(bash apps/desktop/scripts/build-v2-macos-acceptance-app.sh "$CANDIDATE" "$RENDERER_DIST")
env -u ELECTRON_FORCE_IS_PACKAGED node apps/desktop/scripts/accept-packaged-v2.mjs "$APP"
```

这是本地 ad-hoc 最小功能包；验收器启动包内 Server 和桌面进程，使用回环模拟模型及隔离状态。未验证普通启动器自动管理 Server、完整产品功能、Developer ID、公证、DMG 安装或升级回滚。

### 完整主窗口接入前：持久多轮协议与启动门槛

- **Server：** 固定 v2.5.0 二进制通过已核验的产品监听器收到两轮纯文本请求；两轮之间客户端只读快照。第二轮准入前，宿主根据第一轮的精确消息 ID、正文指纹和持久轮次终态结算，单看 `idle` 不解锁。重复 ID 不会再投递，丢回执和不明确的历史继续拒绝重发。只读重开后的历史和 run 结果一致；按 run ID 的 GET 即使使用 owner token 也不改账本。
- **Renderer：** 复用现有会话同步和发送适配器，经同一个已绑定产品客户端读取已受理的 run；以工作区、会话、请求 ID、run ID 和代次核对回执。快照显示 `idle` 不等于 run 完成；错代或宿主撤销后的结果不写缓存。当前验证了 HTTP 契约和前端适配器，未在普通主窗口中接通，也没有权威工作区 run feed。
- **停止：** v2 的 `/interrupt` 是会话级操作，实测不能用旧 run ID 约束中断的对象。候选产品接口不转发停止请求，避免误停下一轮。
- **插件：** `capabilities-knowledge` 的被动 `context` hook 已用固定引擎和回环模型验证；缺失或 setup 失败时不注入、不注册工具。Provider 投影和 MCP allowlist 只做了合成配置验证，尚未接入普通宿主。
- **启动：** 普通 Electron 宿主在 `runtimeBootstrap` 前已有品牌缓存、部署配置、工作区等状态读取；原 preload 和 renderer 也有各自的早期读取。下一步是在导入普通宿主模块之前选择独立 profile、目录和运行时绑定，再复用原 `BrowserWindow`、preload 和 `index.html`。在新绑定接通并验收之前，不打开或迁移现有 v1 库，也不将 `pnpm dev` 指向候选或以独立窗口替代完整窗口。
- **本地接线进展：** 候选新增宿主确认的会话列表和历史翻页；跨会话和重启前的游标被拒绝。私有 Bun worker 已通过固定 v2.5.0 的多轮及 EOF 停机验证；显式可写重开仅适用于符合连续性校验、无待恢复工作的合成模型槽。主进程会话桥与 renderer IPC 适配分别通过定向测试，不向 renderer 暴露产品 token，失效后不回退。启动闸门目前仍拒绝没有实际运行时绑定的完整窗口请求。普通窗口尚未注册这条 IPC、尚未实际端到端验收；真实 provider 和完整插件链仍未接入。

### JuggleWork Cloud 测试环境模型

**普通主窗口开发入口（新增）：** 在 macOS arm64 仓库根目录运行 `pnpm dev:v2`。它从原 Electron 主窗口进入 AppRoot 与登录页，不使用单轮验收页面。使用国内测试环境 `https://t-work.jugglework.cn` 的浏览器登录码完成本次登录，确认组织后由主窗口在后台连接模型。若本地临时缓存被清理，用 `JUGGLEWORK_DEV_V2_BINARY` 指定官方 v2.5.0 可执行文件绝对路径，仍校验 SHA-256。每次启动均创建独立临时目录，退出时清理登录信息。会话持久化规则见下文。未切换 `pnpm dev` 或发布版本。

本轮通过 AppRoot 启动分支、登录路由、组织切换、选模和会话组件定向测试。新主窗口 IPC 联调用模拟 Electron 事件和模拟 Cloud HTTP，运行真实 macOS arm64 v2.5.0，两轮收发、撤销及退出检查通过。尚未启动真实桌面验证测试组织登录、网关匹配和窗口行为。仅支持文本，仍需可写重开、精确停止、插件和其他依赖旧运行时的页面适配。

- 宿主适配器仅向 `https://t-work.jugglework.cn/jwork/api` 请求指定测试组织的 provider 连接。它要求独立测试 profile 的会话授权、精确的组织 ID、provider 行 ID 和模型 ID，且返回的网关 URL 必须与宿主预先确认的完整测试网关地址一致。不读旧 profile、凭据镜像或钥匙串，不跟随重定向，不记录会话或网关令牌。实际测试部署的网关地址仍需在联调时核实，不能从任意响应自动信任。
- 官方固定版 v2.5.0 只连接指定回环端口和 `cloud-test/text`，使用经私有管道交接的一次性本机令牌。Cloud 网关凭据留在宿主转发器；转发器只接受纯文本流式请求，不透传任意模型、工具或请求头。测试 Cloud 槽不能通过合成模型模式可写重开；通过校验且无积压工作的槽可单独只读观察。
- 本地整链测试使用真实 v2.5.0 和注入的 Cloud HTTP 响应，确认一次连接授权、一次模型调用、回复写回会话历史。未访问真实测试网关，未在普通 Electron 窗口联调。worker、转发整链和 Server 回归分开执行均通过；放在同一 Bun 进程时旧 worker 测试出现 EOF/退出超时，未把合跑标为通过。默认开发入口和发布 pin 均未切换。

## 2026-12-31 开发主窗口进展

本轮合并基线为本地 `origin/dev` 的 `9ab3015ad`。下列行为仅适用于 macOS arm64 的 `pnpm dev:v2` 和 `pnpm dev:v2:prod`。默认开发和发布版本仍使用 v1.19.6。前文的单轮验证、临时会话和禁止停止描述为早期记录。

### 启动与复验

- `pnpm prepare:dev:v2` 获取官方 v2.5.0，并依次检查仓库锁定的归档和可执行文件 SHA-256。可通过 `JUGGLEWORK_DEV_V2_ARCHIVE` 指定本地 ZIP，或通过 `JUGGLEWORK_DEV_V2_BINARY` 指定已解压的官方二进制。安装脚本不会覆盖已有文件。
- `pnpm test:dev:v2` 运行桌面桥接、前端、Server 和插件定向测试。缺少真实二进制时，部分引擎相关测试会跳过。
- `pnpm test:dev:v2:engine` 在启动测试前强制检查二进制。分别启动 worker、Cloud 转发、主窗口 IPC 测试，各自使用独立 Bun 进程。后者使用真实引擎和模拟 Cloud，验证两轮问答、注销、重新授权、历史恢复和第三轮发送。它没有覆盖真实浏览器登录。
- `pnpm dev:v2:prod` 使用正式站 `https://work.jugglework.cn`。浏览器登录、换票、组织校验、模型网关、MCP 和图片操作均使用同一站点，真实调用可能消耗组织额度。会话目录按站点隔离。
- `pnpm dev:v2` 通过国内测试环境登录。登录并确认组织后直接显示原会话侧栏和首页。后台优先恢复该账号在当前站点和组织上次使用的可用模型，其次使用已保存的默认模型，最后使用列表中首个可用对话模型。无可用模型时可原地重试。
- 真实验收需在输入框切换模型和服务商，确认会话、历史和未发送的草稿保持不变，下一轮发往新模型。检查重启后的模型恢复、历史、断线重连、停止以及下一轮消息。换账号、换站点或换组织时检查会话隔离。工具和图片需分别验证拒绝和确认，测试不能替代实际授权。

### 数据与能力边界

- 登录和 Electron profile 退出后清理。会话保存在 `~/.jugglework-dev-v2/cloud-<digest>`，按站点、换票返回的用户 ID 和组织分区。同一目录内的 `model.json` 只保存服务商行 ID 和模型 ID。不会自动合并 v1 或旧版按模型分区的实验数据。每次重新登录或切换模型都申请新的模型连接。仍有轮次在运行或状态未确认时禁止切换，授权失败时保留原模型。可写重开检查目录、数据库身份、宿主锚点、文件身份、工作区、轮次和引擎待处理工作。未确认的中断或异常停机可能阻止继续发送。不要删除锁文件或用 v1 数据库覆盖目录。
- 主窗口从 IPC 获取历史分页和最新快照，活跃时每 500 ms 轮询。Cloud 走 SSE，界面没有逐 token 推送。独占会话只允许停止有明确已投递证据、无排队输入且仍在运行的当前轮次。中断回执丢失后本次运行禁止再写该会话。
- 每次可添加一个 UTF-8 文本或压缩 JPEG 图片。图片在引擎历史中以内联文本保存，转发时转换为多模态输入，模型需支持图片。正文和附件合计限 200,000 字节。多张图片累计可能触发转发请求 1 MiB 上限。此路径不解析 Office 或 PDF。
- 宿主加载产品知识钩子。MCP 工具从工作区策略读取。用户可选择工具、用模型生成参数、检查后单次确认，并选择是否把结果插入草稿。图片生成仅使用组织声明支持文生图的网关模型，接受 PNG 和 JPEG 的 Base64 结果，点击下载。工具结果与生成图片不自动写入会话。
- 引擎通用工具权限仍关闭。共享多轮会话的日历、会议、IM 原生提案绑定、子代理和完整插件链没有通过验收。真实测试环境登录、网关、可写重开、真实停止以及工具调用均待实机验证。
