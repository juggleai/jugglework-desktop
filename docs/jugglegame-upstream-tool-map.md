# 上游游戏工具名映射表

本表只存在于文档层，用于维护者对照上游 `OpenGame`（`openmotion_game_*`）与桌面端已注册的 `jugglegame_*` 工具。**上游名称不出现在随包技能、交接文本、工具描述与界面文案中。**

映射基线：上游 `shared/game-tools.ts`（`main@bf4e9e422c66`）与桌面已迁代码 pin `bf90065fb7`。

## 已注册

| 上游 | 桌面端 | 说明 |
| --- | --- | --- |
| `openmotion_game_get` | `jugglegame_get_game` | 只返回工程卡与最近结论；资产清单、模板列表未迁移 |
| — | `jugglegame_list_games` | 上游由 `get` 兼任；桌面端拆成独立只读工具，不读工程文件 |
| `openmotion_game_read_file` | `jugglegame_read_file` | 上限 16 MiB；超过 256 KiB 文本截断并标记 `truncated`，二进制转 base64 |
| `openmotion_game_write_files` | `jugglegame_write_files` | 单批 8 MiB / 200 路径；`game.json` 等元数据拒绝写入 |
| `openmotion_game_update_meta` | `jugglegame_update_meta` | 只保留标题与创意，封面、i18n、投放位等字段未迁移 |
| `openmotion_game_validate` | `jugglegame_validate` | 入口页、引用资源、工程卡三类静态检查 |
| `openmotion_game_set_status` | `jugglegame_set_status` | 置 `ready` 前强制要求当前修订校验通过 |
| `openmotion_game_create` | 无工具 | 由工坊界面的创意创建完成（`create` 动作），会话里不重复建工程 |

## 未注册（延期，需要宿主能力）

| 上游 | 计划 | 前置 |
| --- | --- | --- |
| `openmotion_game_playtest` | 第 7 章自动试玩 | 离屏渲染视图、脚本输入、就绪与断言 |
| `openmotion_game_simulate` | 第 8 章规则模拟 | `logic.js` 受限执行环境 |
| `openmotion_game_capture_cover` | 第 8 章封面 | 截图与尺寸/空白校验 |
| `openmotion_game_tune` | 仅界面 | 调参写 `game.json`，不开放给 Agent |

## 不注册（能力边界）

| 上游 | 理由 |
| --- | --- |
| `openmotion_game_publish` | 发布到本地市场属发行动作，Agent 不持有 |
| `openmotion_game_community` | 社区发帖 |
| `openmotion_game_compliance_audit` | 合规审计 |
| `openmotion_game_wechat` | 渠道打包（另开 change） |
| `openmotion_game_trailer` | 视频生成流水线，不在游戏工坊范围内 |

工具白名单由 `apps/server/src/opencode-plugins/jugglework-jugglegame.test.ts` 精确断言：新增工具必须先改测试，否则构建失败。

## 语义差异备忘

- 上游 `write_files` 用 `path` 字段，桌面端用 `name`；两者都要求工程相对路径。
- 上游允许 100 个文件/批，桌面端 200 个路径/批、8 MiB/批。
- 上游 `status` 只接受 `building|ready|failed`，桌面端另有 `draft`（新建未动）。
- 上游以 `publish/`、`trailer/` 目录分隔产物，桌面端由导出链路生成 ZIP，目录里不保留产物。
- 上游 `window.__omGame` 与 `logic.js` 导出签名刻意保留，未改名。
