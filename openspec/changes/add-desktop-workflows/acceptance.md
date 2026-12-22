# 工作流验收

适用范围为 Desktop 的工作流界面、内嵌服务和个人定义同步接口。对应 [任务清单](tasks.md)、[交互原型](workflow.html) 和 [文件契约](contracts/README.md)。

## 验收结果

| 核对项 | 验收依据 |
| --- | --- |
| 1.1–1.3 契约、存储和主体 | 两份 v1 样例严格解码，重复键、未知字段、错接端口和非法字符拒绝。SQLite 按主体分区。切换账号后旧预览不能使用。 |
| 2.1–2.4 导航和编辑 | 导航测试覆盖置顶偏好、旧导航和深链。Electron 覆盖模板、目标生成、无效任务要求、即时编辑、改写与撤销。局部编排验证边界自动重连及越界拒绝。 |
| 3.1–3.3 分享和恢复 | 原生文件辅助函数验证超长文件和写入失败时清理临时文件。导出仅保留可移植定义。重名导入为未启用副本。导入预览有 15 分钟有效期。 |
| 4.1–4.3 调度和执行 | 复用自动化日历与间隔调度，覆盖夏令时、错过、重叠、手动补跑与重复请求。校验材料、文件日期、只读分页与合并记录来源。 |
| 4.4–4.6 交付和清理 | 核对恢复后仅移除本次临时硬链接，保留同名独立文件。确认超时、等待时停止、在途取消、目标重名、写入意图恢复、回执核对、30 天到期、符号链接与清理中断。外部原件和已保存成果保留。 |
| 5.1–5.3 双端集成 | 两个测试主体双向交换两份样例。新 SQLite 库从真实 Go 路由和临时 MySQL 拉取定义。关闭同步后本机执行可用。Electron 运行工作流页面及实际本机路由。 |
| 6.1–6.3 运行边界 | 成果按登记序号选择，旧运行晚完成不替代新成果。项目映射分开保存，单次切换不写回。模型提供方改变使旧预览失效且计划暂停。 |
| 6.4–6.5 同步边界 | 丢失回执后继续同步下一版。测试条件请求、详情缺失、删除标记、精确字符串修订。两端共同接受含 Unicode 和控制字符的 1 MiB 紧凑文件，超 1 字节拒绝。 |
| 6.6–6.7 概览与批量操作 | Electron 验证单栏成果及真实文件名。21 条试运行分两页，翻页与更改条件清空勾选，清理筛选结果包含两页。远端删除阻止新运行并保留未决交付。 |
| 7.1–7.2 局部与建议 | 键盘选择、补齐并行组、只发送选区及边界、凭据阻断、禁用工具、取消、过期和单次应用。严格校验生成计划和操作字段。 |
| 7.3–7.5 修复与优化 | 修复按运行、修订和尝试定位，仅格式故障提供改写。覆盖失效、互斥、依赖、空建议、跨版本编辑、原材料改变以及导出与同步中无诊断附加数据。 |
| 8.1–8.3 交互 | 验证任务要求改写前后对照、编辑后应用、撤销、Esc 还原焦点、折叠设置、键盘单选、计划开启和关闭，以及 760 × 640 窗口的设置与内容宽度。 |
| 用户路径与主题 | Electron 验证空白添加、只读连线、双端仓库链接及重复校验、补齐材料返回触发方式、修正文件名返回确认与取消、搜索清空、计划空态、直达最近运行和后台停止后的历史刷新。检查浅深色切换、两侧栏展开及窄窗口的画布、工具和操作区。 |
| 10.1–10.4 节点材料 | Electron 验证图片粘贴、预览、重复粘贴、文件和目录选取、目录过滤、拖入、关闭子弹窗、恢复默认、样本隔离及临时副本释放。模拟接收端检查图片消息、文件正文、目录匹配结果和未发送的排除项。运行测试覆盖原件变化、跨步隔离、重试冻结、快照变更拦截、PDF 与上下文预算、计划失效和定向清理。同步与分享检查请求中无本机材料。 |
| 9.1–9.3 对话 | 同一轮串行 AI 共享对话和默认模型。单独指定模型与独立执行互不绑定。新运行与测试隔离。失败回退至成功消息，清理只释放本次运行会话。 |
| 11.1–11.4 AI 工具和授权 | Electron 验证授权卡片、授权记忆、撤销、完全访问勾选和人工确认。运行测试验证项目隔离、重复回复、资源变化、命令不可记忆、计划停止、策略阻断、测试关闭工具、退出中止和清理保留精确授权。真实引擎验收覆盖文件读取的允许一次、拒绝和完全访问。 |
| 12.1–12.3 常用模板 | Electron 验证首页和新建弹窗的六个入口、点击后进入编排、同名副本、文本与文件输入差异、草稿无运行和待同步项、折叠与搜索及计划页隐藏。双端简报通过 JSON 导入继续验证。 |
| 14.1–14.4 项目会话与默认成果 | 本机工具按会话读取模板和附件。Electron 使用与默认模型不同的项目模型，验证卡片编辑、保存、刷新、试运行、授权确认、启用计划与正式运行。文件测试验证每次运行单独创建 outputs，历史清理保留成果。 |
| 15.1–15.5 单次运行详情 | 按执行尝试计数，验证执行位置与查阅位置分离、操作后状态和最终成果。内置周报模板覆盖串行 AI 和再次运行预填。 |

## 跨场景回归

- 日期目录冲突只消费一次计划，检查暂停状态、原件保护和无目录清理。更改计划时区后补跑仍沿用原时区和时刻，版本使用当前启用版本。云端单份定义下载失败后可重试，恢复为未启用草稿。
- React 验证连接刷新、同一授权修订、新请求和账号切换的通知次数。内嵌服务验证 410 后停止授权等待，拒绝迟到回复。
- Electron 在隔离的 SQLite 中注入错过的预约，由本机调度登记跳过，验证隐藏目录入口、补跑确认与原时区保存日期。设置已收到云端删除的状态后，验证移除本机副本、保留历史、清理最后一条记录及自动回到列表。Go 联调单独验证真实删除响应和跨设备同步。

## 自动化入口

从 Desktop 仓库根目录运行，依赖工作区已安装，并有 Bun、支持 node:sqlite 的 Node、Electron、OpenSpec。类型包应先构建。

```sh
(cd packages/types && node_modules/.bin/tsup)
(cd apps/server && node_modules/.bin/tsc -p tsconfig.build.json)
(cd apps/server && bun test --isolate src/workflows/runtime.test.ts src/automation src/session-read-model.test.ts src/session-permission-broker.test.ts src/session-permission-mode-store.test.ts src/session-permission-contracts.test.ts)
(cd apps/app && bun test --isolate tests/workflow-notifications.test.tsx tests/workflow-run-progress.test.ts tests/automation*test.ts tests/app-navigation*test.* tests/workspace-routes.test.ts tests/navigation-rail-icons.test.tsx tests/session-sync*test.ts tests/workspace-app-route.test.tsx tests/workspace-shell-actions.test.ts tests/desktop-notifications.test.ts tests/full-access-permission-prompt-gate.test.tsx tests/permission-approval-modal.test.ts tests/session-permission-modes.test.tsx)
(cd apps/app && node_modules/.bin/tsc --noEmit && node_modules/.bin/vite build)
openspec validate add-desktop-workflows --strict
```

内嵌服务回归 274 项通过。应用回归 293 项通过。Electron 与 Go 联调独立计数。构建通过，Vite 仍报告登录背景、卡片背景的运行时资源引用及分包告警。

Electron 验收需要图形会话与上方应用构建生成的主题样式。可把测试驱动安装到临时目录，不修改工作区依赖。

```sh
driver=$(mktemp -d)
npm install --prefix "$driver" --no-save playwright-core@1.66.1
NODE_PATH="$driver/node_modules" node apps/desktop/scripts/workflow-acceptance.cjs
```

节点材料专项覆盖 5 项 Go 工作流协议和契约测试、1 项 TestWorkflowDesktopMemoryRoundTrip 联调。联调使用 Desktop 临时 SQLite、真实 Go 中间件与内存仓储，检查跨账号副本、新设备恢复与含附件的请求白名单。MySQL 持久化由独立的 TestWorkflowDesktopRoundTrip 验收，需要专用测试库。单独运行 interop.test.ts 缺少回环服务时会跳过。服务端验收入口在 add-workflow-definition-sync 的 acceptance.md。

### 本机工具与授权

```sh
bun apps/server/tests/workflow-engine.ts /Applications/JuggleWork.app/Contents/Resources/sidecars/opencode
```

- OpenCode 1.19.6，独立 HOME、临时 SQLite 和项目目录。回环模型请求读取只存在于临时目录的标记文件。拒绝时未读到标记，工作流进入需要处理。允许一次后原运行成功，完全访问无人工答复也能读到标记。三项通过。
- Electron 使用测试引擎回复，覆盖前台实际按钮、状态、运行记录及本机撤销。桌面通知测试验证重要通知、详情链接和普通会话去重。静态原型在 Electron 验证按需授权、记忆、撤销和启用完全访问。
- Go 专项 6 项通过。Desktop 在本机设置完全访问和只读记忆后，真实 Gin 路由收到的定义仅含名称、节点与边。跨账号副本和全新 SQLite 恢复不含授权。
- 未连接付费模型、真实第三方连接器或外部账号。未对操作系统原生通知点击、真实 24 小时连续等待或第三方写入做实测。

### 工作流列表与编排

- 名称下仅展示草稿差异和同步异常。检查计划变更、任务要求修改后撤销、默认值恢复、同步失败后恢复及启用新版后的历史运行版本。
- 「更多操作」与触发按钮对齐，支持键盘操作。Esc 关闭菜单及取消删除后，焦点回到原行。云端已删除时不提供编排操作。
- 任务要求文本区初始高度 99 px，内边距为 0。切换节点时画布及设置栏边界保持不变。

### 单次运行详情

[运行中](workflow.html#run-progress) · [待授权](workflow.html#run-permission) · [待确认](workflow.html#run-review) · [重名确认](workflow.html#run-conflict) · [失败](workflow.html#fail) · [已完成](workflow.html#run-finished)

- 步骤投影覆盖倒序定义、双路并行、分支复用、同一步重试、重新确认、待核对、单步、跳过、中间材料回收及进程中断恢复。
- Electron 验收使用本地可控回答。对照执行器的真实尝试检查本步输入、任务要求、冻结材料、计时、查阅时后台结束、返回成果和文件浏览器入口。
- 模拟详情接口短时不可用并恢复，核对编辑内容保留。确认前创建同名原件，检查重新确认后的新旧文件内容和最终运行状态。
- 确认停止和继续、授权后恢复、确认前修改、从原记录重试、交付与再次运行分别检查。验证浅色、深色和窄窗口的可用操作。验收图中的按钮只包含正式业务操作。

## 测试边界

- 会话生成另用开发版 Desktop 及项目实际模型验证，覆盖技能引用、会话提取、补充 Markdown 材料、保存后恢复、真实只读输入试运行与查看结果。测试资料为虚构记录。正式启用、定时执行和文件交付使用隔离环境验证。

- 节点材料测试使用生成的图片和模拟剪贴板、拖放事件。PDF 仅校验文件消息与能力门禁，不验证真实供应商的文档识别。未重跑 MySQL 专项。
- Electron 使用实际 React 工作流页面、应用外框和构建后的主题样式，主导航预留 48 px。使用 Bun 工作流路由、临时 SQLite 及本机文件系统。原生选择框固定返回测试目录。AI 使用可复现的本地回答，GitHub 使用模拟分页响应。未发起外部模型计费或访问私人仓库。
- 恢复测试使用全新本机数据库，保留原安装和用户数据。覆盖重装丢失本机数据后的同步行为，未执行签名安装包卸载、安装、真实账号登录或线上部署。
- 任务按功能和回归风险验收。规格场景与自动化用例为多对多关系。验收不代表所有操作系统、模型供应商及计划周期均经实机长期运行。
