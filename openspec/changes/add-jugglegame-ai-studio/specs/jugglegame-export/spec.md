# Spec Delta

## Purpose

定义 JuggleWork 游戏工坊的导出能力：导出前静态校验、HTML5 ZIP 与单文件可玩广告产物、工程备份与可运行包的区分、断网解压验收，以及许可与来源声明。多平台渠道导出不在本能力首版范围。工坊内部标识统一使用 `jugglegame`，上游名称只在来源与许可声明中出现。

## ADDED Requirements

### Requirement: Pre-export validation

导出前 MUST 对目标修订执行静态校验，检查入口脚本与样式缺失、被预览阻断的外部引用、可玩广告中的 CDN 依赖、以及计划文件缺失等告警。存在阻断级错误时 MUST 中止导出并返回具体文件与原因；仅有告警时 SHALL 允许导出并保留告警清单。

#### Scenario: Missing entry script

- **WHEN** 入口页引用的本地脚本不存在
- **THEN** 导出被拒绝，报告缺失文件路径与引用位置

#### Scenario: Blocked external reference

- **WHEN** 工程引用预览允许但分发包不允许的外部源
- **THEN** 该项作为阻断或告警按策略返回，导出结果附带说明

#### Scenario: Playable ad with CDN dependency

- **WHEN** 可玩广告工程引用 CDN 脚本或样式
- **THEN** 导出被拒绝，并提示改用本地素材

#### Scenario: Warnings only

- **WHEN** 工程缺少可选的计划文件或封面
- **THEN** 导出继续执行并返回告警清单，产物中不包含未提供的文件

### Requirement: Snapshot-consistent packaging

导出 MUST 使用与试玩相同的已校验快照，且 MUST 记录产物对应的修订号。导出过程中的写入 MUST NOT 修改工程文件；打包失败 MUST NOT 覆盖已有产物。

#### Scenario: Export after agent edit

- **WHEN** Agent 修改工程后立即导出
- **THEN** 产物内容与当前修订一致，报告返回该修订号

#### Scenario: Packaging fails

- **WHEN** 打包过程发生错误
- **THEN** 目标路径不留下部分文件，工程保持原状并返回失败原因

#### Scenario: Concurrent edit during export

- **WHEN** 导出进行中工程被修改
- **THEN** 导出产物仍对应开始时的修订，界面提示存在更新修订

### Requirement: HTML5 archive export

工坊 SHALL 能导出可在本地静态服务下离线运行的 HTML5 ZIP，包含入口页、脚本、样式与相对素材，并包含第三方许可与来源声明文件。ZIP MUST 不包含宿主令牌、绝对路径、工程内部元数据或未授权素材。

#### Scenario: Offline play after unzip

- **WHEN** 用户解压导出的 ZIP 并用本地静态服务打开入口页
- **THEN** 游戏在断网环境下可运行，素材齐全且行为与试玩一致

#### Scenario: Archive contents are inspected

- **WHEN** 检查导出 ZIP 的文件清单
- **THEN** 其中只有可运行文件与许可声明，没有卡片内部字段、试玩截图目录或宿主路径

### Requirement: Single-file playable export

当工程标记为可玩广告时，工坊 SHALL 支持导出单文件 playable HTML，内联必要的脚本、样式与素材，并满足体积上限。超出上限或无法内联的媒体 MUST 使导出失败并给出实际体积。

#### Scenario: Playable ad under limit

- **WHEN** 可玩广告工程满足体积与依赖约束
- **THEN** 工坊导出单个 HTML 文件并报告体积与修订号

#### Scenario: Playable ad over limit

- **WHEN** 内联后体积超过上限
- **THEN** 导出失败并报告实际体积与上限，不生成残缺文件

### Requirement: Project backup separation

工坊 SHALL 区分「工程备份」与「可运行包」两种产物。工程备份用于迁移与继续编辑，可运行包用于交付；导出可运行包 MUST NOT 隐含同时产出工程备份，反之亦然。

#### Scenario: Export runnable package

- **WHEN** 用户选择导出可运行包
- **THEN** 产物只含运行所需文件，项目继续留在工作区供编辑

#### Scenario: Export project backup

- **WHEN** 用户选择导出工程备份
- **THEN** 产物包含卡片元数据与设计文件，并标注不可直接作为分发件

### Requirement: Post-export verification

导出完成后 SHALL 提供可核对的产物摘要，包含修订号、文件数量、体积、校验结论与目标路径。工坊 MUST NOT 声称已验证正式安装包或平台发布状态。

#### Scenario: Export completes

- **WHEN** 导出成功
- **THEN** 界面显示修订、文件数、体积与保存路径，并保留可再次打开的入口

#### Scenario: Claims about publication

- **WHEN** 用户询问导出是否等同已发布
- **THEN** 工坊明确说明导出产物仅用于本地运行或交付，不代表任何平台发布或商店审核通过

### Requirement: Licensing and provenance in artifacts

导出产物 MUST 携带与所用模板、字体和素材一致的许可与来源声明，并 MUST 与随包清单记录一致。缺少来源信息的素材 MUST NOT 进入导出产物。来源声明 SHALL 使用上游项目的正式名称，工坊自身标识使用 `jugglegame`。

#### Scenario: Template-derived export

- **WHEN** 工程由第三方模板副本派生
- **THEN** 产物包含该模板的许可与来源声明文件

#### Scenario: Unverified asset

- **WHEN** 素材缺少来源记录
- **THEN** 导出把该项列为阻断问题，要求补充来源或替换素材
