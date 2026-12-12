# Spec Delta

## Purpose

定义 JuggleWork 游戏工坊的创作能力：从创意或模板建立工程、把工程绑定到工作区会话、让 Agent 经受控工具写入工程，并在整树修订、状态机与来源约束下把草稿推进到可试玩版本。工坊内部标识统一使用 `jugglegame`。

## ADDED Requirements

### Requirement: Two creation entries

游戏工坊 SHALL 同时提供「创意创建」与「模板创建」两条入口。创意创建 MUST 建立独立的单机工程目录并写入可运行的起始工程；模板创建 MUST 复制模板为独立可编辑副本，两个入口产生的工程 SHALL 使用同一项目模型、同一状态机与同一可玩快照口径。

#### Scenario: Create a game from a written idea

- **WHEN** 用户提交一句创意并要求创建游戏
- **THEN** 工坊在 `<workspace>/JuggleGame/games/<gameId>/` 建立工程，写入可运行的起始 `index.html` 与卡片元数据，状态为 `draft`，并把该工程加入项目列表

#### Scenario: Create a game from a curated template

- **WHEN** 用户从模板库选择一个模板并要求创建副本
- **THEN** 工坊复制模板全部可玩文件与素材到新工程目录，`remixOf` 记录模板来源，原模板保持只读且不被修改

#### Scenario: Creation runs without a model

- **WHEN** 当前没有可用模型或用户选择只复制模板
- **THEN** 工程创建与试玩仍然可用，工坊不要求先完成一次模型调用

#### Scenario: Creation fails midway

- **WHEN** 写起始工程过程中发生错误
- **THEN** 半成品目录被删除且不出现在项目列表中，已有工程不受影响

#### Scenario: Legacy workspace directory is present

- **WHEN** 工作区中只有改名前的旧工程目录
- **THEN** 工坊按迁移策略接管为新的工程根目录并列出原有项目，迁移失败时保留旧目录并提示，不静默丢弃

### Requirement: Bound authoring session

工坊 SHALL 把创作请求交给当前工作区的 JuggleWork 会话，并维护 `workspaceId + sessionId + gameId` 绑定。交接内容 MUST 包含工程身份、工程摘要、本次用户请求与可用工具清单；模型选择、流式输出、取消和权限确认 SHALL 复用宿主现有会话能力，模型凭据 MUST 留在宿主。

#### Scenario: First creation handoff

- **WHEN** 用户从创意入口提交请求
- **THEN** 宿主为该工作区创建或恢复会话，注入工程身份与请求，并记录绑定；工坊显示进行中状态与进入该会话的入口

#### Scenario: Continue an existing project

- **WHEN** 用户重新打开一个已有绑定的工程并要求继续修改
- **THEN** 工坊恢复原绑定会话而不是新建会话，并在交接中带上当前修订与最近一次试玩结论

#### Scenario: Workspace switches during a task

- **WHEN** 用户在任务进行中切换到另一个工作区
- **THEN** 旧会话任务不得写入新工作区的工程，工坊按新工作区重新建立绑定

#### Scenario: Handoff without an embedded conversation panel

- **WHEN** 工坊无法在当前页面内嵌会话视图
- **THEN** 工坊跳转到已绑定的会话页并保留返回工坊的入口与绑定状态，不以占位对话替代真实会话

### Requirement: Single-writer tool bridge

Agent 写入游戏工程 MUST 经工坊注册的 `jugglegame_*` 工具进入同一游戏服务，与界面操作共用同一写入队列和修订号。工具桥 MUST 从受信会话上下文解析当前工作区与绑定工程；无法解析工作区、工程不在绑定集合内或会话无权访问该工作区时 MUST 拒绝调用。

#### Scenario: Agent writes files of its bound game

- **WHEN** Agent 对绑定工程调用写文件工具
- **THEN** 服务在一次原子操作内写入或删除指定文件并推进修订，界面试玩随之加载新内容

#### Scenario: Agent targets another workspace project

- **WHEN** Agent 传入不属于当前绑定集合的工程编号
- **THEN** 工具返回拒绝，且目标工程不被读取或写入

#### Scenario: Agent and UI write at the same time

- **WHEN** 界面保存操作与 Agent 写入几乎同时发生
- **THEN** 两个写入按队列串行执行，后到者基于过期修订时收到冲突，而不是部分覆盖

#### Scenario: Tool naming boundary

- **WHEN** 检查 Agent 可见的工具清单与用户可见的回复
- **THEN** 工具清单只包含 `jugglegame_*` 名称，用户回复中不出现上游工具名、内部文件路径或服务端实现细节

### Requirement: Whole-tree revision conflicts

工程修订 SHALL 代表整棵工程树的内容摘要，覆盖卡片元数据、可玩源码、样式、相对素材与设计文件。写入请求 MUST 携带期望修订；修订不匹配 MUST 返回冲突结果并附带当前修订，调用方必须重读后再写。仅修改非可玩辅助文件 MUST NOT 改变可玩状态，但仍 SHALL 推进修订。

#### Scenario: Stale write after agent edit

- **WHEN** 界面基于旧修订提交参数保存
- **THEN** 服务返回冲突，界面提示工程已变化并要求重新打开后再保存，文件内容不被覆盖

#### Scenario: New script and asset are loaded

- **WHEN** Agent 新增 `game.js`、样式表与素材文件
- **THEN** 修订变化，试玩与导出快照都包含这些新文件

#### Scenario: Auxiliary-only change

- **WHEN** 写入只涉及设计说明或试玩截图目录
- **THEN** 已可玩状态不变，修订仍推进，后续基于旧修订的写入返回冲突

#### Scenario: External file change is detected

- **WHEN** 工程文件在服务之外被修改
- **THEN** 下一次读取或写入识别为外部修改并报告，导出前要求用户确认以哪一版本为准

### Requirement: Draft-to-playable lifecycle

工程 SHALL 具有 `draft`、`building`、`ready`、`failed` 状态。写入可玩源码 MUST 把已就绪工程转为 `building`；只有静态校验通过且最近一次试玩证据对应当前修订时，用户或 Agent 才 SHALL 能把工程标记为 `ready`。`ready` MUST NOT 被解释为已发布或已通过人类可玩性验收。

#### Scenario: Editing a ready game

- **WHEN** 对一个 `ready` 工程写入可玩源码
- **THEN** 状态回到 `building`，界面显示需要重新验证

#### Scenario: Marking ready without evidence

- **WHEN** 工程当前修订没有对应的校验与试玩证据
- **THEN** 工坊提示缺失的验证项，且不自动把工程标为 `ready`

#### Scenario: Cancelled or failed generation

- **WHEN** 会话任务被取消或模型失败
- **THEN** 工程保留最近一次可玩修订，状态与失败原因可见，用户可以继续从该修订修改

### Requirement: Curated template library with provenance

模板库 SHALL 只展示随包交付且通过清单校验的模板，并显示名称、类型、横竖屏、是否含规则模块与来源标注。每个模板 MUST 在清单中记录上游路径、上游修订、许可证与文件哈希；构建时哈希不符或文件缺失 MUST 使构建失败。模板本身 MUST 保持只读。来源标注 SHALL 以「上游来源」呈现，不作为工坊内部标识。

#### Scenario: Listing templates

- **WHEN** 用户打开模板库
- **THEN** 工坊列出清单中通过校验的模板，并区分横屏、竖屏与含 `logic.js` 的规则型模板

#### Scenario: Tampered template resource

- **WHEN** 打包资源的模板文件哈希与清单不一致
- **THEN** 工坊拒绝启动模板库并报告校验失败，不加载未校验内容

#### Scenario: Template copy stays read-only

- **WHEN** 用户在模板副本上修改文件
- **THEN** 只有副本工程变化，模板源文件保持不变

### Requirement: Authoring skill and tool vocabulary

创作必须遵循随包提供的游戏创作技能：先建立可玩循环，再暴露自检钩子，再验证，最后交付封面与元数据。技能与被映射的工具名 SHALL 在交接时提供给会话；面向用户的回复 MUST 使用用户语言描述玩法与操作，不暴露技能名、工具名或工程内部路径。

#### Scenario: Skill is included in handoff

- **WHEN** 宿主为一次创作或续改建立会话上下文
- **THEN** 上下文包含与当前工程类型相关的游戏创作指引和允许的工具清单

#### Scenario: Agent reports completion

- **WHEN** Agent 完成交付
- **THEN** 回复包含玩法、操作方式与后续可调项，且不声称执行了未运行的校验或试玩
