# OpenWork 的可借鉴设计及适用边界

参考 different-ai/openwork 的公开源码快照 9fbdd99。下表说明源码表现和本产品取舍。Den Web 的工作流页面、Desktop 自动化与聊天分组属于不同入口，不能据此推断 OpenWork Desktop 提供可拖线的多节点编辑器。本文只引用产品行为，未引入其运行时、依赖或源码。

| 可核查的设计 | JuggleWork 采用方式 | 对应验收 |
|---|---|---|
| [工作流概览](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/ee/apps/den-web/app/%28den%29/dashboard/_components/workflow-overview-tab.tsx#L97-L188) 将运行、最近结果和流程说明组织在一起 | 已启用流程默认进「概览」。把最近尝试、成果日期、运行和编辑分开，技术信息按需展开 | 从通知进指定成果，从列表进概览，新草稿进编排 |
| [按类型生成表单](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/ee/apps/den-web/app/%28den%29/dashboard/_components/workflow-input-form.tsx#L27-L72) 建模必填项、类型和可选值 | 根据节点推导所需能力及参数，只问本次缺项。可移植定义仍用闭合类型，不增加自由脚本或任意 schema 执行 | 文件任务不出现双端参数，纯文本任务不强制关联项目 |
| [结果状态与版本模型](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/packages/types/src/workflows.ts#L6-L20)、[版本及运行快照](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/packages/types/src/workflows.ts#L84-L122) 区分未运行、最近成功和需处理 | 最近正式尝试和最近成功分开查询。失败时明确上一次成功的版本、范围和文件状态。试跑无权替换正式结果 | 旧正文不能标成本期成果，清理后不能留下失效引用 |
| [历史与计划](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/ee/apps/den-web/app/%28den%29/dashboard/_components/workflow-runs-tab.tsx#L59-L172) 展示触发来源、保存结果、版本及计划版本提示 | 绑定本机启用版本，更新前列出计划所用版本、模型和资源变更。查看旧记录时仍使用旧配置 | 试跑和导入不修改计划。启用改变下一次执行，原地重试不改 |
| [取消语义设计](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/docs/features/automation-atomic-cancellation/README.md#L1-L10) 区分排队、执行中和已结束，文档标明相关开关默认关闭 | 取消发出后先核对交付。已落盘的成功不能因迟到的停止请求改成失败 | 写入期间停止、退出和恢复使用同一回执规则 |

[OpenWork 自动化指南](https://openworklabs.com/guides/persistent-ai-agents) 区分本机与云端执行条件。JuggleWork 固定使用 Desktop，启用页明确设备和在线条件，Go 端不调度。[任务层级图提案](https://github.com/different-ai/openwork/issues/1763) 描述观察已有子任务关系，不能等同于可编辑工作流定义。

## 有意保留的差异

- 无需把每次结果做成新聊天。用户直接取回成果，故障定位到步骤，AI 提供待确认的改动。
- 不引入共享在线对象、云端运行回执、跨运行隐式记忆、可执行脚本或动态渲染代码。导入始终生成独立的未启用副本。
- 手动清理同时删除本机记录与独占材料，不能因保留结果摘要的参考设计而留下可还原历史。自动到期只回收中间材料，两种操作在文案和数据层均须区分。

## 工作区会话能否沉淀为工作流

- [Desktop 从提示创建工作流的演示脚本](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/scripts/demo/factory/beats/create_workflow_by_prompt.yaml#L1-L16) 描述由用户提出重复任务、先检查步骤再保存，计划独立设置。脚本标为草案并要求实机核实，不足以证明该入口已上线。
- [Den 工作流 API 测试](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/ee/apps/den-api/test/api/mcp-library-workflows.api.test.ts#L51-L68) 先执行脚本取得测试回执，再以回执创建工作流，按版本运行。[来源保留逻辑](https://github.com/different-ai/openwork/blob/9fbdd999f1545c694b52e5aeb6c1a2e6a7d561c2/ee/apps/den-api/src/workflow-authoring-receipts.ts#L169-L185) 关联经过测试的代码与摘要。此处证据指向经验证的执行逻辑，未显示直接把普通聊天全文转换为节点图。
- [自动化与持久代理](https://openworklabs.com/guides/persistent-ai-agents) 另行说明定时提示词和跨次记忆。会话分组、提示词定时触发、复用工作流是不同能力。

### JuggleWork 会话工作流

项目会话通过内置「生成工作流」技能生成本机方案。先预览步骤及材料，再由用户决定是否保存草稿、试运行与启用。项目和模型沿用当前会话，后续运行独立创建会话。具体规则见 [交互设计](ux.md#从项目会话提取工作流)。
