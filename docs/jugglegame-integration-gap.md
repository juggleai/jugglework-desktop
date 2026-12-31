# 游戏工坊：OpenGame 上游与 JuggleWork 桌面对照

核对基线：2026-12-13，JuggleWork Desktop `dev@d1a7df390`，本机参考仓库 `D:\workspace\github\opengame` 为 `main@bf4e9e422c66`。桌面实际迁入的模板固定于更早的上游 `bf90065fb7`，见[来源声明](../modules/juggleGame/NOTICE.txt)。本文以实际源码为准；[桌面集成方案](jugglegame-desktop-plugin.md)里的目标和验收计划不代表已经交付。

## 结论

桌面当前交付的是 **四模板工程、创意交接、隔离试玩、规则模拟、校验后导出** 的开发态闭环，不是上游 Studio 的等价物。创作、试玩、导出三条主链路在开发态都有端到端验收记录；剩下的差距集中在正式安装包验收、真实模型下的续改验收，以及上游拥有的多模板市场、素材生成、发布渠道与账号体系。

以下是逐项对照。标「已交付」的行都有对应代码与测试；标「差距」的行是本变更的边界，不是遗漏。

## 功能对照

| 能力 | 上游 OpenGame | JuggleWork 当前实现与差距 |
| --- | --- | --- |
| **从创意创建** | `GameProjects.create` 写入起始工程并返回交接指令，Studio 把任务交给可用的 Agent；草稿不等于游戏生成完成。 | 已交付：工坊空态可写下创意，按模板建草稿工程并生成交接提示词（`jugglegameDraft.ts`、`juggleGameHandoff.ts`），卡片状态从 `draft` 起算。差距：没有「保持空白从零写」的入口，起始工程始终来自四个模板之一。 |
| **用 AI 继续改** | Studio 能交接项目与用户要求，Agent 读写游戏文件并进行校验。真实生成依赖可用的 Agent / 模型。 | 已交付：11 个工坊工具（`jugglegame_list_games`、`get_game`、`read_file`、`write_files`、`update_meta`、`validate`、`playtest`、`simulate`、`capture_cover`、`export`、`set_status`）绑定工作区会话，经受管服务读写同一工程；写入受「见证修订」约束，服务外改动会被识别并阻断导出。差距：真实模型下的「同会话续改」验收（5.3/5.5）尚未在无头环境跑过。 |
| **模板与编辑** | 有多模板和按需获取机制，支持换皮、角色和参数；任意玩法调整通常由 Agent 改文件。 | 已交付：四个模板（`arcade-2d` 骨架、`tilt-temple`、`tidebreaker`、`arkanoid-blocks`），清单逐文件记 sha256，模板 id 只能命中清单；Agent 可直接写任意工程文件；工坊内的只读源码面板可浏览文件树并查看单个文件（含语法着色）。差距：没有模板市场、按需下载、导入外部工程与可视化编辑器——只读浏览不等于编辑。 |
| **项目与修订** | `GameProjects` 管理草稿、文件读写、校验等完整工程操作。 | 已交付：工作区独立目录 `<workspace>/JuggleGame/games/<id>/`，整棵树内容哈希构成修订（不再只覆盖 `game.json`），过期写入与导出均以 `GAME_REVISION_CONFLICT` 拒绝；`game.json` 带 `schemaVersion`，高于当前格式的工程只读。 |
| **试玩与校验** | 有 iframe 试玩、Chromium 自动试玩，以及对兼容 `logic.js` 的规则模拟；模拟不能替代真实浏览器试玩。 | 已交付：隔离 `WebContentsView`（sandbox、无 preload、独立虚拟源、CSP、同源 GET）；手动预览；预览尺寸可在自适应 / 手机竖屏 / 手机横屏之间切换（改的是上报矩形，不是缩放像素）；自动试玩按脚本动作跑并产出截图与按名失败码；`logic.js` 工程可做确定性规则模拟；`validate` 给出文件级提示。差距：没有上游的「上次可玩版本一键恢复」。 |
| **导出与发布** | 有 ZIP 打包及发布相关模块。 | 已交付：三种产物 —— `runtime+zip`（含 `LICENSE`/`NOTICE.txt`，不含卡片与设计）、`runtime+playable`（单文件，5 MiB 上限，CDN/视频/模块依赖按名拒绝）、`backup`（含 `game.json` 与 `PROJECT-BACKUP.txt`）；Agent 导出固定落在 `<root>/JuggleGame/exports/<id>/`。差距：没有公共分享、平台渠道导出与账号发布。 |
| **宿主与素材能力** | 有实际 Agent 适配和媒体任务，素材生成需可调用的模型通道。 | 已交付：本地工作区入口、侧栏固定、受管服务、原生预览、封面截图（16:9 / 9:16 按各自比例渲染）。差距：生图与音频生成未接入；插件开关仍是本机渲染器偏好，不是工作区独立配置。 |

## 差距清单（本变更不覆盖）

1. **正式安装包验收**：首启、进入工坊、创建、试玩、导出、更新与回退需要在打包产物与真机上跑，本机只有开发态与六个 Electron 冒烟记录（对应 11.3）。
2. **真实模型下的端到端验收**：`做一个 30 秒躲障碍的小游戏` → 生成 → 试玩 → 同会话改为 45 秒 → 玩法变化 → ZIP 离线运行，需要可用的模型会话（对应 5.3/5.5）。
3. **模板市场与按需获取**：上游有数百个模板 `game.json`，桌面只随包固定四个。
4. **素材生成**：生图、音频与角色替换依赖上游媒体通道，桌面未接。
5. **发布渠道**：可玩广告网络、抖音/微信小游戏与平台条款评审另开 change。

## 建议的实施顺序

1. **先补正式安装包验收。** 用打包产物在目标平台走完首启到导出，并验证升级保留工程、回退可读旧格式。
2. **再补真实模型闭环。** 把创作、续改、取消三条路径纳入自动回归：切工作区后旧任务不能写入新项目、停用后直接调用被拒、过期写入冲突、失败或取消保留上次可玩版本。
3. **最后扩生态。** 模板市场、生图/音频、渠道导出与社区都在发布链路稳定之后。

## 证据和验证边界

- 桌面：[能力规格](../openspec/changes/add-jugglegame-ai-studio/specs/desktop-jugglegame/spec.md)（尚未归档，现为变更内 delta）、[工坊页面](../apps/app/src/react-app/shell/juggleGamePage.tsx)、[持久化、快照和导出](../modules/juggleGame/projectStore.mjs)、[Electron 预览运行时](../apps/desktop/electron/juggleGameRuntime.mjs)、[资源打包](../apps/desktop/scripts/juggleGamePackage.mjs)、[打包配置](../apps/desktop/electron-builder.yml)。
- 上游（本次比较版本）：[`GameProjects`](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/game-projects.ts)、[Studio 的 Agent 交接](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/studio/src/motion/game/GameStudio.tsx)、[Agent 适配](https://github.com/nexu-io/opengame/blob/bf4e9e422c66/gateway/super-agent-adapters.ts)。
- 已跑的验证：六个 Electron 冒烟（主流程、试玩、模拟、封面、桥、导出）、`apps/desktop/scripts/juggleGameEndToEnd.mjs` 两条端到端（含 `logic.js` 与纯浏览器逻辑各一条，55 步）、模块层 98 条单测、界面测试 106 条、隔离层 6 条契约守卫、安全矩阵 8 条。以上都是开发态运行，不替代安装包与真实模型验收。
