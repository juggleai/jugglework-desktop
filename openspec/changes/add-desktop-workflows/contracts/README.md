# JuggleWork Workflow v1

[文件 Schema](workflow-v1.schema.json) 使用 JSON Schema 2020-12。可直接检查 [双端发布简报](release.workflow.json) 和 [提取会议待办](minutes.workflow.json)。导出为 UTF-8 无 BOM 的 .workflow.json。文件包含 format 和 definition。云端 PUT 仅接收 definition，协议版本通过 X-Workflow-Format 传递。format、工作流 ID、revision 均为协议元数据。

## 形状约束

1. 文件及定义请求各自最多 1 MiB，拒绝重复键、非 UTF-8、额外字段、非对象根、未知版本。id 在同一图内唯一且稳定，非文件系统路径。展示名 1–80 个 Unicode 码点，提示词 1–16000 个，均不允许纯空白。节点 3–64，连线 2–128。脚本、任意工具参数、连接器配置、坐标、时间表、模型、独立对话选择、会话 ID、历史消息、真实值不在契约中。手填字符串需在分享前人工检查。
2. 节点包含 id、kind、name、rules。仅 agent 要求 prompt。每类 rules 闭合，未用时为 {}。agent.outputName 是输出显示名，连线只按 id 和端口标识。readPR 的 platform 是输入角色，readFile 的角色由 id 指定。end 文件名和落盘位置从本机绑定取得。
3. 边的 from、out、to、in 依次表示来源节点、输出端口、目标节点、输入端口。顺序不影响执行。按目标节点和输入端口拒绝重复连接。节点数组、边数组的顺序不表达依赖。检查悬空边、自连、重复 ID、循环、不可达节点及不能汇入唯一 end 的节点。
4. 通过 Schema 后运行下列语义检查。Desktop 与 Go 用同组正反例。拒绝未知类型，无自动修复。编辑期允许不完整草稿，分享、同步及启用必须校验通过。

## 首版图语法

| 来源及输出 | 目标及输入 | 数量及内容 |
|---|---|---|
| start.context | readPR.context | Android、iOS 各一个，接收同一时间范围 |
| readPR.items | 首个 agent.android 或 agent.ios | 端口与平台一致，每路一份完整清单，全部成功才开始 |
| start.context | readFile.context → readFile.text 接入首个 agent.text | 单一 Markdown 来源 |
| start.context | 首个 agent.context | 无读取节点时使用本次文本参数或固定任务 |
| agent.document | 下个 agent、check、review 或 end 的 document | 正文，release 还带 sections 和只读来源索引 |
| check.document | review.document 或 end.document | 已校验正文及来源索引 |
| review.document | end.document | 绑定确认过的正文及目标 |

唯一 start 后从以上三种来源选一，至少一个 agent，接零或一个 check、零或一个 review、唯一 end。除双端并行外均为单链。双端链所有 agent 使用 release，其他使用 text。check 仅用于 release。后续 agent 不得生成新的来源索引。review 修改后重新执行必要校验。check 只能读 document 内随正文传入的原始索引，不通过画布上不存在的隐藏边取数据。首次插入双端模板时自动生成两路连线，不要求手写端口。

## 运行时类型

- context 由 Desktop 展开，包含本次参数、时区和半开时间段。工具按本机节点绑定解析文件或仓库，只传所需字段。
- items 为 {repoId, number, title, summary, mergedAt, url} 数组。来源键为 repoId 加 number。release 的 sections 每项含 text、platforms、sourceIds，程序从索引渲染真实链接。text 为非空正文。二者均由 Desktop 渲染可保存的 Markdown。
- end 以原子写入或等效可核验回执返回实际路径、字节数和摘要。所有实际输入输出与回执只保留本机。

## 负例与预期

| 对样例作单一修改 | 拒绝阶段 |
|---|---|
| format 改为 v2 | 版本，提示升级 |
| 在 definition 附加 schedule、runId 或在 rules 塞 providerId、path | 结构，指出字段路径 |
| 删除 agent.prompt 或加入空白提示词 | 结构，指出节点 |
| 复制节点 ID、交换 android 与 ios 端口、反向连边、插入孤点、让两路写入同一端口 | 图校验，指出节点与端口 |
| 将 minutes 的 output 改为 release，或在其末尾加 check | 语义，指出缺少双端来源 |
| 缺少本机账号或输出位置 | 允许导入草稿，阻止启用，提示补齐 |

JSON 内容始终作为数据处理。浏览预览时无需工具授权。接收方生成新的工作流 ID，节点 ID 仅在副本内有效，所有绑定键包含工作流 ID。

## 端间一致性

- 字节上限均为 1048576。传输或导入时先检查原始字节，再检查规范紧凑文件。文件采用 format、definition 的顺序，定义按 name、nodes、edges，属性顺序不影响大小。UTF-8 无 BOM，无缩进和尾换行。保留非 ASCII、斜杠和 HTML 字符，双引号及反斜杠用 JSON 转义。控制字符按 JSON.stringify 的短转义或六字符 Unicode 转义编码。不接受未配对代理码点。大小检查包括两层大括号与 format。手工缩进导致文件超限时可提示使用紧凑 JSON 后重选。
- 图比较忽略对象键顺序及节点、连线数组顺序；按节点 id 和 (from,out,to,in) 的字符串顺序对齐，比对全部字段和完整文本，不自动 trim、改写提示词或变更 ID。校验器按 Unicode 码点计数，空白按照 Schema 的 ECMAScript 空白集合。所有数字规则均为固定枚举值。拒绝重复 JSON 键，包含转义后相同的键名。
- 开始节点不保存用户材料。start → agent 直连时 context 可包含一次性文本，留空按固定提示词执行。手动运行可填写或覆盖本机默认文本。计划只用已确认的本机默认值；若用户设置「每次运行前填写」则文本必填，清空默认且不允许开启计划。副本没有本机文本、填写偏好或上次输入，导入后须重新检查。readFile 与 readPR 从各自绑定推导参数，不读取此文本。
- end.onConflict=suffix 生成候选目标。未确认的运行可以按序号避让。人工确认绑定确切路径、正文和主体；确认后才发现重名时返回重新确认，禁止改名后静默写入。

### 工具权限的本机边界

AI 节点可按本机配置调用工具。toolMode、onPermission、grants、revokedThrough、permission、decisions 和工具调用结果只属于 Desktop，不增加 v1 的节点字段。复制或同步定义不等于允许执行。详细接口和运行状态见 design.md 的「AI 工具、授权与撤销」。
