## Context
沿用 JuggleGame 本地工程模式，保留独立领域类型。

## Goals / Non-Goals
先贯通静态分镜到会话预览，再接合成。首版不执行导入脚本，不内嵌完整 Studio。

## Decisions
以 motion.json 的稳定 ID、整数帧和版本为准，Motion.md 仅描述创意。工作区登记使用 projectType=motion 和 motionProjectId。标准会话右栏按工程挂载，手动和 AI 共用编辑命令。来源会话只传用户授权素材与摘要。渲染进程使用固定快照，与预览分离。

## Risks / Trade-offs

结构命令以 `sceneId` 和工程版本为准，分割采用镜内帧 `atFrame`，右段累加 `mediaOffsetFrames`。镜头保留主标题字段，另用 `layers` 存放按顺序覆盖的静态文字，字体为预设族，字号基于 720p。视频和文件使用同一会话侧栏选择状态；展开时移动稳定的预览容器到共享覆盖区，保持同一组件树。未保存草稿期间锁定时间轴结构编辑。

时间轴以帧为单位，拖动期间仅显示临时状态，提交时使用稳定镜头 ID 和目标索引 `moveTo`（从 0 开始）。标题 `titleX`、`titleY` 使用归一化中心坐标，缺省 0.5。手动和 Agent 共用命令及撤销记录。音频轨道展示现有单条全片音乐，不引入多轨混音。

动态合成：`scenes[].media` 引用 `assets/` 中单文件，`animation` 为 none/fade/rise，`transition` 为 cut/fade。标题入场最多半秒，首尾淡黑各最多四分之一秒，不叠减时间。工程级 `audio` 与 `volume` 控制单背景音轨。素材单件限 64 MiB，导出快照去重后限 256 MiB。预览使用浏览器媒体元素，导出经私有临时目录交由系统 FFmpeg 逐镜编码、合并并混入 AAC；字体排版不保证逐像素一致。
仅运行审核模板；校验路径与版本，遇到冲突拒写。评估 OpenMotion edit-core、HyperFrames 与 FFmpeg 的许可、包体、字体和音画同步后再选引擎。回滚时关闭入口并保留工程文件。
