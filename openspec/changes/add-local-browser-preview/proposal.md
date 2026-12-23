## Why

预览项目 HTML 不应要求用户另开静态服务器。

## What Changes

- 桌面内置浏览器地址栏识别 `file://`，在本地工作区中预览 HTML 和相对资源。
- 远程会话和普通网页不获得本机文件预览入口。

## Capabilities

### New Capabilities

- `local-browser-preview`: 本地 HTML 导航、授权和隔离。

### Modified Capabilities

无。

## Impact

桌面浏览器面板、地址栏及本地工作区授权读取。
