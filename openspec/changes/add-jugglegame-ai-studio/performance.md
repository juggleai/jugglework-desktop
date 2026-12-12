# JuggleGame 性能与体积记录（任务 12.4）

测量环境：Windows 11，Node 24.22.3，本机 SSD，开发构建。
命令与脚本写在每条之后，数字可重跑复现。预算取自 `modules/juggleGame/performance.test.mjs` 的 `budgets`，
是一条防回归的宽松上限，不是目标值。

## 服务层

| 项目 | 实测 | 备注 |
| --- | --- | --- |
| 服务启动（建 store + 读模板清单） | **10.9 ms** | 冷启动，`createProjectStore` 返回即算就绪 |
| 首次创建（复制骨架 + 校验 + 快照） | **198.5 ms** | `arcade-2d` 骨架，含一次全量校验 |
| 冷开工程（整树修订） | **24.9 ms** | 9 个文件，全部未缓存 |
| 热开工程（全部命中缓存） | **24.6 ms** | 哈希命中，无重新计算 |
| 写入 60 个小文件 | **140.8 ms** | 单次批量写，含一次整树修订 |
| 写入 6 MiB 素材（分块哈希） | **84.7 ms** | 超过 2 MiB 阈值走流式 |
| 校验工程 | **29.1 ms** | 含入口、素材引用与卡片检查 |
| 导出运行包（ZIP） | **86.3 ms / 6.2 MiB** | 大素材占绝大多数体积 |
| 导出工程备份（ZIP） | **43.3 ms / 6.2 MiB** | 含 `game.json` 与备份说明 |
| 列出工程（1 个含 6 MiB 素材） | **12.0 ms** | 走缓存 |

复现：`node C:\Users\admin\AppData\Local\Temp\opencode\measure.mjs`（脚本同时打印同一组表格）。

## 资源包

| 项目 | 实测 | 备注 |
| --- | --- | --- |
| 资源包总体积 | **1.03 MiB / 49 个文件** | `apps/desktop/resources/juggleGame` |
| 其中 `service.mjs` 单文件产物 | **71 KiB** | esbuild 打包，无源码映射 |
| 模板与素材 | 约 0.96 MiB | 四个模板，含 `tidebreaker` 的皮肤与立绘 |

预算 8 MiB 内仍有余量，加 4–6 个同等模板才会接近上限。

## 运行时（Electron 冒烟实测）

| 项目 | 实测 | 命令 |
| --- | --- | --- |
| 冷启动服务（主进程 fork 到可应答） | **148–155 ms** | `juggleGameSmoke.mjs` 打印 `Cold service start (ms)` |
| 自动试玩：5 个动作 + 1 张截图 | **3220 ms** | `juggleGamePlaytestSmoke.mjs` 打印 `Playtest of 5 actions…` |
| 试玩冒烟全程 | 11.9 s | 含 6 轮不同失败归因与一次恢复 |
| 工坊冒烟全程（隔离、渲染、键盘、修订冲突、离线 ZIP 回放、重启、第二模板） | 38.6 s | `juggleGameSmoke.mjs` |
| 规则模拟冒烟全程 | 18.9 s | `juggleGameSimulationSmoke.mjs` |
| 封面冒烟全程 | 13.4 s | `juggleGameCoverSmoke.mjs` |
| 工具桥冒烟全程 | 4.9 s | `juggleGameBridgeSmoke.mjs` |
| 导出冒烟全程 | 3.0 s | `juggleGameExportSmoke.mjs` |

试玩 3.2 s 里约 1.2 s 是脚本里的 `wait`、0.6 s 是截图编码，其余是渲染器启动与就绪轮询。
这条链路没有做缓存：每次试玩都从干净会话起，宁可慢也不复用上一次的页面状态。

## 降级说明

- 工程超过 64 MiB 或单文件超过 16 MiB 时拒绝写入（`GAME_PROJECT_TOO_LARGE` / `GAME_FILE_REJECTED`），
  不做流式上传，因为渲染器本来也吃不下这么大的包。
- 单文件可玩广告上限 5 MiB，超出报 `GAME_PLAYABLE_TOO_LARGE` 并给出实测字节数，建议改导 ZIP。
- 修订缓存以 `size + mtimeMs` 为键：同一文件被外部工具改写但大小与 mtime 都不变时缓存会命中旧摘要，
  这种情形由「服务外修改」的见证修订在导出前拦下，不依赖缓存本身。
