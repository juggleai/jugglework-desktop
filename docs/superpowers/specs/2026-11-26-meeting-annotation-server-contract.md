# 会议多人标注：服务端契约 v1（Desktop 侧引用）

状态：服务端标注 S0、S1 已实现（未提交），方案 A 的绘制上限与 `meeting_collab_scene_full` 已落地；IM 实测（S2）按产品决定跳过。联调（Desktop Task 3 / 服务端 S3）完成前，Desktop 协作入口只在开发开关下可用。

- **权威来源**：`jugglework-server/openspec/changes/add-meeting-collaboration/design.md` 第 4–6、9 节。本文件只摘录 Desktop 需要的接口与类型；与服务端设计不一致时以服务端为准，并回报差异。
- **服务端实施计划**：`jugglework-server/docs/meeting-collaboration/implementation-plan.md`（S0–S6）。
- 会议业务服务端是 `jugglework-server`，不是 Desktop `apps/server`。
- 部署只支持单实例。

## 实时链路

写入走 HTTP。服务端事务提交后向会议聊天室发一条 JuggleIM 消息，客户端收到后通过 HTTP 增量拉取；另外每 2 秒兜底拉取一次。通知丢失只增加延迟，不影响正确性。不使用 WebSocket / SSE。

聊天室消息：

```ts
// message.name === "jw:meeting-collab"；不存储、不计数、不通知发送者
type MeetingCollabNotice = {
  schemaVersion: 1;
  kind: "annotation" | "whiteboard";
  meetingId: string;
  resourceId: string;   // annotation: sourceId；whiteboard: whiteboardId
  epoch?: string;       // annotation: sourceEpoch
  revision: number;     // 服务端最新 revision；同一资源 200ms 内合并
};
```

服务端以 IM **命令消息**发送：`IsCmd=true`，`IsStorage`、`IsCount`、`IsNotifySender` 为 false，不设置 `IsState`。真实 IM 的 SDK 联调确认参会者可收到通知；聊天室可能回显给发送者，也可能回放历史通知。Desktop 不使用发送者来过滤，只把通知当作唤醒信号，按 revision 去重；打开来源先拉快照，重连主动拉取，并以 2 秒轮询兜底。

Desktop 在 `apps/app/src/react-app/domains/meeting/collaboration/notices.ts` 中为该消息类型单独订阅，不复用 `jw:meeting-sync` 解析器（`im-adapter.ts` 不变，因为现有 `meeting-runtime` 测试会把它整体转译为无依赖模块加载）。只接受聊天室消息（conversationType 3）、聊天室 ID 一致、`parseMeetingCollabNotice` 通过且 `meetingId` 一致的通知。通知内容只作唤醒，不能用来修改场景。

## HTTP 接口

前缀沿用 `meetingApiUrl`，以下路径相对 `/meetings`。所有请求都带当前参会 `sessionId`：GET 用 query 参数，POST 放在请求体。服务端每次校验该 session 是调用者当前参会 session，且 90 秒内续期过。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /:meetingId/annotation-capabilities` | — | `{enabled, schemaVersions:[1], limits, leaseTtlMs:15000, pollIntervalMs:2000}`；404 视为服务不支持 |
| `POST /:meetingId/annotation-sources` | `{sessionId, sourceId, requestId, kind:"screen"\|"window", width, height}` | HTTP 200 与完整 `Snapshot`；调用者成为 owner；新建时 `participantsAllowed=false`。同 requestId 重放返回当前快照；同 requestId 但 `sourceId`、`kind`、`width`、`height` 不同返回 409 `idempotency_conflict`；同 `(meetingId, sourceId)` 已有未关闭 epoch 且 requestId 不同返回 409 `meeting_changed` |
| `GET /:meetingId/annotation-sources?sessionId=` | — | `{"sources": [...]}`（不是裸数组）；条目是 `Snapshot` 的来源部分，不含 `elements`、`myUndo`、`myActorSeq`、`clearRevision`、`presentedRevision` |
| `GET /:meetingId/annotation-sources/:sourceId/:sourceEpoch/snapshot?sessionId=` | — | `Snapshot` |
| `GET /:meetingId/annotation-sources/:sourceId/:sourceEpoch/events?after=R&sessionId=` | — | `{events, throughRevision, hasMore}`；最多 256 条且 512 KiB；没有新事件时 `throughRevision = R`。R 大于服务端当前 revision，或早于保留窗口，都返回 409 `snapshot_required` |
| `POST .../:sourceId/:sourceEpoch/operations` | `{sessionId, opId, actorSeq, permissionVersion, operation}` | `Event` |
| `POST .../:sourceId/:sourceEpoch/control` | `{sessionId, requestId, action, ...}` | `Snapshot` |
| `POST .../:sourceId/:sourceEpoch/lease` | `{sessionId}` | 204；owner 每 5 秒续租，15 秒未续租由服务端关闭 |

Desktop 新建来源时，`width/height` 是绘制参考尺寸（画布 CSS 像素或语义合成像素），用于把 `element.size` 和点位一起投影到接收端画面。HTTP 字段和校验不变。旧开发版共享端传的是采集像素，接收端无法从编码视频反推比例；笔宽联调须更新两端并重新开启标注以创建新 epoch。

`control.action`：

| action | 字段 | 权限 | 是否占 revision |
| --- | --- | --- | --- |
| `permissions` | `participantsAllowed:boolean` | owner | 是，`permissionVersion + 1` |
| `pause` | `reason:"minimized"\|"unavailable"\|"presentation-failed"` | owner | 是 |
| `resume` | — | owner | 是 |
| `close` | `reason` | 目标仅 owner；服务端撤销旧主持人例外前仍接受非 owner 主持人的 `reason:"host"` | 是，终态 |
| `presented` | `revision:number` | owner | 否；只表示共享端已呈现，不代表远端视频已到达 |

`control` 按 `(sessionId, requestId)` 幂等：同载荷重放返回当前快照，载荷不同返回 409 `idempotency_conflict`。`presented` 不占 revision、不写回执，可以重复发送。

请求体 JSON 拒绝未知字段。

## 类型

```ts
type SourceKey = { schemaVersion: 1; meetingId: string; sourceId: string; sourceEpoch: string };

type Element = {
  id: string; color: string; size: number;
  authorUserId: string; authorSessionId: string; createdRevision: number; // 服务端填入
} & (
  | { type: "stroke"; highlight: boolean; points: number[] }   // 比例坐标 [0,1]，偶数个，2..256 点
  | { type: "shape"; kind: "arrow" | "rectangle" | "ellipse"; x1: number; y1: number; x2: number; y2: number }
);

// 客户端提交：add 的 element 不得带 author*/createdRevision；undo 只带 targetOpId
type Operation =
  | { type: "add"; element: Omit<Element, "authorUserId" | "authorSessionId" | "createdRevision"> }
  | { type: "delete"; elementIds: string[] }
  | { type: "undo"; targetOpId: string }   // 只能撤销本人 undo 栈顶
  | { type: "clear" };                     // 仅 owner

type UndoEntry = { opId: string; revision: number; addedIds: string[]; deletedElements: Element[] };

type Payload =                              // 服务端展开后的事件内容
  | { type: "add"; element: Element }
  | { type: "delete"; elementIds: string[]; deletedElements: Element[] }
  | { type: "undo"; targetOpId: string; removeIds: string[]; restoreElements: Element[] }
  | { type: "clear" }
  | { type: "permissions"; permissionVersion: number; participantsAllowed: boolean }
  | { type: "pause"; reason: "minimized" | "unavailable" | "presentation-failed" }
  | { type: "resume" }
  | { type: "close"; reason: "owner" | "host" | "resized" | "share-stopped" | "owner-left" | "lease-expired" | "meeting-ended" };

type Event = SourceKey & {
  revision: number; actorUserId: string; actorSessionId: string; opId: string; payload: Payload;
};

type Snapshot = SourceKey & {
  revision: number; permissionVersion: number; participantsAllowed: boolean;
  status: "active" | "paused" | "closed"; clearRevision: number; presentedRevision: number;
  ownerUserId: string; ownerSessionId: string; kind: "screen" | "window"; width: number; height: number;
  elements: Element[];
  myUndo: UndoEntry[];    // 只返回调用者本人的 undo 栈
  myActorSeq: number;     // 服务端已接受的调用者 session 在本 epoch 内的最大 actorSeq；尚无则为 0
};
```

与先前草案的差异：快照只返回 `myUndo`（本人的 undo 栈）而非全部作者；快照新增必填 `myActorSeq`；`presented` 并入 `control`；创建请求用 `width/height` 平铺字段；作者同时包含 `authorUserId` 与 `authorSessionId`；所有请求带 `sessionId`。

服务端维护任务产生的事件（lease 过期、会议结束、owner 离会）使用 `actorSessionId:"system"`；客户端 session 不会等于该值。

## 规则

- `actorSeq`：每个参会 session 在每个 epoch 内从 1 开始，严格连续；重试同一 opId 必须使用同一 actorSeq 和相同载荷。下一次提交使用 `myActorSeq + 1`。客户端每次拿到快照都以 `myActorSeq` 为准，因此渲染进程重载后，同一参会 session 回到同一 epoch 时能接着编号，不会一直收到 `sequence_gap`。
- `permissionVersion`：提交时带客户端已知值；过期返回 `permission_changed`，刷新快照后重试。
- 同一 `(meetingId, sourceId)` 同时只有一个未关闭 epoch；实际宽高变化时 Desktop 以 `close{reason:"resized"}` 关闭，再创建新 source（新 `sourceId` 或同一 `sourceId` 均可，服务端生成新 epoch）。
- 参会者只能删除／撤销自己的元素；owner 才能 clear。Desktop 已移除主持人发起关闭的路径，仍兼容读取旧的 `endedReason:"host"`。禁止旧客户端强制关闭须由服务端撤权。
- 参会者离会后笔迹保留，但该 session 不能再写。
- 关闭后 1 小时数据删除；不提供会后访问。

## 字段校验规则

Desktop 运行时校验已按下表实现（`packages/types/src/meeting-annotation.ts`）。服务端必须执行相同规则，否则同一请求会在一端通过、另一端被拒。

绘制相关上限取三个共享端呈现链路中最严的一档（Windows native 语义标注层，整个场景须装进一条 64 KiB 消息）。服务端接受的任何操作，每个共享端都必须画得出来；否则一名参会者提交一笔共享端画不出的笔迹，就会让所有人的标注停止，而已接受的操作又不能回滚。

| 字段 | 规则 |
| --- | --- |
| 所有对象 | 拒绝未知字段 |
| `schemaVersion` | 等于 1 |
| ID 类（`meetingId`、`sourceEpoch`、`sessionId`、`opId`、`requestId`、`targetOpId`、`authorUserId` 等） | 1..128 个 UTF-16 单元（与 JS `String.length` 一致，服务端按同样方式计数） |
| `sourceId`、通知 `resourceId` | `^[A-Za-z0-9_-]{1,64}$`（出现在 URL 路径中；白板 ID 为服务端生成的 UUID，同样满足） |
| 元素 `id`，以及 `delete.elementIds`、`undo.removeIds`、undo 条目 `addedIds` 中的 ID | `^[A-Za-z0-9_-]{1,64}$` |
| 比例坐标（`points`、`x1..y2`） | 有限数，[0, 1] |
| `points` | 偶数长度，4..512 个数，即 2..256 点 |
| `color` | 仅限 `#ef4444`、`#facc15`、`#22c55e`、`#3b82f6`、`#a855f7`（小写，精确匹配） |
| `size` | 整数 1..32 |
| `kind`（shape） | `arrow` \| `rectangle` \| `ellipse` |
| `delete.elementIds` | 1..128 个 |
| `revision`、`actorSeq`、`permissionVersion` | 正安全整数（≤ 2^53-1，超出时服务端返回 400）；快照中的 `revision`、`clearRevision`、`presentedRevision` 与 `control.presented.revision` 可为 0 |
| `width`、`height` | 整数 1..16384 |
| 提交请求 | `JSON.stringify` 后 UTF-8 ≤ 64 KiB |
| 事件分页 | revision 严格连续；非空时 `throughRevision` 等于最后一条 |
| 快照 | 元素 ID 不重复，≤ 128 个；场景总点数 ≤ 2048 |

**场景预算（服务端在 add 和 undo 恢复时执行）：** 一个 source 当前保留的元素不超过 128 个，场景总点数不超过 2048（笔迹按点数计，形状按 2 点计）。超出时拒绝该 add，返回 413 `meeting_collab_scene_full`，不写入、不分配 revision。undo 恢复元素若会超出预算，同样以该错误拒绝。Desktop 收到后提示“标注已满，请让共享者清空”，不重试。

**坐标精度：** Desktop 在提交前把坐标量化为 4 位小数。服务端不校验小数位数，按原值存储和返回即可。

客户端可提交的 `close.reason`：`owner`、`host`、`resized`、`share-stopped`。`owner-left`、`lease-expired`、`meeting-ended` 只出现在服务端事件中。

`sourceId` 采用服务端计划 S1.4 的规则；Desktop 生成 sourceId 时使用 `crypto.randomUUID()`，天然满足。

## 限额

| 项 | 值 |
| --- | --- |
| 请求体 | 64 KiB |
| 每笔点数 | 256 |
| 每来源元素 | 128 |
| 每来源场景总点数 | 2048（形状计 2 点） |
| 每次删除 ID | 128 |
| 每 epoch 每 session 每秒提交 | 20（operations 与 control 共用；超出返回 429 `meeting_collab_rate_limited`，`Retry-After: 1`） |
| 每作者 undo 栈 | 80（超出丢弃最旧） |
| 快照 | 8 MiB |
| 事件日志 | 最近 10000 条；更早返回 `snapshot_required` |

## 错误

| HTTP / code | Desktop 动作 |
| --- | --- |
| 401 | 停止输入，走现有登录恢复 |
| 403 `meeting_session_invalid` | 停止输入，等待重新入会 |
| 403 `forbidden` | 提示无权限，不重试 |
| 404 / 410 `meeting_closed` | 关闭本地来源会话 |
| 409 `idempotency_conflict` | 同 opId 载荷不同，客户端缺陷，记录并放弃 |
| 409 `sequence_gap` | 刷新快照，从快照的 `myActorSeq + 1` 继续编号；本次操作被拒绝 |
| 409 `permission_changed` | 刷新快照 |
| 409 `snapshot_required` | 重取快照 |
| 409 `meeting_changed` | 状态冲突（如来源已暂停），刷新快照 |
| 413 `meeting_collab_scene_full` | 场景预算已满，拒绝该操作，提示“标注已满，请让共享者清空” |
| 413 `meeting_collab_too_large` | 请求体超过 64 KiB 或快照会超过 8 MiB；客户端缺陷，拒绝该操作，不拆分 |
| 429 `meeting_collab_rate_limited` | 按指数退避重试，`Retry-After` 作为下限（服务端固定返回 1 秒） |
| 503 `meeting_collab_disabled` | 隐藏协作入口 |
| 5xx / 超时 | 结果未知，用相同 opId 与 actorSeq 重试 |

## 交接证据

服务端完成 S1 后回填：提交 hash、迁移文件名、`go test` 与 MySQL 集成测试结果。完成 S2 后回填：IM 实测报告路径与最终的合并窗口、轮询间隔。未回填前 Desktop Task 3 视为阻塞。
