## Context

复用视频工坊、Motion 工作区、编辑器及导出。OpenMotion 的参考 URL 不是下载或拆镜 API。

## Decisions

临时分析任务与正式工程分离。导入的 MP4 进入有大小限制的本地缓存，分析使用本地 FFmpeg 和呈现时间戳。用户校正切点后，由服务端按 30 fps 量化相邻边界生成工程。默认不复制参考视频、音轨和帧到工程。公开直链只获取公开 HTTPS 媒体文件，不解析网页。

## Risks / Trade-offs

硬切检测是建议，闪白和淡变需复核。首版不支持应用重启后继续分析。不在这一变更中引入 OpenMotion Studio 或图层逆向恢复。
