# Change: 屏幕／窗口多人实时标注

## Why

现有标注只允许共享者绘制，参会者通过视频观看；本机 semantic 事件与白板预留接口不提供跨端协作。需要独立的身份、权限、有序操作和恢复机制，而非广播全场景覆盖。

## What Changes

- 新增服务端权威、来源级多人标注协议与 Desktop 协作状态机。
- 增加参会者视频内容区域上的绘制入口、本人撤销／擦除，以及共享者清空和结束自身来源标注。
- 复用现有平台标注呈现与 `_screen` 视频链路，加入快照／增量恢复和旧来源隔离。
- Excalidraw 多人编辑、会后文档和共享者无损接管不在本次范围。

## Impact

- 新能力：`meeting-collaborative-annotation`。现有单人功能与普通共享不依赖新服务。
- Desktop：`packages/types`、`apps/app` meeting/annotation、`apps/desktop` 标注 IPC/呈现适配；不把网络引入原生 helper。
- 服务端：`jugglework-server` 变更 `add-meeting-collaboration`（会议控制只读访问、多人标注、白板协作）；不由本仓库 `apps/server` 代替。
- 设计：`docs/superpowers/specs/2026-11-26-meeting-collaborative-annotation-design.md`。
- 默认关闭，能力协商及真实双端／系统／发行门禁通过后才考虑开放。
