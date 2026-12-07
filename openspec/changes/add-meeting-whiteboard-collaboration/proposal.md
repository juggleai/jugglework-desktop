# Proposal

## Why

一期白板是单人编辑 + 视频镜像：只有共享者能画，参会人看到的是一路视频。会议评审需要多人同时在同一块板上写，镜像是单向的、无法表达其他人参与。服务端已有白板协作接口与合并规则（Server `add-meeting-collaboration` S4/S5），但分页、回执和状态同步的契约尚未对齐，Desktop 也没有接入。

本期把白板从「一个人的画面」变成「每个人本地渲染的同一份场景」：HTTP 是权威状态，IM 通知只负责唤醒。

## What Changes

- macOS 与 Windows 统一从「共享屏幕 → 白板」打开协作白板，不提供独立按钮；任一有效参会者可打开会议唯一的板，身份为服务端 `boardId`。
- 协作白板在参会端本地渲染，不发布 `_screen` 视频轨；协作不可用时隐藏白板选项，不回退到一期单人白板。
- 新增同步层：不透明游标分页、拉取水位、待确认队列、迟到/重复回执处理、断线退避、走 HTTP 的全量恢复。
- 状态：`active` / `locked` / `closed`；锁定时仅创建者与主持人可写，关闭后全员只读并提示。
- 首期不含多板、图片/附件、协作光标、会后访问。

## Capabilities

### New Capabilities
- `meeting-whiteboard-collaboration`: 协作白板入口、单板身份、本地渲染同步、权限状态、导出与生命周期。

### Modified Capabilities
新版 Desktop 不再提供一期单人白板入口；不修改旧版客户端或清理其白板文件。

## Impact

- 桌面渲染层：`domains/meeting/whiteboard*`、`domains/meeting/store.ts`、`meeting-room.tsx`、`packages/types`。
- 依赖服务端白板接口（`/whiteboards` 系列）与本变更的契约 v1。
- 不影响 `meetings` 行、屏幕共享与标注链路。
