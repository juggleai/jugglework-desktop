## Why

共享副屏时，共享控制栏仍留在会议所在屏幕，用户在操作共享内容时不易找到它。

## What Changes

- 共享发布成功后，将控制栏放在共享源所在物理屏幕的工作区底部居中；切源时重新定位，之后保留手动位置。
- 无法定位或栏所在屏幕断开时回退，不中断共享。不改变白板、非共享小窗或虚拟桌面行为。

## Capabilities

### New Capabilities

- `meeting-share-bar-placement`: Windows 和 macOS 整屏及单窗共享时的控制栏落点。

### Modified Capabilities

无。

## Impact

Desktop 会议渲染器、Electron 选择器和小窗、只读原生窗口定位及 Windows 双架构打包。无服务端或 RTC 协议变更。
