## ADDED Requirements

### Requirement: 导入和分析参考视频
视频工坊 SHALL 支持将本地 MP4 或公开 HTTPS MP4 直链导入临时任务并检测候选切点。

#### Scenario: 直链是网页
- **WHEN** 输入的是分享页面而非可解码媒体
- **THEN** 提示改用本地文件，不创建工程

### Requirement: 校正与工程生成
系统 SHALL 允许校正切点并将已确认结果转换为可编辑且可导出的视频工程。

#### Scenario: 确认切点
- **WHEN** 用户确认切点并在选定目录创建工程
- **THEN** 镜头按校正后时长生成，不包含参考片或原声，重复确认不重复创建
