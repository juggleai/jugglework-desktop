## ADDED Requirements

### Requirement: 协作白板入口与开关

Desktop SHALL 在会议能力接口返回 `enabled:true` 且支持当前协议时，仅在 macOS 和 Windows 的「共享屏幕」选择器提供「白板」选项；任一有效参会者 SHALL 能打开该会议唯一的协作白板。能力未确认、关闭、版本不匹配或接口不可用时，Desktop SHALL NOT 显示白板选项或回退到单人白板；桌面和窗口共享不受影响。

#### Scenario: 打开协作白板
- **WHEN** 有效参会者在「共享屏幕」选择器中选择白板并确认
- **THEN** Desktop 通过服务端取得（或创建）该会议的协作白板，并在参会者现有会议主区展示；其他参会者无需操作
- **AND** Desktop 取消选择器发起的屏幕捕获请求，不为白板发布 `_screen` 视频轨

#### Scenario: 发起端的共享按钮状态
- **WHEN** 本机从共享选择器发起协作白板共享成功，且没有正在进行的桌面或窗口共享
- **THEN** Desktop SHALL 显示「正在共享白板」的共享按钮选中态，保留会议主窗口，不显示独立共享工具栏
- **AND** 被动发现和个人返回 SHALL NOT 将参会者标为共享发起者；发起端个人收起 SHALL NOT 清除共享提示
- **AND** 桌面及窗口共享仍可通过选择器发起并显示原生共享工具栏，停止媒体共享 SHALL NOT 停止白板共享

#### Scenario: 停止展示并重新共享
- **WHEN** 服务端支持白板展示状态，且本轮发起者或当前主持人点击「停止共享白板」
- **THEN** Desktop SHALL 使用本轮展示标识请求停止；参会者在确认停止后退出展示，不关闭或清空数据板
- **AND** 个人收起后仍可执行有权限的停止操作；普通参会者的收起仅影响本机
- **AND** 再次发起 SHALL 复用同一白板及已保存笔迹；收到轮次冲突时 SHALL 刷新状态，不自动重发请求

#### Scenario: 晚加入或个人收起
- **WHEN** 参会者晚加入，或未打开白板时收到通知或触发轮询
- **THEN** Desktop 查询服务端并展示当前白板，不被动建板
- **AND** 个人收起不影响其他参会者，可通过「返回白板」恢复

#### Scenario: 能力关闭
- **WHEN** 白板协作能力返回 `enabled:false` 或 503 `meeting_collab_disabled`
- **THEN** 共享选择器不显示白板选项
- **AND** Desktop 不提供单人白板，仍可选择桌面或窗口

### Requirement: 单板身份

Desktop SHALL 使用服务端返回的 `boardId` 作为协作白板唯一身份，SHALL NOT 用本机生成的 `whiteboardId` 调用协作接口。会议内已有未关闭白板时，Desktop SHALL 直接使用该板，SHALL NOT 创建第二块。

#### Scenario: 第二位参会者打开
- **WHEN** 另一位参会者打开白板，而会议已有未关闭的板
- **THEN** Desktop 打开同一 `boardId`，不新建板，也不出现板选择器

### Requirement: 增量同步与收敛

Desktop SHALL 维护「已确认场景」「待确认编辑」「正在编辑的草稿」三层状态，并按不透明游标分页拉取元素。Desktop SHALL 只在完整拉完一轮后把读取水位推进到 `throughRevision`，SHALL NOT 用写入回执或 IM 通知中的 `revision` 推进水位。远端页应用后 SHALL NOT 触发回写。

#### Scenario: 同版本被拆页
- **WHEN** 501 个元素同属一个 revision，或一页按 2 MiB 截断
- **THEN** Desktop 用 `nextCursor` 续读，最终元素不重不漏

#### Scenario: 丢失通知与晚加入
- **WHEN** IM 通知全部丢失，或新参会者在任意时刻加入
- **THEN** Desktop 仍通过轮询在有限时间内收敛到服务端场景

#### Scenario: 本地正在编辑
- **WHEN** 远端更新到达时用户正在拖拽或输入某个元素
- **THEN** 该元素的远端值延迟到交互结束后再应用，当前手势不被打断
- **AND** 远端应用不进入本地撤销历史，也不产生反向写入

### Requirement: 权限与状态

Desktop SHALL 独立同步白板 `status`，不使用元素 revision 变化推断状态。`locked` 时非创建者、非主持人 SHALL 只读；`closed` 或会议结束时 SHALL 关闭编辑器并提示导出；`meeting_session_invalid` 时 SHALL 停止同步并重新入会。

#### Scenario: 无笔迹写入时锁定
- **WHEN** 创建者锁定白板，期间没有任何元素写入
- **THEN** 其他参会者在 2 秒轮询内变为只读并看到提示

#### Scenario: 关闭白板
- **WHEN** 创建者关闭白板
- **THEN** 所有参会者的编辑器关闭或只读，并提示白板已关闭
- **AND** 会议本身继续

### Requirement: 生命周期与导出

Desktop SHALL 区分「关闭自己的白板窗口」「停止展示视频」「关闭白板」「结束会议」四种动作。关闭本地窗口 SHALL NOT 影响其他参会者；会议结束前 SHALL 提示导出，导出 SHALL 仍生成完整 `.excalidraw` 与 PNG。

#### Scenario: 创建者关窗
- **WHEN** 白板创建者关闭自己的白板窗口
- **THEN** 其他参会者继续编辑，服务端白板状态不变
