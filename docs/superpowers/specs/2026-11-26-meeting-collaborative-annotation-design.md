# 屏幕／窗口多人实时标注设计

日期：2026-11-26。范围与架构方向已获用户确认；本文件为实施基线，不代表功能已实现或发布验收通过。

## 1. 范围与基线

- 基线提交：`2c3091bd3`。现有远端可见笔迹来自共享视频，不是语义协作。
- 本项目仅覆盖屏幕／窗口共享的多作者标注。Excalidraw 白板多人编辑由服务端同一变更提供后端（按元素版本合并、会议结束即删除、无会后访问），Desktop 侧另立变更。
- 服务端：`jugglework-server`，变更 `openspec/changes/add-meeting-collaboration/`，实施计划 `docs/meeting-collaboration/implementation-plan.md`。部署只支持单实例。
- 保留现有单人标注；无协作服务能力或不兼容客户端仅观看视频，不开放协作输入。
- 既有系统交互、原生安全和发行门禁不降低；Windows semantic 当前仍是未打包 x64、单屏 DPI96 的显式开发路径。
- 不修改目标窗口，不做输入转发，不新增屏幕捕获、ZEGO 发布或媒体合成器，不另接 ZEGO ZIM。

## 2. 架构与权威边界

采用会议业务服务端权威排序。服务端认证参会 session、校验权限、去重、排序，维护活动会话快照和有限操作日志。Desktop 不将本机 helper epoch 当作会议权威版本。

路径：本机／参会者输入 → 协作客户端 → 服务端权威事件 → 统一场景 → 共享者呈现适配器 → 既有整屏采集或窗口 compositor → 同一 `_screen`。

服务端接受、共享端呈现、视频抵达是三个不同阶段。Windows native ACK 只确认一次本机呈现；它不提交或回滚网络操作。呈现失败暂停协作输入、清理本地不可信层并通知会话不可用，普通共享继续；用户明确停止共享或确认来源关闭才停止媒体。

模块边界：

1. `packages/types/src/meeting-annotation.ts`：平台无关 wire schema、运行时验证与限额，不导入 React/Electron/native types。
2. `meeting/collaboration/reducer.ts`：确定性操作应用、作者历史、删除墓碑和 revision。
3. `meeting/collaboration/transport.ts`：HTTP 权威提交、快照／增量恢复、IM 唤醒适配。
4. `meeting/collaboration/session.ts`：会话状态、重试、来源世代、权限与同步门禁。
5. `meeting/collaboration/presentation.ts`：唯一网络场景到现有平台呈现的适配；不另建 compositor。
6. `meeting/collaboration/annotation-stage.tsx`：远端视频内容矩形上的输入与临时预览。

会议业务后端是 `jugglework-server`，不是本仓库 `apps/server`。接口与类型见同目录 `2026-11-26-meeting-annotation-server-contract.md`，其权威来源是服务端设计。服务端会议控制模块向协作模块提供只读的参会资格、session、主持人和会议状态；协作写入不修改会议行。

## 3. 作用域、身份与操作

公共 key：`schemaVersion:1, meetingId, sourceId, sourceEpoch`。服务端 session 将 source 绑定到共享者当前参会 session 和媒体来源；不向网络暴露 HWND、PID、窗口标题或原生句柄。

客户端提交：`sessionId, opId, actorSeq, permissionVersion, operation`。作者由认证会话确定，客户端不能指定他人身份。权威事件另含 `revision, actorUserId, actorSessionId`；服务端维护任务产生的事件使用 `actorSessionId:"system"`。`opId` 在 actor session 内唯一，重试必须逐字使用同一载荷；冲突重用拒绝。`actorSeq` 是正安全整数，缺口先恢复，不允许猜测补操作。

元素沿用比例几何，并增加不可变 `authorUserId`、`authorSessionId` 与 `createdRevision`。全局 ID 由 actor session 与随机 ID 组成。尺寸参数按 source 逻辑尺寸解释，不能用接收端缩略视频尺寸改变实际笔宽。

正式操作：

- `add`：创建一个合法 stroke 或 shape；提交完成笔迹，草稿不进入正式场景。
- `delete`：删除显式 ID 集合；普通作者只能操作自己的有效元素。
- `undo`：引用本人最近一个尚可撤销的 add/delete 操作 ID；服务端展开为确定性补偿。不得恢复整份 scene；clear 前操作和已撤销操作不可再撤销。恢复删除元素仍使用原 ID 和作者，且不能跨 clear 边界。
- `clear`：仅共享者；在当前权威 revision 清除全部 retained 元素并重置所有作者 undo 边界。之后接受的 add 保留。
- 权限变更、pause/resume、close 与正式操作共享同一 revision 序列；权限改变使旧 permissionVersion 的提交拒绝并要求刷新。

首版限额（双方一致执行，可在发布前以真实测试收紧）：每提交 64 KiB UTF-8、每笔 2048 个点、每会话 1000 个 retained 元素、每作者每秒 20 次正式提交；超过限额返回明确原因，不截断有效笔迹后假装成功。临时事件每作者最多 20 Hz、8 KiB，激光释放后 1200ms 失效，不保存、不撤销。日志与快照保留策略见服务端契约。

## 4. 权限与交互

- 共享者开启“允许参会者标注”，默认关闭；第一版为全体当前有效参会者授权，不加个人授权管理 UI。
- 参会者只能删／撤自己的笔迹；共享者可以 clear 全部，但橡皮默认也仅擦本人，避免模糊的跨作者擦除。
- 仅共享者可主动关闭自己的来源标注；主持人不能关闭他人的标注。关闭后只有共享者显式重新开启才允许绘制。
- 不因 IM 成员在线就认定会议资格；每次权威请求验证会议、组织、参会 session 和 source key。
- 多个共享源各有独立 source session，UI 对当前选中共享 tile 发操作，不能隐式选第一个源。
- 远端输入仅位于视频实际内容矩形，黑边外不接收；布局变化取消当前草稿，下一笔按新矩形映射。输入不控制共享者应用。

## 5. 传输、恢复和一致性

HTTP 提交为权威路径。服务端提交后向会议聊天室发 `jw:meeting-collab` 消息（不存储、不计数，只含资源标识与最新 revision，同资源 200ms 合并），丢通知不丢操作。活动客户端每 2 秒作增量追赶，收到通知时合并触发提前追赶。不使用 WebSocket / SSE。复用当前 meetingRequest 的认证／组织切换保护，新增独立 transport，不把大 scene 塞入 meeting-sync。所有请求携带当前参会 `sessionId`。

客户端状态：`disabled → syncing → ready ↔ paused → closed`。只有获得一致快照并补齐连续 revision、当前权限与共享端呈现就绪时可 ready。增量缺口、连接中断、资格不明立即停止新输入；取消临时笔迹，恢复后重新同步。未知请求结果用同 opId 查询／重试，不能生成新 opId 自动重发。

快照在 revision R 原子包含 retained 元素、调用者本人的可撤销元数据（`myUndo`；其他作者的撤销由服务端展开为具体事件下发）、权限、source 状态与 clear 边界；随后应用 R+1 起的连续事件。增量被截断时服务端返回需要快照，客户端整体替换到一致版本，不拼接不连续日志。已接受操作不因本机 renderer/helper 重启而再次提交。

临时草稿／激光不作可靠日志；transient key 含 sourceEpoch、actor session、单调序号，TTL 到期丢弃。首版临时草稿与激光不经服务端，只在本机显示；提交后经共享者视频被他人看到。IM 投递性质由服务端计划 S2 实测，结果决定合并窗口与轮询间隔。

## 6. 共享者呈现与只叠一次

同一 source 的唯一正式笔迹呈现由共享者负责：整屏进入现有可采集标注层，窗口进入本地 overlay 和现有 compositor。所有本地绘制也必须经过协作 reducer，不允许单人 history 另持一份权威 scene。

参与者只叠自己的未确认输入预览，正式笔迹仅看视频。禁止在视频上叠完整正式 scene。操作 ACK 不是对应视频帧到达标记；实现必须对比“收到共享端 presentedRevision 后立即撤预览”和“有界淡出预览”两种策略，用半透明荧光笔、撤销、静止源与弱网验证。未证明无明显重影／空隙前，不发布“无缝预览”承诺；首个竖切可禁用提交后预览。

共享端按 revision 串行/coalesce 呈现，ACK 对应准确 sourceEpoch/revision；不得让旧 native ACK 更新新来源的 presentedRevision。工具栏 history 取协作作者历史，旧本地整场景 undo 不可继续使用。

## 7. 生命周期

- 平移保持 sourceEpoch 和 retained scene，原生映射变化仍走既有安全检查。
- 最小化或暂时不可用：pause，取消输入/临时笔迹，保留 retained scene；可信同尺寸恢复并完成呈现后 resume。
- 实际宽或高变化：原子 close 当前标注 source epoch，清本地与视频旧墨，普通共享继续；新尺寸重开新 epoch、空 scene。
- 换源、停止标注、停止共享、共享者离会或参会 session 替换：关闭旧 source session。共享者单独结束标注不停止共享。
- 普通参会者离会不自动删除已接受笔迹，旧 session 不再有写权限；重新入会形成新作者 session。
- 共享者断线后不做无损接管，暂停并关闭旧 epoch；重新共享建立新空会话。不承诺跨会议或会后持久化。
- 客户端异常消失靠服务端 source lease 清理；不是只靠客户端发送 close。

## 8. 验收与分期

P0：协议／服务端契约、消息通道测量、来源会话与安全模型。P1：纯 reducer 与故障注入。P2：一共享者两参会者、笔与本人 undo 的端到端竖切。P3：全部工具、权限、快照恢复。P4：双平台真实输入、ZEGO、发行验收。

必须验证：重复／乱序／缺口、并发 clear/add/undo、撤权在途请求、伪造作者、跨组织／会议、过期 source、晚加入、断线、快速重开、旧 opened/ACK、多源隔离。三端 canonical scene 一致；旧来源无笔迹复活。

正常网络下，以操作开始到其他设备首个可见笔迹计，建议目标 P95 ≤1秒；测量分别记录预览、服务端接受、共享端呈现和视频到达，不混为一个指标。该目标须 P0 实测定预算，超标不得静默降低验收。1080p／近4K 各三组普通共享、同轨无墨、持续多作者有墨，远端帧率至少对应普通共享的90%。

现有发布欠账独立跟踪于 `docs/superpowers/plans/2026-11-26-meeting-annotation-release-closeout.md`，不因协作单测通过自动勾选。
