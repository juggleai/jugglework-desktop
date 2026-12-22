## ADDED Requirements

### Requirement: 从聊天创建视频工程
桌面端 SHALL 通过「＋ → 插件 → JuggleMotion」支持正常发送文字需求、授权的本地 MP4 路径或公开 HTTPS MP4 直链，不弹导入对话框。

#### Scenario: 当前项目中创建成功
- **WHEN** 会话中成功生成参考分镜或文字分镜
- **THEN** 在当前项目的新子目录登记可编辑视频工程，显示视频角标，并在发起会话仍活动时打开编辑器
