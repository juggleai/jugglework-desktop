# 屏幕／窗口多人实时标注 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让有效参会者在指定屏幕／窗口共享源上共同标注，权限、撤销和恢复不会破坏他人或其他来源内容。

**Architecture:** 服务端维护权威来源会话、操作序列和快照；Desktop纯协作内核处理连续事件。共享者通过已有标注层／compositor将正式场景带进同一视频，参会端只提供输入和有限临时预览。

**Tech Stack:** TypeScript、React、现有Konva/annotation model、Electron typed IPC、JuggleIM通知、ZEGO媒体；不新增CRDT/ZIM依赖。

## Global Constraints

- 设计基线：`docs/superpowers/specs/2026-11-26-meeting-collaborative-annotation-design.md`；server契约为同目录 `2026-11-26-meeting-annotation-server-contract.md`。
- 本计划是待执行任务；不能依据测试替身声称真实服务／真人／ZEGO已验收。
- Excalidraw共同编辑、图片协作、会后访问、共享者无损接管不在范围。
- 默认关闭，现有平台原生门禁不放宽；不新增捕获、发布、合成器，不向网络发送系统句柄或窗口标题。
- 每任务先写失败测试并观察失败，再最小实现，再回归；提交仅在人明确要求时执行，要求提交则commit后push并检查OpenSpec。
- 不自动启动／重启应用，不扩大工作区或搜索整个home；服务端为 `jugglework-server`，Task 3 是对其 S0–S2 交付的依赖门槛。

## 文件与接口地图

- 新增 `packages/types/src/meeting-annotation.ts`：协议、exact runtime校验；`packages/types/test/meeting-annotation.test.ts`：契约向量；修改package exports增加`./meeting-annotation`。
- 新增 `apps/app/src/react-app/domains/meeting/collaboration/{reducer,transport,session,presentation,geometry}.ts` 及 `annotation-stage.tsx`：每文件单一职责。
- 新增 `apps/app/tests/meeting-collaboration-{reducer,transport,session,presentation,geometry,stage}.test.ts`。
- 修改 `meeting/{store,im-adapter,meeting-room,use-meeting-annotation}.ts`（room为`.tsx`）接入，不把网络逻辑展开在store。
- 修改 `domains/annotation/annotation-canvas.tsx` 前先按实际导出核对；屏幕／macOS canvas接收权威场景与发操作；Windows修改 `meeting-semantic-annotation-{controller,session}.ts` 接入同一接口，现有native协议不承载网络。
- `apps/desktop/electron/{meeting-annotation,meeting-semantic-annotation}.mjs` 只增加受信外部scene适配，不接受网络传来的native target身份。

接口命名在Task 1冻结，后续不得另造近义版本：

```ts
type SourceKey = { schemaVersion: 1; meetingId: string; sourceId: string; sourceEpoch: string };
// 协议类型名称以 Task 1 Interfaces 为准（Annotation* 前缀）。
// 所有函数接收已运行时验证的对象；网络入口仍必须验证。
// reducer: createCollabState(snapshot, selfSessionId), applyCollabEvent(state,event)
// transport: 所有请求带当前参会 sessionId；submit(key,request), control(key,request), snapshot(key), events(key,after), renewLease(key), dispose()
// session: open(key), submit(operation), receiveNotice(notice), close()
// presentation: apply(key,revision,scene), clear(key), dispose()
// geometry: videoContentRect(container,videoSize), normalizeVideoPoint(point,rect)
```

测试命令中 `bun`、`node`、`corepack` 使用仓库Node24与已验证工具；当前机可将 `$HOME/.jugglework-source-dev/tools/{node-v24.22.3-darwin-arm64/bin,bunbin}` 加PATH，仅路径配置，不读取凭据。

## Task 1: 冻结可执行契约与测试向量

**Files:** 创建 `packages/types/src/meeting-annotation.ts`、`packages/types/test/meeting-annotation.test.ts`；修改 `packages/types/package.json` exports 与 `packages/types/tsup.config.ts` entry。

字段以 `docs/superpowers/specs/2026-11-26-meeting-annotation-server-contract.md` 为准，用 zod（包内已依赖，参考 `src/reviews.ts`）。所有 object 用 `.strict()`，拒绝未知字段。

**Interfaces（产出）：**

```ts
export const MEETING_ANNOTATION_SCHEMA_VERSION = 1 as const
export const MEETING_ANNOTATION_LIMITS = {
  requestBytes: 64 * 1024, pointsPerStroke: 2048, elementsPerSource: 1000,
  undoPerActor: 80, eventsPageMax: 256, idMax: 128,
} as const
export const MEETING_COLLAB_NOTICE_NAME = "jw:meeting-collab" as const

// 类型均由 schema 推导（z.infer），名称固定：
export type AnnotationSourceKey      // {schemaVersion, meetingId, sourceId, sourceEpoch}
export type AnnotationElement        // 带 authorUserId/authorSessionId/createdRevision
export type AnnotationElementDraft   // 客户端 add 用，不带作者与 revision
export type AnnotationOperation      // add | delete | undo | clear
export type AnnotationSubmitRequest  // {sessionId, opId, actorSeq, permissionVersion, operation}
export type AnnotationControlRequest // permissions | pause | resume | close | presented，均带 sessionId、requestId
export type AnnotationPayload        // 服务端展开后的事件内容（含 permissions/pause/resume/close）
export type AnnotationEvent
export type AnnotationUndoEntry
export type AnnotationSnapshot       // 含 myUndo、myActorSeq、presentedRevision、owner*、kind、width、height
export type AnnotationEventsPage     // {events, throughRevision, hasMore}
export type MeetingCollabNotice

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string }
export function parseAnnotationSubmitRequest(value: unknown): ParseResult<AnnotationSubmitRequest>
export function parseAnnotationControlRequest(value: unknown): ParseResult<AnnotationControlRequest>
export function parseAnnotationEvent(value: unknown): ParseResult<AnnotationEvent>
export function parseAnnotationEventsPage(value: unknown): ParseResult<AnnotationEventsPage>
export function parseAnnotationSnapshot(value: unknown): ParseResult<AnnotationSnapshot>
export function parseMeetingCollabNotice(value: unknown): ParseResult<MeetingCollabNotice>
```

parse 函数用 `safeParse`，`reason` 只取首个 issue 的 path 与 code，不回显输入值。提交请求额外检查 `JSON.stringify` 后的 UTF-8 字节数 ≤ 64KiB（用 `TextEncoder`）。`AnnotationEventsPage` 额外检查 events 的 revision 严格连续递增，且 `throughRevision` 等于最后一条（空列表时不检查后者）。`AnnotationSnapshot` 额外检查 elements 的 ID 不重复、数量 ≤ 1000。

几何规则：比例坐标在 [0,1]，有限数；stroke 的 `points` 为偶数长度，2..4096 个数（即 1..2048 点）；`color` 匹配 `^#[0-9a-fA-F]{6}$`；`size` 为 (0, 64] 的有限数；ID 为 1..128 字符；revision、actorSeq、permissionVersion 为正安全整数（snapshot 的 revision、clearRevision、presentedRevision 可为 0）。

- [ ] **Step 1: 写失败测试**（`node:test` + `node:assert/strict`，与包内现有测试一致，直接从 `../src/meeting-annotation.ts` 导入）

```ts
import assert from "node:assert/strict"
import test from "node:test"
import {
  parseAnnotationSubmitRequest, parseAnnotationEvent, parseAnnotationEventsPage,
  parseAnnotationSnapshot, parseMeetingCollabNotice, parseAnnotationControlRequest,
} from "../src/meeting-annotation.ts"

const stroke = (overrides: Record<string, unknown> = {}) => ({
  id: "s1", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2], ...overrides,
})
const submit = (operation: unknown, overrides: Record<string, unknown> = {}) => ({
  sessionId: "sess-a", opId: "op-1", actorSeq: 1, permissionVersion: 1, operation, ...overrides,
})
const key = { schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" }
const authored = (overrides: Record<string, unknown> = {}) => ({
  ...stroke(), authorUserId: "ua", authorSessionId: "sess-a", createdRevision: 1, ...overrides,
})

test("accepts every operation kind a client may submit", () => {
  for (const operation of [
    { type: "add", element: stroke() },
    { type: "add", element: { id: "r1", type: "shape", kind: "rectangle", color: "#3b82f6", size: 4, x1: 0, y1: 0, x2: 1, y2: 1 } },
    { type: "delete", elementIds: ["s1"] },
    { type: "undo", targetOpId: "op-0" },
    { type: "clear" },
  ]) assert.equal(parseAnnotationSubmitRequest(submit(operation)).ok, true, JSON.stringify(operation))
})

test("a client cannot claim authorship or a revision", () => {
  for (const field of ["authorUserId", "authorSessionId", "createdRevision"])
    assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element: stroke({ [field]: "x" }) })).ok, false, field)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "undo", targetOpId: "op-0", removeIds: ["s1"] })).ok, false)
})

test("rejects unsafe geometry", () => {
  for (const element of [
    stroke({ points: [0.1, Number.NaN, 0.2, 0.2] }),
    stroke({ points: [0.1, 1.1, 0.2, 0.2] }),
    stroke({ points: [0.1, 0.1, 0.2] }),
    stroke({ points: new Array(4098).fill(0.5) }),
    stroke({ color: "red" }),
    stroke({ size: 0 }),
  ]) assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element })).ok, false)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "add", element: stroke({ points: new Array(4096).fill(0.5) }) })).ok, true)
})

test("rejects unknown fields, bad versions and oversized requests", () => {
  assert.equal(parseAnnotationSubmitRequest({ ...submit({ type: "clear" }), extra: 1 }).ok, false)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "clear" }, { actorSeq: 0 })).ok, false)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "clear" }, { opId: "x".repeat(129) })).ok, false)
  const ids = Array.from({ length: 6000 }, (_, i) => `element-${i}`)
  assert.equal(parseAnnotationSubmitRequest(submit({ type: "delete", elementIds: ids })).ok, false)
})

test("parses server events including system lifecycle events", () => {
  const event = { ...key, revision: 3, actorUserId: "ua", actorSessionId: "sess-a", opId: "op-1", payload: { type: "add", element: authored() } }
  assert.equal(parseAnnotationEvent(event).ok, true)
  const closed = { ...key, revision: 4, actorUserId: "system", actorSessionId: "system", opId: "sys-1", payload: { type: "close", reason: "lease-expired" } }
  assert.equal(parseAnnotationEvent(closed).ok, true)
  assert.equal(parseAnnotationEvent({ ...event, schemaVersion: 2 }).ok, false)
  assert.equal(parseAnnotationEvent({ ...event, payload: { type: "delete", elementIds: ["s1"] } }).ok, false) // 缺 deletedElements
})

test("event pages must be contiguous", () => {
  const ev = (revision: number) => ({ ...key, revision, actorUserId: "ua", actorSessionId: "sess-a", opId: `op-${revision}`, payload: { type: "clear" } })
  assert.equal(parseAnnotationEventsPage({ events: [ev(5), ev(6)], throughRevision: 6, hasMore: false }).ok, true)
  assert.equal(parseAnnotationEventsPage({ events: [ev(5), ev(7)], throughRevision: 7, hasMore: false }).ok, false)
  assert.equal(parseAnnotationEventsPage({ events: [ev(5)], throughRevision: 9, hasMore: false }).ok, false)
})

test("snapshots reject duplicate element ids", () => {
  const snapshot = {
    ...key, revision: 2, permissionVersion: 1, participantsAllowed: false, status: "active",
    clearRevision: 0, presentedRevision: 0, ownerUserId: "ua", ownerSessionId: "sess-a",
    kind: "window", width: 1280, height: 720, elements: [authored()], myUndo: [], myActorSeq: 0,
  }
  assert.equal(parseAnnotationSnapshot(snapshot).ok, true)
  assert.equal(parseAnnotationSnapshot({ ...snapshot, elements: [authored(), authored()] }).ok, false)
})

test("control requests and collaboration notices", () => {
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "permissions", participantsAllowed: true }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "presented", revision: 3 }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "close", reason: "host" }).ok, true)
  assert.equal(parseAnnotationControlRequest({ sessionId: "s", requestId: "r", action: "close", reason: "lease-expired" }).ok, false)
  assert.equal(parseMeetingCollabNotice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", epoch: "ep1", revision: 4 }).ok, true)
  assert.equal(parseMeetingCollabNotice({ schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", revision: 4, elements: [] }).ok, false)
})
```

- [ ] **Step 2:** `cd packages/types && node --test test/meeting-annotation.test.ts`，预期因模块不存在失败。
- [ ] **Step 3:** 实现 schema 与 parse 函数。客户端可提交的 `close.reason` 仅 `owner | host | resized | share-stopped`；事件中的 `close.reason` 额外允许 `owner-left | lease-expired | meeting-ended`。
- [ ] **Step 4:** 运行同命令通过；`cd packages/types && node --test test/*.test.ts` 全部通过（不经 `pnpm build`，避免改动 dist）；`corepack pnpm@12.21.0 --dir packages/types exec tsc -p tsconfig.json --noEmit` 通过。
- [ ] **Step 5:** 增加 package exports `./meeting-annotation`（types/development 指向 src，default 指向 `./dist/meeting-annotation.js`）与 tsup entry；`corepack pnpm@12.21.0 --dir apps/app exec tsc -p tsconfig.json --noEmit` 通过。
- [ ] **Step 6:** 逐字段对照契约文件，差异先改契约并记录。本任务完成不表示后端存在。

## Task 2: 多作者纯reducer

**Files:** 新增 `apps/app/src/react-app/domains/meeting/collaboration/reducer.ts` 与 `apps/app/tests/meeting-collaboration-reducer.test.ts`。

reducer 只应用服务端已展开的事件，不自己计算撤销、不判断权限。客户端只持有本人的 undo 栈（快照中的 `myUndo`），由本人事件维护。

**Interfaces：**

```ts
import type { AnnotationEvent, AnnotationSnapshot, AnnotationElement, AnnotationUndoEntry, AnnotationSourceKey } from "@jugglework/types/meeting-annotation"

export type CollabState = {
  key: AnnotationSourceKey
  revision: number
  status: "active" | "paused" | "closed"
  permissionVersion: number
  participantsAllowed: boolean
  clearRevision: number
  elements: readonly AnnotationElement[]   // 插入顺序
  myUndo: readonly AnnotationUndoEntry[]   // 本人 undo 栈
  selfSessionId: string
}
export type ApplyResult = { kind: "applied" | "duplicate" | "gap" | "wrong-source" | "closed"; state: CollabState }

export function createCollabState(snapshot: AnnotationSnapshot, selfSessionId: string): CollabState
export function applyCollabEvent(state: CollabState, event: AnnotationEvent): ApplyResult
export function canUndo(state: CollabState): boolean
```

- [ ] **Step 1: 写失败测试**（Bun，参考 `apps/app/tests/annotation-model.test.ts` 的导入方式）。fixture 一律经 Task 1 的 `parseAnnotationEvent` / `parseAnnotationSnapshot` 校验后再使用，校验失败时测试直接失败。必须覆盖：
  - A add → B add → A undo(展开为 `removeIds:[a]`) → 只剩 b。
  - revision 跳号返回 `gap` 且状态不变；revision ≤ 当前返回 `duplicate` 且状态不变。
  - key 任一字段不同返回 `wrong-source`。
  - `delete` 移除元素；随后的 `undo` 用 `restoreElements` 恢复原 ID 与原作者；顺序位置追加到末尾。
  - `clear` 清空 elements 与 `myUndo`，并设置 `clearRevision`。
  - 本人 add/delete 事件压入 `myUndo`（`addedIds` / `deletedElements`）；本人 undo 事件弹出栈顶；他人事件不影响 `myUndo`；栈超过 80 丢弃最旧。
  - `permissions` 更新 `permissionVersion` 与 `participantsAllowed`；`pause`/`resume` 切换 status；`close` 置 closed，之后任何事件返回 `closed`。
  - 输入 state 与 event 不被修改（`Object.freeze` 深冻结 fixture 后调用）。
- [ ] **Step 2:** `bun --conditions=development test --isolate apps/app/tests/meeting-collaboration-reducer.test.ts`，预期失败。
- [ ] **Step 3:** 实现。元素用数组保存，删除时按 ID 过滤；事件 payload 中引用不存在的 ID 时视为服务端与本地不一致，返回 `gap`（触发重取快照），不静默忽略。
- [ ] **Step 4:** 运行通过；`bun --conditions=development test --isolate apps/app/tests/annotation-model.test.ts` 回归通过；app typecheck 通过。

## Task 3: 服务端实现与通道证明（联调阻断门）

**Files:** 服务端仓库 `jugglework-server`：`openspec/changes/add-meeting-collaboration/` 与 `docs/meeting-collaboration/implementation-plan.md`。本 Desktop 计划不直接修改服务端代码，由服务端工作区按其计划执行。

**Interfaces:** Task1 exact schema 与 `2026-11-26-meeting-annotation-server-contract.md` 中 capabilities/source/snapshot/events/operations/control/lease 语义，以及 `jw:meeting-collab` 通知。

- [ ] 服务端完成 S0、S1，回填提交 hash、迁移文件名、`go test ./...` 与 MySQL 集成测试结果。
- [ ] 服务端完成 S2 IM 实测，回填报告路径与最终合并窗口、轮询间隔；Desktop 据此调整 Task 4 常量。
- [ ] 对照服务端实际路由与错误码复核 Task1 schema；有差异先改契约文件并同步服务端设计。
- [ ] 回填前 Task4–6 只用严格测试替身，不能宣称已联调。
- [ ] 只有真实服务契约测试通过才允许Task7接真实入口。Task4–6可用严格测试替身并行开发，但不能宣称联调完成。

## Task 4: Transport与恢复状态机

**Files:** `collaboration/{transport,session,notices}.ts`；测试 `meeting-collaboration-{transport,session,notices}.test.ts`。唤醒订阅放在 `collaboration/notices.ts`（`subscribeMeetingCollabNotices(chatroomId, meetingId, receive)`），不改 `im-adapter.ts`：现有 `meeting-runtime.test.mjs` 把 `im-adapter.ts` 转译成 data URL 模块加载，无法解析包导入。不复用设备状态解析器接受笔迹。

**状态（已完成）：** transport 8 个测试、session 21 个测试、notices 2 个测试全部通过，变异检查均被捕获。快照新增 `myActorSeq`，session 每次用快照后都以它为准，`sequence_gap` 不再归零。session 还提供 `onApply(revision)` 回调，按顺序报告到达的每个 revision。

**Interfaces:** transport `submit/control/snapshot/events/renewLease/dispose`，所有请求带当前参会 `sessionId`，`presented` 走 `control`；session `open/submit/receiveNotice/close`；构造注入transport、clock、onState、presentation，不读取全局焦点。IM 订阅只接受 `parseMeetingCollabNotice` 通过且 `meetingId` 与当前会议一致的 `jw:meeting-collab` 消息。

- [ ] 编写失败测试：snapshot revision10，乱序通知12/11，分页取11/12，只应用一次；超时后的相同opId返回同结果；close后迟到请求不改变新session；`actorSessionId:"system"` 的 close 事件使 session 进入 closed。

```ts
test("waits for continuous replay before enabling input", async () => {
  const h = recoveryHarness({ snapshotRevision: 10, pages: [[event(11)], [event(12)]] });
  await h.session.open(key);
  await h.session.receiveNotice({ schemaVersion: 1, kind: "annotation", meetingId: key.meetingId, resourceId: key.sourceId, epoch: key.sourceEpoch, revision: 12 });
  expect(h.state.revision).toBe(12);
  expect(h.appliedRevisions).toEqual([10, 11, 12]);
});
```

测试harness实现确定性deferred promises和fake clock，不使用真实网络或任意sleep。
- [ ] Run `bun --conditions=development test apps/app/tests/meeting-collaboration-{transport,session}.test.ts`观察失败。
- [ ] 实现meetingRequest封装、响应Task1校验、每2秒追赶、通知合并、AbortController、generation取消、409快照重取、401/403停写、429退避、opId结果未知恢复。默认disabled，只有capability+snapshot+permission+presentation就绪才ready。
- [ ] 测试组织切换、来源切换、超大响应、分页缺口、日志压缩、lease失败、永久close、权限版本变化、dispose计时器／监听清理；运行通过。

## Task 5: 共享者唯一场景呈现

**Files:** `collaboration/presentation.ts`、presentation tests；修改现有annotation canvas与semantic controller/session，desktop controllers和对应测试。

**Interfaces:** `apply(key:AnnotationSourceKey,revision:number,scene:readonly AnnotationElement[]):Promise<{ok:boolean}>`、`clear(key)`、`dispose()`。本地输入转换为 `AnnotationOperation` 送session；工具栏撤销状态取 reducer 的 `canUndo`（即本人 `myUndo`）。

- [ ] 先写失败测试：native ACK迟到不得确认新epoch；服务端接受后native失败不回滚reducer、不停媒体；A undo不能调用旧全scene history；media start/publish计数保持1。
- [ ] Run `bun --conditions=development test apps/app/tests/meeting-collaboration-presentation.test.ts`和`node --test apps/desktop/electron/meeting-semantic-annotation.test.mjs`，记录新增断言失败。
- [ ] 将collab元素映射到已有本地scene，按source/revision串行/coalesce写入；Windows沿用native ACK后发布，legacy增加受信scene入口，主frame与会话校验不减弱。呈现状态失败送pause，不把已接受操作“撤销”。
- [ ] 测试整屏／macOS窗口／Windows semantic三适配器、resize清墨、minimize保留、权限关闭、helper退出、旧opened/generation、renderer销毁和backpressure；运行相关Node/Bun回归。

**进度（2026-11-26）：**

- 第 1 步已完成：开关和 capabilities 门禁。
  - `apps/desktop/electron/meeting-collab-dev.mjs`：开发开关 `JUGGLEWORK_MEETING_COLLAB_ANNOTATION=1`，只在未打包构建生效，经 `meetingConfigGet.collabAnnotation` 传给渲染进程。
  - `collaboration/gate.ts`：本地开关和服务端 `annotation-capabilities` 都开启才走协作。
  - transport 新增 `capabilities` 和 `createSource`；429 改为以 `Retry-After` 为下限的指数退避。
- `collaboration/presentation.ts` 已完成（14 个测试）：串行加合并写入、按 epoch 隔离 ACK、写入失败不回滚。整屏和 macOS 链路在第 3 步使用它。
- 第 2 步已完成：Windows semantic 链路。
  - `collaboration/semantic-authority.ts`（14 个测试）：本地输入转为操作，等待确认的笔画先乐观显示，橡皮擦只删本人元素，撤销目标取 `myUndo` 栈顶，只有共享者能清空。
  - `collaboration/semantic-binding.ts`：连接协作 session 状态与 semantic session，并维护 presented 的单调上报。
  - semantic session 新增可选参数 `authority`；不传时行为不变，原有 18 个测试不改。controller 新增可选参数 `collab`。
  - 决策 A：共享者等待确认的笔画也写入 native 已提交层，避免松手后笔迹消失。`presented` 只上报 native ACK 过的场景所依据的服务端 revision，等待中的笔画不计入。
  - 测试：`meeting-collaboration-semantic-controller.test.ts` 11 个，`meeting-semantic-annotation-session.test.ts` 新增 5 个。
- 第 3 步已完成：整屏和 macOS 窗口 canvas。
  - 3a 主进程（`meeting-annotation.mjs`）：
    - `meetingAnnotationCollabStart` 给当前 canvas 会话分配 `collabId`。
    - `meetingAnnotationCollabScene` 校验场景并转给 canvas，等 canvas 对同一 revision 发回 `collab-ack` 才返回成功；新场景使旧的未确认写入返回 `superseded`。
    - `collab-op` 只接受 canvas mainFrame 发来、格式合法的笔画和擦除。
    - 协作模式下工具栏撤销和清空改发主窗口，canvas 自报的历史被忽略；会话结束通知主窗口 `closed`。
    - router 总是把协作命令交给 legacy canvas。preload 和 `desktop-ipc` 类型同步更新。Node 新增 12 个测试。
  - 3b canvas 与主窗口：
    - `annotation/annotation-collab-view.ts`（6 个测试）：收到的场景、待定笔画和待定擦除的纯函数状态。
    - `annotation-canvas.tsx` 新增可选参数 `collab`：已提交笔迹只来自收到的场景，渲染后对新 revision 发送确认；完成的笔画和擦除上报后暂时保留显示，直到下一个场景到达；每笔最多 256 点。不传 `collab` 时行为不变。组件测试 6 个（`annotation-canvas-collab.test.tsx`，react-konva 替换为普通元素）。
    - `collaboration/canvas-binding.ts`（8 个测试）：复用 `semantic-authority.ts` 和 `presentation.ts`，只上报 canvas 确认过的场景所依据的服务端 revision，同一 revision 只报一次，`superseded` 不算失败，canvas 关闭时上报失败并停止。
- 第 4 步已完成：共享者生命周期接线。
  - `collaboration/sharer-source.ts`（11 个测试）：一个 source epoch 的共享者侧。
    - 创建 source 时 sourceId 和 requestId 固定，结果未知或 5xx 时原样重试，最多 3 次；明确失败不重试并释放 transport。
    - 每 5 秒续租；订阅 IM 通知；`presented` 单调、合并、同一 revision 只发一次。
    - pause 立即在本地禁止输入再通知服务端；resume 收到服务端确认后恢复输入。canvas 写入失败转为 `presentation-failed` 暂停，canvas 关闭不算暂停。
    - 本地 close 先发 `close{reason}` 再结束 session，不触发 `onEnded`；服务端关闭（如租约过期）触发一次 `onEnded`。
  - `collaboration/sharer-lifecycle.ts`（8 个测试）：门禁判断、按 generation 隔离（关闭后才返回的创建结果会被关闭且不生效）、再次 prepare 先关闭旧 epoch、canvas 无法进入协作时关闭 source 并退回本机标注。`openAnnotationWithCollab` 先建 source 再打开标注，打开失败关闭 source，只有 canvas 链路调用 `attachCanvas`。`collabCloseReason` 把标注退出原因映射为 close 原因（`resized`→`resized`，`target-closed`→`share-stopped`，其余为 `owner`）。
  - `collaboration/meeting-annotation-collab.ts`：应用级单例，`store.ts` 通过 `setMeetingAnnotationCollabHost` 提供会议上下文、共享尺寸和提示。放在 store 外面，使 `meeting-runtime.test.mjs` 只需替换一个 import。
  - `store.ts`：停止共享、共享 tile 消失、`dispose`（离会、清理）时以 `share-stopped` 关闭 source；Windows semantic 控制器通过 `semanticOptions()` 绑定 source，窗口最小化暂停、恢复后 resume；macOS 窗口共享的 `paused`/`resumed` 事件同样暂停和恢复。
  - `use-meeting-annotation.ts`：打开标注走 `openAnnotationWithCollab`；用户关闭标注以 `owner` 关闭；轮询发现标注退出时按退出原因关闭（打开过程中不判断退出）；卸载时关闭。
  - `zego-adapter.ts` 新增只读 `getShareShape()`（已发布共享的像素尺寸和 screen/window 类型）。`meetingAnnotationState` 类型补充已有字段 `selected`。
  - `meeting-runtime.test.mjs` 为 store 的源码级测试补了 `meetingAnnotationCollab` 替身，断言未改。
- 未覆盖：
  - Windows helper 仍未在真机编译，semantic 链路只经测试替身验证。
  - 窗口尺寸变化后的"新尺寸重开新 epoch"依赖用户重新打开标注（现有行为是尺寸变化退出标注），没有自动重开。

## Task 6: 参会者视频输入与三端笔迹竖切

**Files:** `collaboration/{geometry.ts,annotation-stage.tsx}`、geometry/stage tests；修改 `meeting-room.tsx`、`use-meeting-annotation.ts`与`store.ts`仅接生命周期和source选择。

**Interfaces:** `videoContentRect(container,videoSize)`返回真实内容rect；`normalizeVideoPoint(point,rect)`在黑边返回null；stage props为sourceKey/session/currentVideoSize，不能传系统窗口身份。

- [ ] 写失败测试：1600×900视频放入800×600区域时内容rect为`{x:0,y:75,width:800,height:450}`；黑边点拒绝，中心映射(0.5,0.5)。布局变化取消草稿；多tile操作只发所选source。

```ts
expect(videoContentRect({x:0,y:0,width:800,height:600}, {width:1600,height:900}))
  .toEqual({x:0,y:75,width:800,height:450});
expect(normalizeVideoPoint({x:400,y:30}, {x:0,y:75,width:800,height:450})).toBeNull();
```

- [ ] Run `bun --conditions=development test apps/app/tests/meeting-collaboration-{geometry,stage}.test.ts`确认失败。
- [ ] 实现pointer capture、比例坐标、布局取消、授权状态、提交中提示和本地短暂预览；正式场景不在接收端重画。先只开放pen和本人undo竖切，未实现工具按钮隐藏。
- [ ] 三个session测试替身同时连权威测试服务，A共享、B/C并发画，断言canonical scene一致且只有A调用presentation。真实Task3完成后，重复真实三设备测试并记录四阶段延迟，不能把替身结果冒充视频证据。

**进度（2026-11-27）：**

- 已完成（只经测试替身验证）：
  - `collaboration/geometry.ts`（4 个测试）：`videoContentRect` 与 `normalizeVideoPoint`，计划给出的 1600×900→800×600 向量通过，黑边点返回 null。
  - 共享契约新增 `annotationSourceSummarySchema`、`parseAnnotationSourceSummary`；transport 新增 `listSources`，丢弃格式错误、其他会议和已关闭的条目（transport 共 13 个测试）。
  - `collaboration/viewer-source.ts`（7 个测试）：参会者侧。只绑定共享者当前参会 session 拥有的 source，从不创建 source、续租或发 control；每 3 秒发现一次，IM 通知指向未知 epoch 时立即发现；换 epoch 时关闭旧 session；只有 `ready`、source `active` 且 `participantsAllowed` 时可写。
  - `collaboration/stage.ts`（8 个测试）：只有笔、红色、4 号的输入逻辑。黑边不能起笔，单击不算笔画，每笔最多 256 点，布局变化或失去写权限取消草稿；本地预览保留到服务端拒绝或共享者场景包含该笔画为止。
  - `collaboration/annotation-stage.tsx`（4 个组件测试）：远端共享 tile 上的绘制层和"标注"开关。会议未开启协作或共享者没有 source 时不渲染；没有写权限时开关禁用并提示原因；权限撤销时自动退出绘制；共享者 session 变化时重建 viewer。正式笔迹不在接收端重画，只来自视频。
  - `meeting-room.tsx`：远端共享 tile 挂载绘制层；共享者在协作 source 打开时多一个"允许他人标注/禁止他人标注"按钮（新 source 默认不允许）。`sharer-source` 新增 `setParticipantsAllowed`（1 个测试）。
  - `meeting-annotation-collab.ts` 新增 `meetingCollabEnabled`（每个会议 session 只判断一次门禁）和 `meetingCollabSession`。
  - `meeting-collaboration-three-sessions.test.ts` 加 `tests/helpers/fake-annotation-server.ts`（内存版权威服务，只实现 Desktop 用到的子集，IM 通知异步投递且不发给发送者）：A 共享，B/C 并发画、A 也画，三端 canonical scene 一致且只有 A 上报 presented；B 撤销本人笔画后三端再次一致；撤权后参会者写入被拒；关闭 source 后两个参会者都回到无 source 状态。变异检查（参会者忽略通知、忽略权限，共享者忽略通知、不上报 presented）均被拦截。
- 未完成：
  - 真实三设备测试和四阶段延迟记录：依赖 Task 3 联调。替身结果不能当视频或真实服务端证据。

## Task 7: 工具、控制与来源生命周期

**Files:** 复用前述collaboration tests；修改toolbar、store及screen picker来源登记，新增协作用户文案到现有i18n目录。

**Interfaces:** Task1全部operation；owner controls participantsAllowed/clear/close，host 只能 `close{reason:"host"}`；owner lease每5秒，15秒失效；`control{action:"presented"}` 只作应用确认。`actorSessionId:"system"` 的 close 事件按终态处理。

- [ ] 先测试普通人擦他人失败、clear后迟到add按revision保留、撤权旧permissionVersion拒绝、host close不停止媒体、owner session替换关闭旧source。
- [ ] 运行collaboration tests确认新增断言失败。
- [ ] 接通highlighter/shape/eraser/laser，限额／TTL；toolbar取本人history。共享成功且PUBLISHING就绪才登记source；stop/leave/end/resize关闭epoch，minimize pause，同尺寸可信restore resume。
- [ ] 验证临时laser不进快照／undo、不在重连复活；权限错误、429、source lease失效给可理解提示；unsupported旧客户端只看视频。运行全套定向回归与类型检查。

**进度（2026-11-27）：**

- 计划要求先写的测试已补（只经测试替身验证）：
  - clear 之后到达的 add 按 revision 保留（reducer）。
  - 参会者擦他人笔画被服务端拒绝、场景不变；参会者漏掉权限通知时，带旧 permissionVersion 的请求被拒、session 重新同步后下一次成功（三端测试，替身服务可模拟 IM 通知丢失）。
  - 主持人关闭：参会者和共享者都结束标注且拿到原因 `host`；共享者只收到一次结束，不动共享媒体。
  - owner session 替换关闭旧 source：第 4 步已在 `refresh`/`forceMeetingCleanup`→`dispose` 中以 `share-stopped` 关闭，参会者侧按新 owner session 重建 viewer（组件测试）。
- 工具：canvas 链路在协作模式下荧光笔、矩形、椭圆、箭头与笔一样上报为操作；激光只在本地显示，不上报、不进场景和历史（组件测试，含变异检查）。Windows semantic 链路沿用第 2 步的 authority，工具逻辑未改。
- 结束原因：reducer 记录 close 事件的 `closeReason`，session 以它作为结束原因（原来固定为 `source-closed`），且关闭只报告一次。`collaboration/end-reason.ts` 把原因转为中文提示；共享者和参会者都会看到。参会者的笔画被拒时也有提示。
- 参会者工具栏：绘制时显示 5 色选择和"撤销"。撤销目标取本人 `myUndo` 栈顶，没有可撤销操作或不可写时禁用（viewer-source 与组件测试，含变异检查）。
- 参会者工具：`stage.ts` 支持笔、荧光笔、矩形、椭圆、箭头、橡皮。形状按起止角提交，拖动不足 3 像素不提交；橡皮复用 `annotationElementHitTest`，只删除本人且实际划过的元素，不提交空删除；切换工具、布局变化或失去写权限取消进行中的输入。绘制层的本地预览能画形状和荧光笔。（stage 14 个测试、组件 7 个测试，含变异检查）
- 主持人结束他人标注：`viewer-source.hostClose()` 发送 `close{reason:"host"}`，权限由服务端判断，失败返回 false。会议主持人在别人的共享画面上看到"结束标注"按钮（即使参会者不可写也显示），失败有提示。三端测试覆盖：主持人关闭后参会者和共享者都结束、原因为 `host`；非主持人调用被拒、source 保持打开。测试替身服务新增 `hostSessionId`，只允许主持人以 `host` 原因关闭。
- 共享者清空沿用标注工具栏，协作模式下转为服务端 `clear`（canvas-binding 测试已覆盖）；共享者结束沿用"退出标注"。
- 未完成：
  - "共享成功且 PUBLISHING 就绪才登记 source"：目前在用户打开标注时才登记，`getShareShape` 只在共享已发布时返回尺寸，效果等价；未单独接 screen picker。
  - 同尺寸可信恢复后 resume 已接（macOS `resumed`、Windows `active`），但未在真机验证。
  - 文案直接写在代码里：仓库的会议模块没有 i18n 目录，沿用现有会议文案的写法。

## Task 8: 真机与发行门槛

**Files:** 新增实际日期的 `docs/superpowers/reports/meeting-collaborative-annotation-*.md`；只在有证据时更新OpenSpec tasks及现有closeout。

- [ ] 协议：`cd packages/types && node --test test/meeting-annotation.test.ts`；内核：`bun --conditions=development test --isolate apps/app/tests/meeting-collaboration-*.test.ts`。
- [ ] 媒体/平台：`node --test apps/app/tests/meeting-runtime.test.mjs apps/desktop/electron/meeting-annotation.test.mjs apps/desktop/electron/meeting-semantic-annotation.test.mjs apps/desktop/electron/meeting-screen-picker.test.mjs`。
- [ ] 类型：`corepack pnpm@12.21.0 --dir apps/app exec tsc -p tsconfig.json --noEmit`；`corepack pnpm@12.21.0 --dir apps/server exec tsc -p ../desktop/tsconfig.electron.json --noEmit`；`node apps/desktop/scripts/check-electron-bridge.mjs`。
- [ ] 三真实设备：一共享两绘制，Mac/Windows组合、弱网／重连／晚加入、重复投递、换源／resize／最小化／快速重开；检查共享者与远端笔迹只叠一次、无旧墨、black bars无操作。
- [ ] 真机硬件输入与既有closeout矩阵，1080p/近4K各三组基线对比，P95可见延迟≤1秒目标及远端帧率≥90%。未覆盖设备记BLOCKED，不能模拟成通过。
- [ ] 由真实签名包验证；协作门禁和现有单人功能回归均通过后，再单独评审默认开放。
- [ ] `npm exec --offline --yes --package=@fission-ai/openspec@1.4.0 -- openspec validate add-meeting-collaborative-annotation --strict --no-interactive`与`git diff --check`；仅记录实际运行结果。

## 审查与执行顺序

Task1→Task2；Task3可与Task2并行；Task4依赖1/2，Task5依赖2/4，Task6依赖4/5；真实接线依赖3；Task7依赖6；Task8依赖全部实现。每个任务独立审查功能与安全／生命周期，失败回到对应任务，不以放宽门禁通过。

当前可开始的是Task1/2的离线TDD；Task3依赖服务端工作区完成S0–S2。本计划不授权擅自访问历史路径、部署服务或提交推送。
