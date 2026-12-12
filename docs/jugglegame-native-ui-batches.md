# 游戏工坊原生交互补齐（方案 C）

对照上游 Studio 的能力缺口，选定「不移植 Studio、原生实现」后分两批补齐可交互部分。两批均已完成，未改动冻结项（`jugglegameLayout.ts` 的遮挡契约、`projectStore.mjs` 的修订判定）。

- 批次一：设备框 + 尺寸切换
- 批次二：只读文件树 + 代码面板

---

## 批次一：设备框 + 尺寸切换

### 为什么不能靠 CSS 缩放

预览是 Electron `WebContentsView`，宿主给它一个真实矩形。用 `transform: scale()` 包一层只会把「假手机」画在屏幕上，沙箱里 `innerWidth/innerHeight` 仍是整块画布——竖屏游戏会按横屏排版。所以尺寸切换必须改变**上报给宿主的矩形本身**。

### 改动

| 文件 | 变化 |
| --- | --- |
| `apps/app/src/react-app/shell/jugglegameDevice.ts`（新增） | `JUGGLEGAME_DEVICES`（390×844 / 844×390）、`JUGGLEGAME_DEVICE_CHIPS`（含字面量 i18n 键）、`juggleGameStageRect(area, device)`、`juggleGameDeviceById(id)`。纯函数，零 React 依赖 |
| `apps/app/src/react-app/shell/juggleGamePage.tsx` | 新增 `device`/`stage` 状态、`stageArea` 容器、设备条（`data-testid="jugglegame-device"`）、视口 `data-testid="jugglegame-viewport"` 并按其宽高定位；设备条与视口分离 |
| `apps/app/src/i18n/locales/*.ts`（10 个） | `jugglegame.device`、`device_fit`、`device_portrait`、`device_landscape` |
| `apps/app/tests/jugglegame-device.test.ts`（新增） | 12 条：舞台适配的边界、预设尺寸、设备条位置、依赖数组 |

### 行为

- `fit`（默认）= 无边距，整块舞台就是视口，与改动前一致；`portrait`/`landscape` 按 `24px` 内边距等比缩小，`scale` 上限为 1（不放大，不虚构像素）。
- 零面积、`null` 设备、非法预设都返回 `{0,0,0}` 或回退到 `fit`，不会算出负数宽高。
- 切换尺寸 → `stage` 变化 → 视口元素尺寸变化 → 既有 `ResizeObserver` 上报新矩形，宿主视图跟着变。**上报的仍是 `viewport` 元素**，布局契约未动。
- 设备条位于视口**之上**、状态栏之上；`aria-pressed` + `role="group"` + `aria-label` 已标注。

---

## 批次二：只读文件树 + 代码面板

### 服务侧：只读清单

`open` 会把整棵工程读成字节，32 MiB 上限的工程会卡住面板。因此新增一个只读动作：

- `modules/juggleGame/projectStore.mjs`：`{ kind: "files", id }` → `{ project, listing: [{ name, bytes }] }`。只列「预览真正加载的文件」（复用 `isPlayable`：排除 `game.json`、`.md`、点文件），按名排序，**不返回任何字节**。
- `apps/desktop/electron/juggleGameRuntime.mjs`：`files` 与既有 `file` 一样原样直通，不进工程快照流程。
- `packages/types/src/desktop-ipc.ts`：补 `{ kind: "files" }`、`{ kind: "file"; path }`（后者运行时早已存在，只是类型缺失）、`JuggleGameFileEntry`，以及 `file`/`files` 的结果字段（`listing`/`name`/`text`/`base64`/`binary`）。
- `modules/juggleGame/fileListing.test.mjs`（新增）：3 条——只列可运行文件且只带名字与大小、跟随写入变化、不存在的工程拒绝且 `GAME_NOT_FOUND`。

### 界面侧

| 文件 | 变化 |
| --- | --- |
| `apps/app/src/react-app/shell/jugglegameFiles.ts`（新增） | `juggleGameFileTree`（嵌套成目录、目录在前、人类可读排序、拒绝绝对路径与 `..`、同名合并取较大者）、`juggleGameFileLanguage`、`juggleGameDefaultFile`（默认开 `index.html`） |
| `apps/app/src/react-app/shell/jugglegameCodeView.tsx`（新增） | 只读 CodeMirror：`readOnly` + `editable(false)` + 行号 + 复用 `sourceLanguage(filename)`；二进制显示提示而不是乱码 |
| `apps/app/src/react-app/shell/jugglegameFilesPanel.tsx`（新增） | 面板：树 + 选中文件 + 只读代码。传输层由页面注入（`listFiles`/`readFile`），面板只管 `projectId`/`revision` 生命周期；读失败保留上一个文件内容并报错；空工程显示空态 |
| `apps/app/src/react-app/shell/juggleGamePage.tsx` | 工具栏 `jugglegame-files-toggle`；宽屏停靠在视口右侧（`340px`），紧凑布局为覆盖抽屉（`z-20`）并参与遮挡判定与 Esc 关闭；`listFiles`/`readFile` 走同一 lease |
| `apps/app/src/i18n/locales/*.ts`（10 个） | `jugglegame.files`、`files_empty`、`files_unavailable`、`file_binary` |
| `apps/app/tests/jugglegame-files.test.ts`（新增） | 8 条：树的形状/排序/防穿越/去重/空输入、语言识别、默认文件 |
| `apps/app/tests/jugglegame-files-panel.test.tsx`（新增） | 7 条：自动打开入口页、点选只读该文件、读失败保留旧内容、二进制按名提示、空工程、列目录失败、修订变化重新读取 |
| `apps/app/tests/jugglegame-page-flow.test.tsx` | +1 条：工具栏按钮真的发起 `files` → `file` 两次读取，且不置 busy、不动画布 |

### 边界（有意为之）

- **只读**。写文件仍走 Agent（`write_files`）与既有 `write` 动作；面板不提供保存，因此不存在「面板里的改动没进修订」这种状态。
- 二进制只提示，不提供下载：面板的职责是「看懂工程」，不是文件管理器。
- 紧凑布局的抽屉没有遮罩层，靠 X 与 Esc 关闭（与既有 `files`/`library` 抽屉的键盘行为一致）。

---

## 验证

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 模块层 | `node --test "modules/juggleGame/*.test.mjs"` | 98 pass（原 95 + 新增 3） |
| Electron 层 | `node --test "apps/desktop/electron/juggleGame*.test.mjs"` | 37 pass |
| 界面测试 | `bun test apps/app/tests/jugglegame-*.test.ts(x)` | 106 pass（9 个文件，含新增 3 个） |
| 类型 | `pnpm typecheck`（= `tsc -p apps/app/tsconfig.json --noEmit`）、`tsc --noEmit -p packages/types/tsconfig.json` | 无输出 |
| 端到端 | `node apps/desktop/scripts/buildJuggleGame.mjs` 后 `.\apps\desktop\node_modules\.bin\electron.cmd apps/desktop/scripts/juggleGameEndToEnd.mjs` | 55 passed / 0 failed（原 51 + 新增 4：两份模板各验证文件面板列出文件、不夹带字节） |

端到端新增步骤走的是真实 IPC + 真实沙箱：`{kind:"files"}` 在 `tilt-temple`（4 个文件）与 `tidebreaker`（16 个文件）上都返回了名单，且每条只有 `name`/`bytes` 两个键。

---

## 未覆盖

- 文件面板的视觉回归（无 Electron 截图对比用例）。
- 超大工程（接近 32 MiB）的列目录耗时未单独计时；`files` 只做 `lstat`，不读内容，理论上与文件数线性相关。
