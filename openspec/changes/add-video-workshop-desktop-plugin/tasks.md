## 1. Implementation
- [x] 1.1 Add signed package, catalog identity, install and verification.
- [x] 1.2 Gate desktop entry points and host operations on verified installation; rename to 视频工坊.

## 2. Verification
- [x] 2.1 Test install, update, invalid package and uninstall without project loss.
- [ ] 2.2 Verify official signed candidate and catalog rollout separately.

本地临时签名夹具覆盖安装、升级、签名失败保留旧版、离线复验、篡改拒绝及卸载保留文件；服务端覆盖停用和复验失败时拒绝访问，以及重新启用后读取同一工程。隔离 Electron 工坊界面 smoke 通过，不替代官方包安装验收。

官方候选 `jugglemotion` 1.0.0（`universal`）已用发布密钥签署，通过桌面内置公钥和生产安装器的本地隔离验收：macOS arm64 安装、离线重开复验、卸载后状态失效且工程文件保留。ZIP SHA-256：`826f86df359db221b37fc9b5610adc828464919fc92e94c8163520c19e2d3111`。此次是安装器验证，不是最终发布版 Electron 的界面验收。国内目录服务的 `jugglemotion` 白名单改动已在本地通过专项测试，尚未部署；国内目录和海外均未变更。
