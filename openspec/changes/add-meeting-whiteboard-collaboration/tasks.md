# Tasks

契约与实施细节见 `docs/meeting/12-collaborative-whiteboard-contract.md`；分端计划见：

- Desktop：`docs/superpowers/plans/2026-12-05-meeting-whiteboard-collaboration-desktop.md`
- Server（在 Desktop 仓库流转，实现提交到 Server 仓库）：`docs/superpowers/plans/2026-12-05-meeting-whiteboard-collaboration-server.md`

勾选只依据实际代码与测试证据。

## D1 契约与纯逻辑
- [x] 1.1 `packages/types/src/meeting-whiteboard.ts` 与 exports/tsup
- [x] 1.2 `whiteboard-collab/elements.ts`：版本比较、页合并、差异收集（与服务端同向量）
- [x] 1.3 `whiteboard-collab/transport.ts`：能力、列表、创建、分页、写入、控制

## D2 同步
- [x] 2.1 `whiteboard-collab/session.ts`：单飞拉取、水位、通知唤醒、退避
- [x] 2.2 发送队列：分批、同 requestId 重试、迟到回执、rejected 处理
- [ ] 2.3 关闭 IM 只走轮询仍收敛

## D3 渲染与窗口
- [x] 3.1 Excalidraw 适配：合并后全场景应用、防回声、草稿保护、图片工具关闭、只读
- [x] 3.2 iframe 就绪握手与稳定 bridge（增量缓冲，不重载）
- [x] 3.3 会议窗口接线：能力发现、共享选择器单板入口、状态 UI、不发布白板视频、不回退单人白板
- [x] 3.4 协作模式关闭本地权威自动保存；导出保留

## D4 验证
- [x] 4.1 单元测试与 typecheck
- [ ] 4.2 三端并发、晚加入、断线、锁定/关闭、关窗与结束会议
- [ ] 4.3 macOS/Windows 打包版离线字体、中文输入、导出
- [ ] 4.4 结果写入 `docs/meeting/13-whiteboard-collaboration-integration.md`

## 服务端前置（Server 仓库，Task 1–8）
- [ ] ID 二进制排序、游标分页、瘦回执、状态通知、单板、维护扫描、文档同步、联调环境

## 放行
- [ ] 与服务端真实三端验收通过后再评审是否默认开启
