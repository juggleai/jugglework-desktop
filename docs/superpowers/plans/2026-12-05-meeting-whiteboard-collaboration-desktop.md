# 多人协作白板 · Desktop 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在会议里提供一块本地渲染、HTTP 同步的单板协作白板：三人并发编辑、晚加入、断线恢复都收敛，且不依赖视频镜像。

**Architecture:** 沿用一期同源 iframe 承载 Excalidraw；新增与标注平行的 `whiteboard-collab/` 纯逻辑层（类型、合并、transport、同步会话、发送队列），不引用 Excalidraw。iframe 只负责「应用合并后的全场景」和「上报本地变更」，同步由服务端 HTTP 权威、IM 通知仅唤醒。

**Tech Stack:** TypeScript、React、zustand、zod、Excalidraw 0.18.1、bun test、Electron。

**契约来源：** `docs/meeting/12-collaborative-whiteboard-contract.md`（本仓库内）。基线：`feat/whiteboard2@e16ec487e`。

## Global Constraints

- 只有 `src/react-app/domains/meeting/whiteboard/` 可以 import `@excalidraw/excalidraw`（`tests/meeting-whiteboard-boundary.test.ts` 会拦截）。`whiteboard-collab/` 不得引用。
- 首期不做多板、图片、协作光标、视频镜像；开关关闭时保留一期共享白板路径。
- 元素序列化必须包含已删除元素（`getSceneElementsIncludingDeleted()`）；导出仍用 `serializeAsJSON(..., "local")`。
- 服务端返回的 `revision`（回执或通知）永远不能推进读取水位；只有完整分页拉完才能推进到 `throughRevision`。
- 所有网络失败都不阻塞编辑；失败只降低同步状态，不丢本地编辑。
- 契约字段、错误码、限额必须与契约文档一致。

**验证命令**（在 `apps/app` 下）：

```bash
bun test tests/<file>.test.ts          # 单文件
bun test tests/                        # 全量
pnpm --filter @jugglework/app typecheck
```

> 若本机没有 `bun`/`pnpm`，先按仓库既有方式安装；不要用 node 直接跑 bun 测试。

---

## 文件结构

- 新建 `packages/types/src/meeting-whiteboard.ts`：契约类型与 zod 解析（`whiteboardViewSchema`、`elementsPageSchema`、`writeResultSchema`、`capabilitiesSchema`）。
- 新建 `apps/app/src/react-app/domains/meeting/whiteboard-collab/elements.ts`：版本比较、页合并、差异收集（纯函数）。
- 新建 `.../whiteboard-collab/transport.ts`：HTTP 客户端，注入 `http` 便于测试。
- 新建 `.../whiteboard-collab/session.ts`：轮询 + 通知 + 水位 + 单飞 + 退避 + 发送队列编排。
- 修改 `.../meeting/whiteboard/meeting-whiteboard.tsx`：`applyScene` / `onElementsChange` / draft 保护 / 图片工具关闭。
- 修改 `.../meeting/whiteboard/whiteboard-page.tsx`：协作模式装配、握手、去除自动保存权威。
- 修改 `.../meeting/meeting-whiteboard-stage.tsx`：稳定 bridge + 就绪握手 + 协作模式不发布流。
- 修改 `.../meeting/store.ts`、`meeting-room.tsx`：能力发现、打开/关闭、状态 UI、会议结束。
- 测试：`apps/app/tests/meeting-whiteboard-collab-*.test.ts`，扩充 `meeting-whiteboard-scene.test.ts`、`meeting-whiteboard-stage.test.ts`。

---

### Task 1: 契约类型与解析

**Files:**
- Create: `packages/types/src/meeting-whiteboard.ts`
- Modify: `packages/types/package.json`、`packages/types/tsup.config.ts`
- Test: `apps/app/tests/meeting-whiteboard-contract.test.ts`

**Interfaces:**
- Produces: `parseWhiteboardCapabilities`、`parseWhiteboardView`、`parseWhiteboardElementsPage`、`parseWhiteboardWriteResult`，以及 `WhiteboardStatus`、`WhiteboardView` 等类型；子路径 `@jugglework/types/meeting-whiteboard`。

- [ ] **Step 1: 写失败测试**

```ts
import { expect, test } from "bun:test";
import { parseWhiteboardElementsPage, parseWhiteboardWriteResult } from "@jugglework/types/meeting-whiteboard";

test("page requires a cursor when hasMore", () => {
  const ok = parseWhiteboardElementsPage({
    elements: [], revision: 4, throughRevision: 4, status: "active", hasMore: false, nextCursor: null,
  });
  expect(ok.ok).toBe(true);
  const bad = parseWhiteboardElementsPage({
    elements: [], revision: 4, throughRevision: 4, status: "active", hasMore: true, nextCursor: null,
  });
  expect(bad.ok).toBe(false);
});

test("write result carries ids and versions, never bodies", () => {
  const r = parseWhiteboardWriteResult({ revision: 7, accepted: ["a"], rejected: [{ id: "b", version: 3, versionNonce: 9 }] });
  expect(r.ok && r.value.rejected[0].id).toBe("b");
  expect(parseWhiteboardWriteResult({ revision: 7, accepted: [], rejected: [{ id: "b", version: 3, versionNonce: 9, body: {} }] }).ok).toBe(false);
});
```

- [ ] **Step 2: 运行确认失败** → `bun test tests/meeting-whiteboard-contract.test.ts`（模块不存在）

- [ ] **Step 3: 实现 schema**

```ts
export const WHITEBOARD_SCHEMA_VERSION = 1 as const;
const id = z.string().min(1).max(128);
const safe = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const whiteboardStatusSchema = z.enum(["active", "locked", "closed"]);

export const whiteboardElementsPageSchema = z.object({
  elements: z.array(z.unknown()),
  revision: safe,
  throughRevision: safe,
  status: whiteboardStatusSchema,
  hasMore: z.boolean(),
  nextCursor: z.string().min(1).max(512).nullable(),
}).strict().refine(p => !p.hasMore || p.nextCursor !== null, { message: "hasMore requires nextCursor" })
  .refine(p => p.throughRevision >= 0, { message: "throughRevision" });

export const whiteboardWriteResultSchema = z.object({
  revision: safe,
  accepted: z.array(id),
  rejected: z.array(z.object({ id, version: z.number().int().positive(), versionNonce: z.number().int() }).strict()),
}).strict();
```

同步加 `package.json` exports 与 `tsup.config.ts` 入口（照 `meeting-annotation` 的三段写法）。

- [ ] **Step 4: 跑测试** → PASS

- [ ] **Step 5: 提交** → `git commit -am "feat(types): add collaborative whiteboard contract"`

### Task 2: 元素合并与差异（纯函数）

**Files:**
- Create: `apps/app/src/react-app/domains/meeting/whiteboard-collab/elements.ts`
- Test: `apps/app/tests/meeting-whiteboard-collab-elements.test.ts`

**Interfaces:**
- Produces:

```ts
export type WireElement = { id: string; version: number; versionNonce: number; isDeleted?: boolean };
export function remoteWins(remote: WireElement, local: WireElement | undefined): boolean;
export function applyPage(confirmed: Map<string, unknown>, incoming: readonly WireElement[], draftIds: ReadonlySet<string>):
  { confirmed: Map<string, unknown>; replaced: WireElement[]; deferred: WireElement[] };
export function collectChanges(confirmed: Map<string, unknown>, scene: readonly WireElement[], maxElements: number, maxBytes: number):
  { batch: WireElement[]; bytes: number };
```

- [ ] **Step 1: 用与服务端相同的向量写失败测试**

```ts
const left = (v: number, n: number) => ({ id: "e", version: v, versionNonce: n });
test("incoming wins exactly like the server", () => {
  expect(remoteWins(left(2, 9), left(1, 1))).toBe(true);   // 高版本
  expect(remoteWins(left(1, 9), left(2, 1))).toBe(false);  // 低版本
  expect(remoteWins(left(1, 5), left(1, 9))).toBe(true);   // 同版本低 nonce
  expect(remoteWins(left(1, 9), left(1, 5))).toBe(false);
  expect(remoteWins(left(1, 5), left(1, 5))).toBe(false);  // 完全相同不写
  expect(remoteWins(left(1, 5), undefined)).toBe(true);    // 新元素
});

test("a page merges without overwriting local pending or drafts", () => {
  const confirmed = new Map([["e", left(1, 9)]]);
  const out = applyPage(confirmed, [left(1, 5), { id: "d", version: 3, versionNonce: 1 }], new Set(["d"]));
  expect(out.replaced.map(e => e.id)).toEqual(["e"]);
  expect(out.deferred.map(e => e.id)).toEqual(["d"]);
  expect(out.confirmed.get("d")).toBeUndefined();
});

test("batches respect element and byte budgets", () => {
  const scene = Array.from({ length: 250 }, (_, i) => ({ id: `e${i}`, version: 1, versionNonce: 1, pad: "x".repeat(1000) }));
  const { batch } = collectChanges(new Map(), scene, 200, 512 * 1024);
  expect(batch.length).toBeLessThanOrEqual(200);
});
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**（不 import excalidraw；`remoteWins` 与 `WhiteboardIncomingWins` 逐行同构，注释注明对应 Go 函数）

```ts
export function remoteWins(remote: WireElement, local: WireElement | undefined): boolean {
  if (!local) return true;
  if (remote.version !== local.version) return remote.version > local.version;
  return remote.versionNonce < local.versionNonce;
}
```

- [ ] **Step 4: 加顺序无关测试**

```ts
test("applying pages in any order converges", () => {
  const a = [left(1, 1), { id: "b", version: 1, versionNonce: 1 }];
  const b = [left(2, 5)];
  const one = [a, b].reduce((m, page) => applyPage(m, page, new Set()).confirmed, new Map());
  const two = [b, a].reduce((m, page) => applyPage(m, page, new Set()).confirmed, new Map());
  expect(one.get("e")).toEqual(two.get("e"));
});
```

- [ ] **Step 5: 跑测试并提交** → `bun test tests/meeting-whiteboard-collab-elements.test.ts`；`git commit -am "feat(meeting): add whiteboard element merge rules"`

### Task 3: HTTP transport

**Files:**
- Create: `.../whiteboard-collab/transport.ts`
- Test: `apps/app/tests/meeting-whiteboard-collab-transport.test.ts`

**Interfaces:**
- Produces:

```ts
export type WhiteboardHttp = (path: string, init: { method: "GET" | "POST"; body?: string; signal: AbortSignal }) =>
  Promise<{ status: number; body: unknown; retryAfterMs?: number }>;
export type WhiteboardTransport = {
  capabilities(meetingId: string): Promise<{ enabled: boolean; files: boolean }>;
  list(meetingId: string): Promise<WhiteboardView[]>;
  get(meetingId: string, boardId: string): Promise<WhiteboardView>;
  create(meetingId: string, input: { requestId: string }): Promise<WhiteboardView>;
  page(meetingId: string, boardId: string, after: number, cursor: string | null): Promise<ElementsPage>;
  write(meetingId: string, boardId: string, input: { requestId: string; baseRevision: number; elements: unknown[] }): Promise<WriteResult>;
  control(meetingId: string, boardId: string, action: "lock" | "unlock" | "close"): Promise<WhiteboardView>;
  dispose(): void;
};
```

- [ ] **Step 1: 写失败测试**（照 `meeting-collaboration-*` 的假 http 模式）

```ts
test("capabilities are off when the server omits schema version 1", async () => {
  const t = createWhiteboardTransport({ sessionId: "s", http: async () => ({ status: 200, body: { enabled: true } }) });
  expect(await t.capabilities("m1")).toEqual({ enabled: false, files: false });
});

test("page forwards the opaque cursor verbatim and validates hasMore", async () => {
  const seen: string[] = [];
  const t = createWhiteboardTransport({ sessionId: "s", http: async (path) => {
    seen.push(path);
    return { status: 200, body: { elements: [], revision: 5, throughRevision: 5, status: "active", hasMore: true, nextCursor: null } };
  }});
  await expect(t.page("m1", "b1", 0, "abc")).rejects.toThrow();
  expect(seen[0]).toContain("cursor=abc");
});

test("503 disabled maps to a disabled capability, not an error", async () => {
  const t = createWhiteboardTransport({ sessionId: "s", http: async () => ({ status: 503, body: { error: "meeting_collab_disabled" } }) });
  expect(await t.capabilities("m1")).toEqual({ enabled: false, files: false });
});
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**：沿用 `../collaboration/transport.ts` 的 `request` 结构与 `meetingApiUrl` 拼路径（`/${meetingId}/whiteboards...`），错误类 `WhiteboardTransportError { status, code, retryAfterMs }`，超时/网络失败归一为 `status:0, code:"unknown_outcome"`。

- [ ] **Step 4: 跑测试并提交**

### Task 4: 同步会话（水位、单飞、退避）

**Files:**
- Create: `.../whiteboard-collab/session.ts`
- Test: `apps/app/tests/meeting-whiteboard-collab-session.test.ts`

**Interfaces:**
- Consumes: `WhiteboardTransport`、`applyPage`、`collectChanges`。
- Produces:

```ts
export type WhiteboardSyncStatus = "syncing" | "ready" | "readonly" | "offline" | "stopped" | "closed";
export type WhiteboardSyncState = { status: WhiteboardSyncStatus; scene: Map<string, unknown>; revision: number; board: WhiteboardView | null; reason?: string };
export type WhiteboardSync = {
  open(): Promise<void>;
  receiveNotice(notice: MeetingCollabNotice): void;
  /** 本地变更（已合并的待发送元素），内部负责分批、重试与结算。 */
  submit(elements: readonly WireElement[]): void;
  /** 远端应用后回调，用于把合并结果交给 iframe。 */
  onChange(listener: (scene: readonly unknown[]) => void): void;
  close(): void;
};
```

- [ ] **Step 1: 写失败测试**（注入时钟，照 `meeting-collaboration-session.test.ts`）

```ts
test("poll advances the watermark only after a full scan", async () => {
  // page1: hasMore true, throughRevision 6；page2: hasMore false
  // 断言第二次请求带 cursor，且结算后 state.revision === 6，而不是响应里的 revision 9
});

test("a notice only triggers one in-flight fetch", async () => { /* 连续 3 次 receiveNotice → page 只调用一次 */ });

test("write receipt revision never advances the watermark", async () => {
  // 本地 10、他人写 11、回执 12 → 下一次 page 仍从 10 开始
});
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**

```ts
const POLL_MS = 2_000;

async function fetchOnce(self: SyncInternals) {
  if (self.inFlight) return;
  self.inFlight = true;
  try {
    let cursor: string | null = null;
    let through = self.watermark;
    let status: WhiteboardStatus = "active";
    for (;;) {
      const page = await self.transport.page(self.meetingId, self.board.id, self.watermark, cursor);
      const out = applyPage(self.confirmed, page.elements as WireElement[], self.draftIds());
      for (const el of out.replaced) self.confirmed.set(el.id, el);
      through = page.throughRevision;
      status = page.status;
      self.emitScene([...self.confirmed.values()]);
      if (!page.hasMore) break;
      cursor = page.nextCursor; // 全程不推进 watermark
    }
    self.watermark = through; // 只有完整拉完才推进
    self.setStatus(status === "active" ? "ready" : status === "locked" ? "readonly" : "closed");
  } catch (error) { self.classifyAndReschedule(error); }
  finally { self.inFlight = false; }
}

function onNotice(self: SyncInternals, notice: MeetingCollabNotice) {
  if (notice.kind !== "whiteboard" || notice.meetingId !== self.meetingId || notice.resourceId !== self.board.id) return;
  void fetchOnce(self); // 单飞，重复通知合并
}
```

`submit` 走 Task 5 的 outbox；`close()` 置 `disposed` 并 `transport.dispose()`，之后任何回包都直接丢弃。

- [ ] **Step 4: 补退避与关闭测试**：429 用 `Retry-After`、5xx 指数退避到 15s、`close()` 后网络回包不改状态。

- [ ] **Step 5: 跑测试并提交** → `git commit -am "feat(meeting): sync whiteboard elements with watermarks"`

### Task 5: 发送队列与回执结算

**Files:**
- Modify: `.../whiteboard-collab/session.ts`（或拆 `outbox.ts` + 测试）
- Test: `apps/app/tests/meeting-whiteboard-collab-outbox.test.ts`

- [ ] **Step 1: 失败测试**

```ts
test("retries reuse the same requestId and payload", async () => { /* 首次超时 → 第二次同 requestId/同字节 */ });
test("a late receipt does not clear a newer edit of the same element", async () => {
  // 发送 e@2 → 本地改成 e@3 并在途 → 回执到达 e@2 → e@3 仍在 pending
});
test("rejections drop the local pending copy without re-sending", async () => {
  // rejected: [{id:"e",version:5,versionNonce:1}] → outbox 里 e 被移除，不计入重试
});
test("batches split by 200 elements and 512 KiB", async () => {});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**：pending 以 `elementId → {version, versionNonce, sentIn: requestId}` 记录；结算只移除版本与回执接受项匹配的条目。
- [ ] **Step 4: 跑测试并提交**

### Task 6: Excalidraw 适配（合并应用、防回声、草稿保护）

**Files:**
- Modify: `.../meeting/whiteboard/meeting-whiteboard.tsx`
- Test: `apps/app/tests/meeting-whiteboard-scene.test.ts`（纯逻辑抽到 `whiteboard/scene-merge.ts` 后可单测）

**Interfaces:**
- Produces（`MeetingWhiteboardHandle` 调整）：

```ts
applyScene(elements: unknown[]): void;          // 替换为合并后的全场景，NEVER
elementsChange(listener: (elements: unknown[]) => void): void; // 只在用户编辑时触发，含 tombstone
```

- [ ] **Step 1: 失败测试**：把「何时算用户编辑、何时是远端应用」抽成 `whiteboard/scene-merge.ts` 的纯函数并测：

```ts
test("remote apply does not report a change", () => {
  const s = createEchoSuppressor();
  s.beginRemoteApply();
  expect(s.shouldReport(new Set(["e"]))).toBe(false);
  s.endRemoteApply();
  expect(s.shouldReport(new Set(["e"]))).toBe(true);
});
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**

```ts
applyScene(elements) {
  suppress.beginRemoteApply();
  apiRef.current?.updateScene({ elements: elements as never, captureUpdate: CaptureUpdateAction.NEVER });
  suppress.endRemoteApply(); // 用 microtask/一帧延迟到下一次 onChange 之后再清
}
```

`handleChange` 改为：

```ts
const elements = target.getSceneElementsIncludingDeleted();
if (suppress.shouldReport(...)) onChange(elements);
```

`UI_OPTIONS` 在协作模式下 `tools: { image: false }`，只读（locked/closed）时 `viewModeEnabled`。

- [ ] **Step 4: 跑测试 + 边界测试** → `bun test tests/meeting-whiteboard-scene.test.ts tests/meeting-whiteboard-boundary.test.ts`

- [ ] **Step 5: 提交**

### Task 7: iframe 就绪握手与稳定桥接

**Files:**
- Modify: `.../meeting/meeting-whiteboard-stage.tsx`、`.../meeting/whiteboard/whiteboard-page.tsx`、`.../whiteboard/main.tsx`
- Test: `apps/app/tests/meeting-whiteboard-stage.test.ts`

- [ ] **Step 1: 失败测试**

```ts
test("a session object replaced by polling does not reset the iframe", async () => {
  // 用相同 whiteboardId、不同对象引用渲染两次：frame.src 不变、bridge 同一对象
});
test("increments arriving before the page is ready are buffered and flushed once", async () => {
  // bridge.applyScene 在 ready 之前调用两次 → ready 后只下发最新一份
});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**

```ts
// 依赖只认原始字段，轮询替换 session 对象不会换 bridge。
const bridge = useMemo<WhiteboardBridge>(() => ({
  context: { whiteboardId: session.whiteboardId, theme, mode: session.mode },
  ready: (init) => { latest.current.onReady?.(init); },
  applyScene: (elements) => { latest.current.onScene?.(elements); },
  onSceneChange: (listener) => { latest.current.listener = listener; },
  save: (content) => saveMeetingWhiteboard({ meetingId: session.meetingId, whiteboardId: session.whiteboardId, content }),
  exportFile: (kind, data) => exportMeetingWhiteboard({ title: session.title, kind, data }),
  fail: (message) => callbacks.current.onFail(message),
  publish: (stream) => callbacks.current.onPublish(session.whiteboardId, stream),
  setFlush: (next) => { flush.current = next; },
}), [session.whiteboardId, session.meetingId, theme]);
```

`whiteboard-page.tsx` 在 Excalidraw `initialData` 应用后调用 `bridge.ready()`；`main.tsx` 不再一次性读取 `ctx.scene`。就绪前的 `applyScene` 写入 `pendingScene`，`ready` 到达时只下发最新一份。`MeetingWhiteboardStage` 的 `key` 使用 `session.whiteboardId`。
- [ ] **Step 4: 跑测试并提交**

### Task 8: 会议窗口接线（能力、单板、无视频）

**Files:**
- Modify: `.../meeting/store.ts`、`.../meeting/meeting-room.tsx`
- Test: `apps/app/tests/meeting-whiteboard-room.test.ts`（store 级）

- [ ] **Step 1: 失败测试**

```ts
test("capability off keeps the legacy share path", async () => { /* 入口仍是共享选择器白板卡片 */ });
test("capability on opens the server board without publishing a stream", async () => {
  // 断言 startCustomShare 未被调用，whiteboard.boardId 来自服务端
});
test("closing my board window keeps the session for others", async () => { /* 只清本地 */ });
test("meeting close tears the board down with an export hint", async () => {});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**

```ts
// join 成功后
const caps = await whiteboardTransport.capabilities(meeting.id);
set({ whiteboardCollab: caps.enabled ? "available" : "disabled" });

async openCollaborativeWhiteboard() {
  const list = await transport.list(meeting.id);
  const board = list[0] ?? await transport.create(meeting.id, { requestId: crypto.randomUUID() });
  set({ whiteboard: { meetingId: meeting.id, boardId: board.id, whiteboardId: board.id, title: meeting.title, mode: "collab", scene: null } });
}

closeWhiteboard(error) {
  sync?.close();          // 只结束本地同步
  set({ whiteboard: null, ...(error ? { error } : {}) });
  // 不调用 transport.control("close")，不影响其他人
}
```

协作模式下 `publishWhiteboard` 不被调用（`MeetingWhiteboardStage` 不 `publish`），`shareKind` 仍保持 `"screen"`，避免参会端把它当共享画面。主持人结束会议或创建者点「关闭白板」时才 `transport.control(id, "close")`。
- [ ] **Step 4: 跑测试并提交**

### Task 9: 本地保存、导出与降级

**Files:**
- Modify: `.../whiteboard/whiteboard-page.tsx`、`apps/desktop/electron/whiteboard-store.mjs`（如需区分模式）
- Test: `apps/app/tests/meeting-whiteboard-scene.test.ts`、`apps/desktop/electron/whiteboard-store.test.mjs`

- [ ] **Step 1: 失败测试**：协作模式下不写 `current.json` 权威副本；导出仍可用；保存失败不影响同步状态。
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**：`bridge.mode === "collab"` 时关闭 `saver.schedule`，`pagehide` 只提示未导出；导出走既有 `exportFile`。
- [ ] **Step 4: 跑测试并提交**

### Task 10: 三端联调与打包验证

- [ ] **Step 1:** 起 3 个客户端（同一会议、三个账号），按契约文档第 5 节第 8–12 项逐条执行，记录结果。
- [ ] **Step 2:** 关闭 IM 只走轮询复测晚加入与重连；制造丢通知与重复通知。
- [ ] **Step 3:** macOS/Windows 打包版验证 `file://` 下 iframe、中文输入、离线字体、导出。
- [ ] **Step 4:** 结果写入 `docs/meeting/13-whiteboard-collaboration-integration.md`，并在同步区回复实测结论（不含凭据）。
- [ ] **Step 5:** 全部通过前不默认打开开关。

---

## 执行顺序

Task 1 → 2 → 3 → 4 → 5（可先用假 transport 与夹具体验，不必等服务端）；Task 6 → 7 可与 4/5 并行；Task 8 → 9 依赖 4/5/7；Task 10 依赖服务端 Task 1–8。

## 与服务端的对接点

- 服务端 Task 2 未上线前，`page()` 的 `cursor` / `throughRevision` 用假 transport 契约测试覆盖。
- 服务端 Task 3 上线前，`rejected` 若是完整元素，Desktop 只取 `id/version/versionNonce` 三个字段，向后兼容。
- 服务端 Task 5 上线前，`create` 可能返回 5 块板中的任意一块；Desktop 只取列表第一块并把第二块视为「不支持」提示，不做多板 UI。
