## 1. Implementation
- [x] 1.1 Add signed package, catalog identity, install and verification.
- [x] 1.2 Gate desktop entry points and host operations on verified installation; rename to 视频工坊.

## 2. Verification
- [x] 2.1 Test install, update, invalid package and uninstall without project loss.
- [x] 2.2 Verify official signed candidate and catalog rollout separately.

本地临时签名夹具覆盖安装、升级、签名失败保留旧版、离线复验、篡改拒绝及卸载保留文件；服务端覆盖停用和复验失败时拒绝访问，以及重新启用后读取同一工程。隔离 Electron 工坊界面 smoke 通过，不替代官方包安装验收。

官方候选 `jugglemotion` 1.0.0（`universal`）已用发布密钥签署，通过桌面内置公钥和生产安装器的本地隔离验收：macOS arm64 安装、离线重开复验、卸载后状态失效且工程文件保留。ZIP SHA-256：`826f86df359db221b37fc9b5610adc828464919fc92e94c8163520c19e2d3111`。此次是安装器验证，不是最终发布版 Electron 的界面验收。

2026-12-22：国内生产 `https://work.jugglechat.cn` 部署服务端 `dev` 提交 `d9cef7a456d674234adfff9ca3bb1d84cff60a73`，Linux amd64 二进制 SHA-256 为 `fe73a956d40f8a406c8f050356f750b97be0008e5dd97d4f60cd828e7e84eac7`。生产目录保留原有 9 个条目，并新增「视频工坊」`jugglemotion` `1.0.0`（`universal`）；从生产目录返回的 URL 匿名下载三个文件，字节与候选一致，并通过桌面内置公钥验签。海外环境与桌面更新渠道未变更。
