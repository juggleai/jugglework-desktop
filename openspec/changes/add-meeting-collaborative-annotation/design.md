# Design

## 权威设计

完整设计以 `docs/superpowers/specs/2026-11-26-meeting-collaborative-annotation-design.md` 为单一来源；服务端交接见同目录 `2026-11-26-meeting-annotation-server-contract.md`。

## Decisions

- 服务端排序、鉴权、去重与恢复；HTTP 为可靠路径，`jw:meeting-collab` 聊天室消息为非权威唤醒并以 2 秒轮询兜底，ZEGO 仍只传媒体；不使用 WebSocket／SSE。
- `sourceId/sourceEpoch` 独立于本机 capture/native epoch。不同共享 tile 不共享操作日志。
- 多作者操作代替整场景历史；本人 undo/delete，共享者 clear 或结束自身来源标注，主持人不因会议角色而获得对他人来源的关闭权限。
- 网络接受和 native ACK 分离；正式笔迹只由共享者带入视频，接收端不能重复画全场景。
- 来源宽高描述正式笔迹的坐标系（画布 CSS 像素或语义合成像素），不是编码视频尺寸；用实际视频内容矩形把该坐标系映射到本地预览。
- 来源 resize 关闭旧 epoch、清墨但共享继续；暂时最小化暂停，可信同尺寸恢复。

## Risks

- 会议业务服务端是 `jugglework-server`（单实例），正式联调不能用本地测试替身冒充。
- IM 通知延迟与限流待服务端 S2 实测；不达标时实时性退化到轮询间隔。
- 参与者预览和视频无共同 revision 时可能出现视觉重叠，需要实测并允许首版关闭提交后预览。
- 当前平台原生安全／显示矩阵／发行欠账独立成立，协作能力不绕过门禁。

## 客户端启用条件

- 正式打包客户端默认查询服务端的 `annotation-capabilities`；仅在服务端启用兼容的协作标注能力时使用多人模式，否则保留单人标注。
- 未打包客户端仍需显式设置 `JUGGLEWORK_MEETING_COLLAB_ANNOTATION=1` 才查询服务端能力。
