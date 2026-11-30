# 既有标注发布收口清单

基线：`2c3091bd3`，2026-11-26只读审计结论。此清单是当前有效事项索引，不改写历史实验结果，不代表本轮复测。多人协作另见 `2026-11-26-meeting-collaborative-annotation.md`。

## 状态口径

每项分别记录：代码实现、自动测试、真人硬件输入、真实ZEGO多端、签名包。任一自动测试通过不等于其他列通过。历史未勾项若被架构替代标“被替代”，不补勾成实测成功。

## R1 文档一致化（工程任务）

- [ ] 白板proposal/tasks与design/spec统一为独立同源白板窗口＋Portal Stage＋iframe；保留原夹具历史。
- [ ] 整屏spec的“窗口永不提供标注”限制改为引用可信窗口标注门禁，不继续用旧4.1验收拒绝所有单窗。
- [ ] Windows 1A.2/1A.3的单HWND改为批准的双HWND；Direct2D技术反证与旧路线冻结状态写明。
- [ ] 将replaceTrack任务标为历史备选，当前路径验收同一合成轨连续性；不声称真实换轨已通过。
- [ ] 清理“Windows未接线”等过时现在时；保留旧路径失败证据，明确最新仅未打包x64单屏DPI96。
- [ ] 对照实际工具集统一数量，不以历史“6/7工具”推断缺按钮。

验证：对三个既有change和新协作change执行OpenSpec strict；逐条检查交叉链接，无产品行为改动。

## R2 保存与生命周期风险补测（先证实再修复）

- [ ] `whiteboard/scene.ts`及`whiteboard-store.mjs`：控制A/B异步保存完成顺序，断言较新内容最终落盘；若失败，用每白板串行写或revision拒旧修复，不只增加debounce。
- [ ] `whiteboard-page.tsx`关闭flush：区分“已发请求”和“保存成功”；测试失败提示与关闭后长期renderer持有保存请求，不宣称同步落盘。
- [ ] `meeting-semantic-annotation-controller.ts`：旧opened/重复opened/generation回退测试；修复只认新代际或显式retired session，保留当前可信IPC边界。
- [ ] 同一_screen发布迟到回调：记录ZEGO没有attempt ID的限制，设计快速重开真测；不能靠客户端generation推断SDK未携带的标识。
- [ ] 视频帧和原生几何没有共同epoch：验证连续resize/恢复期间只出纯原画、不出旧墨；未证明可靠映射不得恢复标注。

命令：app对应Bun tests、Node whiteboard store/IPC与semantic annotation tests、app/Electron typecheck；新增断言必须先失败再修复。上述是静态风险，尚未证明全部为可复现bug。

## R3 Windows semantic安全与交互

- [ ] 同值HWND复用／身份竞态：实际复用或足够强生命周期防护；destroy/recreate但未复用不算无竞态证明。
- [ ] 至少两轮硬件鼠标（可用则含笔）：首次激活、pointer点击/滚动、draw空白起笔、工具栏、焦点/安全Esc、标题栏移动、系统边角缩放后重开。
- [ ] 代表性外部应用普通遮挡、局部/全遮挡、popup/菜单、Alt+Tab、topmost边界、受限窗与枚举竞争；未知区域扣除或撤层，不抢输入。
- [ ] 保留当前DPI96限制；125%/150%、混合DPI、多屏、负坐标必须单独实现/验收，不能把fixture模拟计作支持。
- [ ] PageHeap、实际设备恢复／资源稳定性与异常清理；真实设备故障不以fixture-only loss替代。

不再投入旧Electron排序flag/owner/所属线程/等待变体；不再实现边框拦截。完整历史见11/24 Windows报告、11/25 nonfocusable报告及semantic计划/报告。

## R4 macOS窗口标注

- [ ] 开发版Electron／签名版JuggleWork分别授权辅助功能，拒绝授权不影响普通共享。
- [ ] AppKit、Chromium、演示应用与微信修复后复测：正常移动、缩放、遮挡点击、焦点、最小化恢复、跨屏。
- [ ] 去除四边框窗后的真实交互重新验收，不能继承旧五层夹具的输入证据。
- [ ] helper签名、整个应用Developer ID签名和公证分开验证，目录包局部验签不能冒充发行包。

## R5 真实媒体／整屏／白板

- [ ] 窗口同源同轨连续、源静止新增墨、只叠一次、无黑帧/旧墨、resize只退标注、快速重开与旧回调。
- [ ] Windows与macOS共享者、支持的不同接收平台；1080p/近4K各三组基线/无墨/持续墨，远端帧率≥普通共享90%。
- [ ] 整屏：工具栏排除、Esc/鼠标无闪烁、穿透、全屏覆盖、双屏与拔屏清理；Windows100%/150%打包实测。工具栏被采集按旧规格可记录已知问题，不能伪造绝对排除。
- [ ] 白板：真实选择/远端标签、关闭只停共享、重选、同会议恢复、离线字体、中文、file:// iframe、无外部请求与导出。
- [ ] 统一共享交互：PUBLISHING前不隐藏会议；失败/取消/超时不进共享态；成功后会议退后台与独立共享栏；返回会议不停止，停止恢复会议。

## R6 发行与证据

- [ ] Windows helper正式资源构建、架构PE、生产签名、普通权限安装、空格/非ASCII路径、安全软件、异常退出和卸载清理。
- [ ] macOS正式包资源、权限、签名/公证与离线加载。
- [ ] 每个证据项记录提交、平台/显示/网络、操作、观察、失败历史、清理结果；未覆盖组合拒绝或保持默认关闭。

## 建议顺序与另立项目

R1/R2先完成，可与多人标注纯协议TDD并行；R3/R4受设备约束独立执行；R5依赖可用平台和真实会议服务；R6最后放行。所有任务执行需先确认环境与已有未提交改动，不自动启动现有应用。

Excalidraw协作单独项目：已确认保留 Excalidraw、服务端按元素 version/versionNonce 合并、会议结束即删除、不提供会后访问（用户自行导出）。服务端设计见 `jugglework-server/openspec/changes/add-meeting-collaboration/design.md` 第 7 节；Desktop 侧（元素增量提交、协作者光标、图片上传、结束前导出提示）待另立变更。当前`applyRemoteScene`不代表已具备上述能力。

## 来源记录

- `openspec/changes/add-meeting-{whiteboard,screen-annotation,window-annotation}/`各proposal/design/tasks/spec。
- `docs/superpowers/plans/2026-11-20-meeting-window-annotation-{macos,windows}.md`（历史路线）。
- `docs/superpowers/plans/2026-11-23-meeting-window-annotation-{shared-lifecycle,windows-validation}.md`。
- `docs/superpowers/plans/2026-11-25-meeting-window-annotation-windows-semantic-overlay.md`。
- `docs/superpowers/reports/meeting-window-annotation-windows-{2026-11-23,2026-11-24}.md`。
- `docs/superpowers/reports/meeting-{nonfocusable-os-input,semantic-overlay-windows-poc}-2026-11-25.md`。
- `docs/superpowers/reports/meeting-share-presentation-dev.md`。
