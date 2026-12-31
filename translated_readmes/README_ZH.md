<img src="../apps/app/public/apple-touch-icon.png" width="88" height="88" alt="JuggleWork" />

# JuggleWork 桌面版

**[下载客户端](https://jugglework.cn/#download)** · [从源码运行](#从源码运行) · [命令行工具](../apps/cli/README.md) · [服务端](../apps/server/README.md) · [English](../README.md) · [其他语言](README.md)

JuggleWork 是一款开源 AI 桌面应用。打开项目文件夹，选好模型，就能让 AI 智能体读取文件、浏览网页或运行终端命令。你可以在对话旁查看和修改结果，也可以把每周都要做的事整理成工作流。

## 快速上手

用两行会议纪要，试着让智能体生成一份待办清单。

1. [下载并安装 JuggleWork](https://jugglework.cn/#download)。官网提供 macOS 和 Windows 客户端，Mac 需运行 macOS 14 或更高版本。
2. 新建一个文件夹，在里面创建 `notes.md`，写入两条会议记录。

   ```markdown
   - 小梅负责在周五前发出修改后的方案。
   - 上线日期还需要找人确认。
   ```

3. 在桌面端选择这个文件夹作为本地工作区。选择已有模型、连接自己的模型提供商，或通过 Ollama 配置本地模型。
4. 新建会话，发送下面这段话。

   > 读取 `notes.md`，把待办事项、负责人和截止时间整理成表格，保存到 `actions.md`。原文没提到的信息写“待定”，保留原始会议记录。

在对话旁打开 `actions.md`，检查“发出方案”的负责人是否为小梅，“确认上线日期”的负责人是否为“待定”。

下次开完会，可以打开「工作流」，在「常用模板」里选择**提取会议待办**，换一份 Markdown 纪要试运行。

## 还能做什么

| 场景 | 用法 |
| --- | --- |
| 整理调研资料 | 用内置浏览器查阅多个来源，让智能体整理一份附有原文链接的简报。 |
| 修改办公文件 | 选中 Word 段落、表格单元格或幻灯片内容，直接描述要改的地方。 |
| 定期生成周报 | 从「生成工作周报」模板开始，用样例试运行，确认结果后设置定时运行。每次的输出都能在运行记录里查看。 |
| 接入团队工具 | 为工作区添加技能、插件和 MCP 服务。通过 JuggleWork Cloud 使用组织配置的模型提供商和共享资源。 |
| 跟进远程任务 | 连接远程工作区，查看会话进度，处理远程任务发来的权限请求。 |

### 权限与数据

使用本地工作区时，智能体在你的电脑上运行。如果选用云端模型或接入外部服务，提示词和相关文件内容仍可能发送给相应服务。处理敏感资料前，请先确认所选模型和工具适合处理这些数据。

选择「请求审批」后，你可以逐条处理运行时发出的权限请求。策略已允许的操作可以直接执行。开启「完全访问」后，系统会自动批准当前会话及其子任务中符合条件的新请求。系统权限和组织策略仍然有效。

## 从源码运行

准备好 **Node.js 24**（见 [.nvmrc](../.nvmrc)）、**pnpm 12.21.0**（见 [package.json](../package.json)）、**Bun 1.3.14**（见[桌面构建配置](../.github/workflows/build-electron-desktop.yml)）和 **Git LFS**。macOS 还需安装 Xcode Command Line Tools，用于编译 Swift 辅助程序。

在仓库根目录用 Bash 或 Zsh 执行以下命令。

```bash
git lfs install --local
git lfs pull
pnpm install --frozen-lockfile
pnpm dev
```

Git LFS 会拉取[本地 Office 引擎](../apps/desktop/resources/office-engine/README.md)。启动脚本会检查 [OpenCode 版本](../constants.json)，缺少对应版本时从 GitHub 下载，再构建共享类型和服务端，最后打开 Electron 窗口。开发版默认将数据写入 `~/.jugglework/jugglework-dev`。

只调试界面时，安装依赖后运行 `pnpm dev:ui`，打开 Vite 输出的地址（默认 `http://localhost:5173`）。要测试创建本地工作区等桌面功能，请运行 `pnpm dev`。

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm typecheck` | 检查 React 应用的 TypeScript 类型。 |
| `pnpm --filter @jugglework/desktop typecheck:electron` | 检查 Electron 代码的 TypeScript 类型。 |
| `pnpm test:e2e` | 运行端到端测试，需要能从 `PATH` 找到 `opencode`。 |
| `pnpm build:ui` | 构建 Web 界面。 |
| `pnpm build` | 构建桌面应用和界面，供后续打包使用。 |
| `pnpm build:cli` | 构建命令行客户端。 |

### 常见问题

- **5173 端口已被占用。** 运行 `PORT=5174 pnpm dev`，让 Vite 和 Electron 一起改用新端口。
- **测试报错 `spawn opencode ENOENT`。** 等 `pnpm dev` 准备好 OpenCode 后，在仓库根目录执行 `PATH="$PWD/apps/desktop/resources/sidecars:$PATH" pnpm test:e2e`。
- **开发版打不开 Office 文件。** 执行 `git lfs pull`，对照 [Office 引擎说明](../apps/desktop/resources/office-engine/README.md)检查平台支持情况和二进制文件大小。

## 项目结构与运行方式

打开本地工作区时，[Electron 桌面端](../apps/desktop)加载 [React 界面](../apps/app/src/react-app)，并在主进程内运行 [JuggleWork Server](../apps/server/README.md)。Server 负责启动和管理 [OpenCode](https://github.com/anomalyco/opencode)。使用远程工作区时，智能体在远程主机上运行。

- **在终端执行任务**可使用[独立 CLI](../packages/docs/start-here/standalone-cli.mdx)。完整的原生发行包自带 OpenCode，解压后请保留整个目录。
- **部署常驻服务**可参考[服务端指南](../apps/server/README.md)，为独立运行的 Server 配置 OpenCode 可执行文件。
- 使用过 `jugglework-orchestrator` 的用户可参考[旧版迁移指南](../packages/docs/start-here/migrate-from-orchestrator.mdx)。

## 获取帮助与参与开发

联系[产品支持](https://jugglework.cn/support/)时，请附上操作系统、应用版本和复现步骤。分享诊断报告或日志前，请先检查并移除敏感信息。

提交 PR 前，请阅读[仓库约定](../AGENTS.md)和[相关功能规范](../openspec/specs)，按 [PR 模板](../.github/pull_request_template.md)说明改动范围、验证步骤和结果。涉及界面改动时，请附上截图。

## 许可证

项目采用 [MIT 许可证](../LICENSE)。第三方组件沿用各自的许可证。
