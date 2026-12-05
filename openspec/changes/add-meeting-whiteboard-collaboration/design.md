# Design

## Context

一期白板（`add-meeting-whiteboard`）已经落地：同源 iframe 承载 Excalidraw，白板页面把画布镜像成视频流，沿用 `_screen` 推给参会人。它解决「共享者讲、其他人看」，没有多人编辑。

多人编辑需要三个二期能力：元素级合并、按 revision 增量拉取、权限/状态传播。服务端已有表、接口与合并纯函数，但客户端契约缺失，且服务端分页与回执存在会丢数据的问题。

完整接口、游标语义、错误码与验收门槛见 `docs/meeting/12-collaborative-whiteboard-contract.md`（契约 v1），本文件只记录架构决策。

## Goals / Non-Goals

**Goals**

- 任一参会者可打开并编辑同一块白板，三人并发、晚加入、断线重连后收敛。
- 不依赖视频轨：每个客户端本地渲染同一份元素。
- 状态与权限在无笔迹写入时也能及时反映。
- 开关关闭、旧客户端、旧共享路径不受影响。

**Non-Goals**

- 多板、图片/附件、协作光标、会后访问、跨会议复用。
- 复用标注的场景协议、`actorSeq` 或呈现回执。

## Decisions

### 1. HTTP 权威 + IM 仅唤醒

通知（`kind:"whiteboard"`，`resourceId=boardId`）只表示「有变化」，客户端收到后立刻拉一次；拉取失败不影响编辑，2 秒轮询兜底。通知可能重复、乱序、回放，因此不携带作者身份，也不参与状态判定。

### 2. 分页用不透明游标，水位单独维护

`after` 只表达「已完整同步到哪个 revision」，页内续读靠服务端游标（`{r,k}`），响应带 `throughRevision`。写入回执与通知里的 `revision` 可能是别人的写入，**不能**作为水位。避免 501 个元素同处 revision 1 时重复首屏或跳过尾元素。

### 3. 三层场景状态

- `confirmed`：服务端已确认的元素 + `watermark`。
- `pending`：已发送未结算的批次，按元素记录发送版本。
- `draft`：正在拖拽或文字输入中的元素，只在本机。

远端页先与 pending/draft 合并（与服务端同一比较规则），draft 元素 defer 到交互结束；应用用 `CaptureUpdateAction.NEVER` 且显式抑制一次 `onChange`，避免回声和污染撤销栈。

### 4. 单板 + 本地渲染，去掉视频镜像

开关打开时工具栏「白板」直接打开服务端板，不经过共享选择器、不调用 `captureStream`、不发布 `_screen`。开关关闭时保留一期路径。白板窗口仍是独立同源 iframe（Excalidraw 需要自己的 window/document）。

### 5. 失败只降级，不阻塞

`meeting_session_invalid` → 停止同步、重新入会；`whiteboard_closed` / `meeting_closed` → 关闭编辑器并提示导出；`forbidden` → 只读；429/5xx → 退避重试，保留 pending；`meeting_collab_disabled` → 回退旧入口。

## Risks / Trade-offs

- 断网期间本地编辑在恢复后可能与远端冲突；同元素冲突按版本规则由服务端裁决，本地编辑会丢一次，但不产生回写风暴。
- 不做协作光标，多人同时编辑同一区域时只能靠元素本身区分作者。
- 本地自动保存不再是权威副本；会议结束前必须显式导出，否则服务端删除后不可恢复。
