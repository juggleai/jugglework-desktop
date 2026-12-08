## ADDED Requirements

### Requirement: Source-scoped collaborative annotation
系统 SHALL 为受支持的屏幕或窗口共享建立来源级协作会话，以会议、共享者参会 session、sourceId 和 sourceEpoch 隔离；不改变普通视频共享，也不新增采集或发布。

#### Scenario: Independent simultaneous sources
- **WHEN** 会议存在多个共享源，参会者选择其中一个绘制
- **THEN** 操作只应用于该来源的当前 epoch，其他来源保持不变

### Requirement: Authenticated ordered operations
系统 SHALL 由会议服务认证作者、授权、去重并赋予连续 revision，支持 add、按ID删除、本人补偿撤销和共享者清空；不得以整场景历史覆盖其他作者操作。

#### Scenario: Undo and concurrent drawing
- **WHEN** 作者A撤销本人操作，同时作者B新增笔迹
- **THEN** 权威顺序确定结果，B的笔迹不被A的撤销删除

#### Scenario: Revoked or forged writer
- **WHEN** 已撤权、已离会或伪造作者身份的提交到达
- **THEN** 服务端拒绝且不产生场景操作

### Requirement: Recoverable synchronization
系统 SHALL 提供原子快照与连续增量，检测缺口并暂停输入；实时通知丢失不得造成永久丢操作。

#### Scenario: Late join or truncated history
- **WHEN** 新参会者加入或客户端的增量已被截断
- **THEN** 获取当前快照和连续后续事件，完成同步及权限确认后才开放绘制

### Requirement: Single committed presentation
系统 SHALL 使用共享者的既有标注层／窗口合成器呈现唯一正式场景；区分网络接受、本机呈现和视频到达；接收端不得在已含墨视频上重复叠完整正式场景。

#### Scenario: Native presentation fails
- **WHEN** 服务端已接受场景而本机原生呈现失败
- **THEN** 暂停协作输入并撤除不可信标注，不回滚其他作者权威操作，普通共享继续

#### Scenario: Preview matches the drawing scale of the share
- **WHEN** 参会者绘制，且共享视频经过缩放、留黑边或来自高 DPI 显示器
- **THEN** 使用共享者绘制坐标系和参会者实际视频内容矩形缩放预览的位置与笔宽，不改变提交的笔宽或正式场景；工具栏色块保持正圆

### Requirement: Safe source lifecycle
系统 SHALL 在平移时保留场景，最小化暂存并暂停，在实际宽高变化时关闭旧epoch并清本地／视频旧墨，保持同源共享；重开为空白新epoch。
系统 SHALL 只允许共享者主动结束自己来源的协作标注；参会者退出绘制只影响自己的输入，不结束该来源的标注。关闭标注不停止视频共享。

#### Scenario: Non-sharing host cannot end annotation
- **WHEN** 主持人观看他人的共享，或旧客户端尝试以主持人权限关闭该来源
- **THEN** Desktop 不显示关闭该来源的入口，服务端拒绝关闭请求且不改变来源状态

#### Scenario: Delayed operation after resize
- **WHEN** 旧epoch的操作或原生ACK在resize后到达
- **THEN** 不得恢复旧笔迹或改变新epoch的呈现状态

### Requirement: Explicit capability and bounded resources
系统 SHALL 默认关闭协作，校验协议版本、包大小、点数、元素数和速率；不支持的客户端仅观看视频，不绕过现有平台安全门禁。

#### Scenario: Service unavailable or unsupported platform
- **WHEN** 协作服务不可用或平台原生门禁不满足
- **THEN** 不开放协作输入，普通共享与已有可用单人功能不因缺失协作服务而被禁止
