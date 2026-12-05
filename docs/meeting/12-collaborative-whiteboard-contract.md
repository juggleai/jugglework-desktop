# 多人协作白板：首期方案与跨端契约 v1

基线：Desktop `feat/whiteboard2@e16ec487e`、Server `feat/whiteboard2@fc72457`。本文件是两端并行开发共用的唯一契约来源；实现分别落在两个仓库，接口形状以此为准。

## 1. 首期范围（已确认）

**做：** 每个会议一块协作白板；任一有效参会者可打开编辑；文字、形状、线、箭头、自由绘制；锁定／解锁／关闭；断线与晚加入收敛；本地导出。

**不做：** 多板、图片／附件、协作光标、白板视频镜像、会后访问、跨会议复用。

由此产生的三个简化，必须写进两端实现：

1. **单板替代表、发现和选择。** `GET /whiteboards` 最多返回 1 块；`POST /whiteboards` 幂等语义由「会议内已有未关闭白板」决定，不再按 5 块额度计数。
2. **不发布视频轨。** 参会端各自本地渲染同一份元素；会议共享区不再承载协作白板画面。ZEGO `_screen` 推流、`canvas-mirror` 与共享选择器里的白板入口只在功能开关关闭时保留（旧路径、旧客户端）。开关打开时不启动 `captureStream`。
3. **不收文件。** capabilities 返回 `files:false`；客户端不调用文件接口，不启用图片工具。服务端已有文件接口保留但不在契约内，后续启用需重做锁内状态校验与冲突语义。

## 2. 身份、角色与四种退出

| 动作 | 谁 | 结果 |
| --- | --- | --- |
| 退出编辑（关自己的白板窗） | 任何人 | 只关本地，服务端状态不变，其他人继续 |
| 停止展示视频 | 任何人 | 与协作白板无关；开关关闭时才是「停止共享并关闭白板」的旧语义 |
| 锁定 `lock` / 解锁 `unlock` | 创建者或当前主持人 | 全员状态变化；锁定时仅这两类角色可写 |
| 关闭白板 `close` | 创建者或当前主持人 | 全员只读并提示已关闭，会议继续；维护任务随后删除数据 |
| 结束会议 | 主持人 | 白板数据删除；客户端关闭编辑器并提示导出 |

白板身份只认服务端 `boardId`（UUID）。本机 `whiteboardId` 仅作为本地草稿文件名，不得用于接口。

## 3. HTTP 契约

前缀 `/v1/meetings/:meetingId`，所有请求带参会 `sessionId`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/whiteboard-capabilities` | `{enabled, schemaVersions:[1], pollIntervalMs:2000, files:false, limits}` |
| POST | `/whiteboards` | `{sessionId, requestId}` → `WhiteboardView`；已有未关闭板时返回该板 |
| GET | `/whiteboards?sessionId=` | `{whiteboards:[WhiteboardView]}`，0 或 1 项 |
| GET | `/whiteboards/:boardId?sessionId=` | `WhiteboardView`（状态轮询用，轻量） |
| GET | `/whiteboards/:boardId/elements?sessionId=&after=&cursor=` | `ElementsPage` |
| POST | `/whiteboards/:boardId/elements` | `{sessionId, requestId, baseRevision, elements}` → `WriteResult` |
| POST | `/whiteboards/:boardId/control` | `{sessionId, action:"lock"\|"unlock"\|"close"}` → `WhiteboardView` |

```ts
type WhiteboardView = {
  id: string; schemaVersion: 1; meetingId: string;
  status: "active" | "locked" | "closed";
  revision: number; createdByUserId: string;
};

type ElementsPage = {
  elements: unknown[];       // Excalidraw 元素原样，含 isDeleted
  revision: number;          // 白板当前 revision，可能大于 throughRevision
  throughRevision: number;   // 本次扫描覆盖到（含）的 revision
  status: "active" | "locked" | "closed";
  hasMore: boolean;
  nextCursor: string | null; // hasMore 时必填，客户端原样回传
};

type WriteResult = {
  revision: number;                                  // 提交后白板 revision
  accepted: string[];                                // 元素 id
  rejected: { id: string; version: number; versionNonce: number }[];
};
```

### 3.1 读：游标与水位

- 首次拉取 `after=<已同步 revision>`，不带 `cursor`。服务端取 `through = 白板当前 revision`，返回 `updated_revision > after AND updated_revision <= through` 的元素，按 `(updated_revision, element_id)` 升序。
- 续页只带 `cursor`（服务端不透明，base64url(JSON `{r,k}`)），条件为 `(updated_revision > r) OR (updated_revision = r AND element_id > k)`，`through` 固定为首次请求的值。
- 每页最多 500 个元素或 2 MiB，**至少返回 1 个**（单元素 ≤256 KiB）。
- `hasMore=false` 时客户端把水位推进到 `throughRevision`；`hasMore=true` 时不得推进。
- **写回执里的 `revision` 与 IM 通知里的 `revision` 都不能当水位。** 只有完整拉完一轮才能推进，否则会跳过他人写入。
- 白板元数据与元素分开读取是允许的：`status` 每轮都重新取；`revision` 只用于展示，不参与分页推进。
- 翻页期间元素被改写会移到更高的 `updated_revision > through`，本轮跳过、下一轮取到，因此不会漏；已删除元素保留 tombstone（`isDeleted:true` 的完整元素），客户端按版本应用。

### 3.2 写：回执与冲突

- 一次最多 200 个元素、512 KiB，单元素 ≤256 KiB；每 session 10 次/秒。
- 事务顺序：行锁白板 → 查回执 → 校验状态与权限 → 逐元素比较版本 → 有接受则 `revision+1` 并将接受元素写入 `updated_revision` → 写回执 → 提交后发通知。
- 合并规则（两端必须一致）：新元素接受；`incoming.version > stored.version` 接受；版本相同则 `versionNonce` 更小者胜；版本与 nonce 都相同视为无变化（不写）。
- 全部被拒时 `revision` 不前进、不发通知。
- 同 `(sessionId, requestId)` 且载荷摘要相同 → 返回首次的 `WriteResult`（回执只存瘦结果，见 3.3）；载荷不同 → 409 `idempotency_conflict`。
- `baseRevision` 只作诊断，不参与判定。
- 客户端收到 `rejected` 后：丢弃该元素本地待确认编辑，下一次增量拉取会带来服务端版本（被拒版本对应的 `updated_revision` 要么 ≤ 水位已持有，要么 > 水位会被拉到）。不回写、不重试同一元素。

### 3.3 回执体积

`rejected` 只返回 `id`、`version`、`versionNonce`，不返回完整元素。回执表 `response_json` 因此恒为小对象，避免「一个过期批次 + 多个大元素」把 `MEDIUMTEXT` 回执写爆并回滚同批合法写入。

### 3.4 元素 ID 与比较规则

- 元素 ID：`^[A-Za-z0-9_-]{1,64}$`（Excalidraw nanoid 字母表），区分大小写。
- `requestId`、`boardId`：1..128 UTF-16 码元，区分大小写。
- 所有 ID 列必须使用 `utf8mb4_bin`。现有 `meeting_whiteboard_elements` 等表使用 `utf8mb4_unicode_ci`，会让 `A` 与 `a` 撞主键而 Go 侧当成两个元素，导致计数与字节数漂移。新增迁移 `2026120501.sql` 改列排序规则，同时更新 `docs/database-init.sql` 基线与迁移测试。

### 3.5 状态与通知

- `lock/unlock/close` 不推进元素 revision，但**必须发** `kind:"whiteboard"` 通知（`resourceId=boardId`，`revision` 不变），否则纯状态变化只有 2 秒轮询兜底。
- 通知只表示「有变化」。客户端按 `meetingId + resourceId` 过滤，忽略发送者、到达顺序和重复；收到就触发一次拉取，拉取单飞。

### 3.6 错误

| HTTP / code | 客户端动作 |
| --- | --- |
| 403 `meeting_session_invalid` | 停止同步，重新入会后续期 |
| 403 `forbidden` | 只读；提示无权限（锁定时非创建者/主持人） |
| 404 `not_found` | 关闭编辑器并提示白板不存在 |
| 410 `whiteboard_closed` | 关闭编辑器，提示「白板已关闭」 |
| 410 `meeting_closed` | 关闭编辑器，提示会议已结束并提示导出 |
| 409 `idempotency_conflict` | 客户端 bug，记录并停止该批次 |
| 413 `meeting_collab_too_large` | 拆分更小批次或提示元素过大 |
| 429 `meeting_collab_rate_limited` | 按 `Retry-After` 退避，保留待发送编辑 |
| 503 `meeting_collab_disabled` | 隐藏协作入口，回到旧共享白板路径 |

`410 whiteboard_closed` 是新增错误码（Server 目前对已关闭白板返回 `404 not_found` 或 `410 meeting_closed`，不一致）。

## 4. 客户端状态模型

三层，缺一不可：

1. **confirmed**：服务端已确认的元素表（`id → 元素`）+ `watermark`（已同步到的 revision）。
2. **pending**：已发出、未结算的批次（`requestId → {ids, elements}`）与按元素记录的本地最新版本。
3. **draft**：正在拖拽或文字输入中的元素，只在本机，不发出、不被远端覆盖，交互结束（`pointerup` / 退出编辑）后再进入 pending。

规则：

- 远端页应用前先与 pending/draft 合并：按第 3.2 节同一规则比较，本地更高则保留本地；远端更高则替换并清掉该元素 pending；正在 draft 的元素记录为 deferred，交互结束后再应用。
- 应用远端不得回传：`updateScene` 用 `CaptureUpdateAction.NEVER`（控制历史捕获，不抑制 `onChange`），因此需要显式抑制一次 `onChange`。
- 序列化必须用 `getSceneElementsIncludingDeleted()`（含 tombstone）。`serializeAsJSON(..., "local")` 会过滤删除标记，只能用于导出。
- 撤销是本地行为：远端应用不进历史，所以本地 undo 不会删掉别人的笔迹；本地 undo 产生的新版本正常上行。

## 5. 跨端验收门槛

服务端（先做，Desktop 可并行用假 transport）：

1. 501 个元素同处 revision 1 时两页拉完、不重不漏；2 MiB 字节截断同样不重不漏。
2. 翻页期间写入、删除、再写入，最终一轮收敛；完整同步后再拉一轮为空。
3. 同一请求重放返回同一瘦回执且不重复写、不重复通知；全拒时 revision 与通知都不变。
4. 回执体积恒定（拒绝 200 个 256 KiB 元素时回执仍 < 4 KiB）。
5. 仅大小写不同的两个元素 id 可独立读写，`element_count`/`total_bytes` 与数据库一致。
6. 锁定/解锁/关闭各发一次通知；关闭后读写返回 `whiteboard_closed`；会议结束后维护删除四表数据。
7. `boardsPerMeeting=1`：并发创建只剩一块板，重复创建返回同一块。

Desktop：

8. 三个参会者并发编辑不同元素、同一元素、删除与撤销后三端元素集合与层叠顺序一致。
9. 关闭 IM（只走 2 秒轮询）后晚加入、断线重连、丢通知都能收敛；通知重复或回放不产生额外写入。
10. 拖拽中或中文输入中被远端更新：本地手势不被打断，结束后收敛；迟到回执不清掉较新编辑。
11. 无笔迹期间锁定/关闭能在 2 秒内反映；创建者关窗、离会不影响其他人；旧客户端或开关关闭时原共享白板路径可用。
12. macOS/Windows 打包版：`file://` 下 iframe 加载、中文输入、字体离线可用、导出正常。
