# Spec Delta

## Purpose

定义 JuggleWork 游戏工坊的试玩能力：手动沙箱试玩、脚本化自动试玩、自检钩子契约、规则模拟、封面截取，以及各类证据与修订号的绑定和降级报告，使「试玩通过」的含义始终明确。工坊内部标识统一使用 `jugglegame`；游戏侧契约（`window.__omGame`、`logic.js`、`GAME_*` 错误码）沿用上游形状以保证已纳入模板可用。

## ADDED Requirements

### Requirement: Sandboxed manual playtest

手动试玩 SHALL 在独立沙箱视图中运行工程快照，页面 MUST 使用与宿主不同的源，且不加载 Electron preload、宿主令牌、模型或工具接口。试玩 MUST 只读取当前修订的可玩文件，拒绝路径穿越、符号链接与超出体积上限的文件。

#### Scenario: Playing an edited game

- **WHEN** 用户重新载入已修改的可玩工程
- **THEN** 沙箱视图从新修订快照加载入口页与相对素材，界面显示该修订对应的试玩状态

#### Scenario: Game requests host capability

- **WHEN** 游戏页面尝试打开新窗口、触发下载、请求权限或访问非本工程源
- **THEN** 这些请求被拒绝，游戏仍在沙箱内运行

#### Scenario: Oversized or linked file

- **WHEN** 工程中存在超限文件或指向工程外的链接文件
- **THEN** 快照构建失败并报告具体文件，不以空内容或外链内容替代

### Requirement: Self-test hook contract

新创建或被修改玩法的工程 MUST 暴露 `window.__omGame.runSelfTests()`，返回非空的命名断言集合，每项包含是否通过与可选说明，覆盖启动就绪、核心输入与规则转移、胜负与重开、以及有限状态（无 `NaN`、无控制台错误）。缺失、格式非法或失败的断言 MUST 使自动试玩失败，并给出失败断言名。该钩子名属于游戏侧契约，SHALL 保持不变以兼容已纳入的模板。

#### Scenario: Game exposes valid self-tests

- **WHEN** 自动试玩要求执行自检并加载了实现了钩子的工程
- **THEN** 试玩报告列出每个断言的名称、结果与说明，全部通过时该项通过

#### Scenario: Game lacks the hook

- **WHEN** 要求执行自检但工程未实现该钩子
- **THEN** 自动试玩以自检缺失失败，并提示需要补充的钩子契约

#### Scenario: Self-test assertion fails

- **WHEN** 某个断言返回未通过
- **THEN** 报告标记该断言为失败并阻止把工程标记为已验证

### Requirement: Scripted automated playtest

自动试玩 SHALL 在独立的离屏渲染环境中加载与手动试玩相同的快照，按脚本执行键盘、鼠标、等待、截图、连续帧与动作分发输入，等待就绪阶段结束后再应用脚本。试玩 MUST 校验关键同源资源加载、画面非纯色、以及脚本输入后的画面或状态响应，并把结果绑定到被测试的修订号。

#### Scenario: Automated run on a playable build

- **WHEN** 用户或 Agent 对一个可玩工程发起自动试玩
- **THEN** 工坊返回通过或失败的断言集合、截图路径与对应修订号

#### Scenario: Blank screen

- **WHEN** 加载后画面为纯色或与空白帧一致
- **THEN** 试玩以空白画面失败并给出截图证据

#### Scenario: Missing critical asset

- **WHEN** 入口页引用的关键同源素材无法加载
- **THEN** 试玩以资源加载失败返回，并指出缺失资源

#### Scenario: No response to scripted input

- **WHEN** 脚本执行了输入但画面与状态均无变化
- **THEN** 试玩以无视觉响应失败；若未提供脚本输入，只产生非阻断提醒

#### Scenario: Oversized or excessive scripts

- **WHEN** 输入的脚本或动作数量、时长超出限制
- **THEN** 工坊拒绝该次请求并返回合法的输入示例

### Requirement: Rule simulation for logic modules

当工程包含 `logic.js` 时，工坊 SHALL 支持在受限执行环境内进行确定性规则模拟，支持空闲与参考路线，输出是否终局、胜者、最终 tick 与受限数量的时间线快照。模拟 MUST NOT 修改工程文件，且 MUST 明确标注其不证明渲染或可玩性。

#### Scenario: Reference route wins

- **WHEN** 对含 `logic.js` 的工程运行参考路线模拟
- **THEN** 返回终局结果与时间线摘要，并在报告中标注这是规则证据而非渲染证据

#### Scenario: Idle route does not win

- **WHEN** 对同一工程运行空闲路线模拟
- **THEN** 结果为未获胜，且与参考路线结果一并呈现

#### Scenario: Simulation requested without logic module

- **WHEN** 工程没有 `logic.js` 却请求规则模拟
- **THEN** 工坊拒绝模拟并建议使用自动试玩

#### Scenario: Simulated rule failure

- **WHEN** 规则脚本抛出异常或产生非有限状态
- **THEN** 模拟失败并返回可定位的错误信息，工程文件保持不变

### Requirement: Cover capture

工坊 SHALL 支持从真实运行画面截取封面，横屏工程输出 16:9，竖屏工程输出 9:16，并把封面写入工作区的封面目录、登记到卡片元数据；写入工程树会改变修订、使刚通过的证据过期，因此封面 MUST NOT 属于工程文件。纯色或空白截图 MUST 被拒绝，不得作为封面写入。

#### Scenario: Capture a landscape cover

- **WHEN** 用户对可玩横屏工程触发封面截取
- **THEN** 工坊从游戏画面截取 16:9 图像，写入工程并登记为封面

#### Scenario: Blank capture

- **WHEN** 截取结果为纯色或空白
- **THEN** 工坊拒绝写入并提示先修复画面问题

### Requirement: Evidence binding and degraded reporting

每类试玩结果 SHALL 记录被测试的修订号、执行环境、耗时与失败原因，并与工程当前修订比较。当执行环境不可用（离屏渲染或 GPU 不可用）时，试玩 MUST 返回明确的降级状态与真实原因，MUST NOT 报告为通过。界面 SHALL 区分「人类操作」「自动试玩」「规则模拟」三类证据。

#### Scenario: Revision changed after playtest

- **WHEN** 试玩结果记录的修订与当前修订不同
- **THEN** 界面把该结果标记为过期，并要求重新试玩后才能作为验证证据

#### Scenario: Renderer unavailable

- **WHEN** 自动试玩环境无法启动或无头渲染失败
- **THEN** 工坊返回未验证环境状态与原因，界面显示「未验证」而不是「通过」

#### Scenario: Three evidence kinds are shown separately

- **WHEN** 工程同时有手动试玩、自动试玩与规则模拟结果
- **THEN** 界面分别展示三者的结论与时间，不合并成单一「通过」标记
