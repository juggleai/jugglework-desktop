# #5：共享栏原生层级诊断夹具

从 Desktop 仓库根目录运行。需要本仓已安装的 Electron 44 开发依赖和交互式 Windows/macOS 桌面。**可见模式会打开窗口、切换前台；只在确认不会干扰当前工作时手动运行。** 用 `Ctrl+C` 或关闭夹具窗口可中止。

```bash
# 不启动 Electron、不打开窗口
node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --help
node --test apps/desktop/scripts/meeting-share-bar-native-probe.test.cjs apps/desktop/electron/meeting-compact-window.test.mjs

# Windows/macOS：主屏上做还原、普通最大化（macOS Zoom）、前台/后台及再次还原对照
node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --allow-visible

# 可选：在终端出现 firstClick.status=waiting 后，在 12 秒内只点一次蓝色栏上的 Probe button
node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --allow-visible --first-click

# 仅 macOS：单独加一条原生全屏 Space 样本；另一次运行只对夹具启用 acceptFirstMouse 做 A/B
node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --allow-visible --mac-fullscreen
node apps/desktop/scripts/meeting-share-bar-native-probe.cjs --allow-visible --first-click --accept-first-mouse
```

默认主屏；可加 `--display-origin=x,y` 选择 Electron DIP 原点（允许负坐标）。目标是另一 Electron 进程的普通有边框、非置顶窗口。它和蓝色栏都在选定屏，普通还原窗口也覆盖按钮点；焦点锚窗属于夹具进程。蓝色栏由生产 `installMeetingCompactWindow` 驱动，输入仅为合成的选屏和共享状态。按钮是空操作，渲染器不是生产会议 DOM。

两个 Electron 进程使用不同的临时 `userData` 和内存会话；仅加载本地合成页面，拒绝权限和非 `data:` 渲染器请求。没有账号、会议、屏幕/音视频采集、全局输入注入、辅助功能授权或策略覆盖。原生查询只对照本次夹具的身份；遇到其他窗口时至多报告 `other` 或 `neither`，不会写出其身份、窗口名称或内容。标准输出为 JSON Lines，不保存报告；末尾 `cleanup.tempProfilesRemoved` 表示临时目录清理结果。

## 看结果

- 每个 `phase` 中，先看 `setupIssues`：焦点没有切换、普通最大化未生效、换屏或按钮点未与目标相交，均不能当作覆盖复现。桌面、窗口管理器或系统拒绝激活时，不提升权限或强制夺焦。`setupComplete` 只代表普通窗口对照成立，不是产品通过；退出码 `1` 表示普通对照条件不全、执行错误或清理失败，`2` 表示参数或环境不符合。原生查询失败允许继续输出 Electron 状态。
- **Windows**：系统自带的 Windows PowerShell 通过 `Add-Type` 载入只读 Win32 helper。分别看 `barTopmost` / `targetTopmost`（`WS_EX_TOPMOST`）、`zOrder`（只比较两个夹具窗口）以及 `hit`（`WindowFromPoint`，由 Electron 把按钮 DIP 转成物理坐标；helper 在线程上使用 Per-Monitor V2）。策略阻止脚本或 `Add-Type` 时，保留 `unavailable`，不要绕过；DPI 上下文失败则 `hit: not-sampled`。原生命中不意味着按钮一定能收到点击。
- **macOS**：需要已安装的 Xcode 或 Command Line Tools，启动器会用 `clang` 临时编译只读 helper。`barLayer` / `targetLayer` 是 Core Graphics 层级，`zOrder` 只比较两个夹具窗口；`barOnScreen` / `targetOnScreen` 为 `null` 代表不可知，不能据此确认原生可见性。`targetOnScreen: false` 表示目标不在原生在屏列表，对照记为 `target-not-visible`。`frameCandidate` 只描述两个原生窗框，不是鼠标事件命中；内容保护或不同 Space 可能让原生列表缺项。`--mac-fullscreen` 独立报告，普通 Zoom 的结果不外推到全屏。
- **人工首击**：等待提示后，不要切回终端确认，也不要重试。`trustedPointerdowns`、`trustedClicks` 和 `barFocusEvents` 仅统计夹具按钮/窗口；若人工确实点了一次且只有焦点变化，可作为「首击可能只激活」的线索。没有事件也可能是没有点击、点偏或被遮挡，脚本无法独立区分。`--accept-first-mouse` 只影响夹具，不改生产配置。

这些样本不覆盖其他置顶窗、独占全屏、安全桌面、虚拟桌面切换、真实会议渲染器遮罩或远端内容保护效果。只读采样也不是原子的；运行时保持两窗和显示器不变，首击阶段除外。
