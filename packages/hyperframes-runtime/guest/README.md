# HyperFrames 单次 Linux arm64 guest

这是 guest 源码和离线装配说明，不含镜像、依赖归档、宿主启动器或已验证的运行结论。每个请求使用全新的只读系统和临时盘。宿主必须验证内核、启动参数和镜像摘要，禁止热插拔、网卡、共享目录、代理、vsock、其他数据通道和持久写盘。仅提供名为 `hyperframes` 的 virtio-serial 数据端口（非 tty，不挂 getty 或日志）。请求结束或超时销毁整个 guest。

## 离线装配

1. 从已审核、已锁版本与哈希的本地 Linux ARM64 包集准备最小 rootfs。需要 systemd/udev、libseccomp、cgroup v2、Bash、coreutils、iproute2（`/usr/sbin/ip`，支持 JSON）、Node 24（`/usr/bin/node`）、Debian 布局 Chromium 实际二进制 `/usr/lib/chromium/chromium` 及配套资源、动态库、软件渲染库、fontconfig 和所需字体、`/usr/bin/ffmpeg`（libx264）和 `/usr/bin/ffprobe`。不使用可注入额外开关的发行版启动脚本。核对分发许可。
2. 准备独立、无外部符号链接的 Linux arm64 `node_modules`，直接依赖 `@hyperframes/producer@0.10.67`、与其和 Chromium 匹配的 `puppeteer-core`、`linkedom`，含所有传递依赖、平台原生模块和离线运行资源。由打包方提供已审计的 package.json、完整 lock 和离线缓存，可在同架构隔离构建目录用 `npm ci --offline --ignore-scripts --omit=dev --no-audit --no-fund` 还原；缺包或需要未提供的构建产物就停止。不得在 guest 下载浏览器、字体或脚本。此目录不提供依赖锁，不能仅凭版本号复现整棵依赖树。
3. 以下是从本目录装配的示例（仅供后续打包，`ROOT` 为专用、已准备的 rootfs 暂存目录，`DEPS` 为上一步的独立目录，`OUT` 在暂存目录外）：

```sh
set -eu
: "${ROOT:?}" "${DEPS:?}" "${OUT:?}"
install -d "$ROOT/opt/hyperframes" "$ROOT/etc/systemd/system" "$ROOT/etc/udev/rules.d"
install -m 0644 service.mjs protocol.mjs checks.mjs "$ROOT/opt/hyperframes/"
install -m 0755 chrome-guard "$ROOT/opt/hyperframes/"
cp -a "$DEPS/node_modules" "$ROOT/opt/hyperframes/"
install -m 0644 hyperframes.service "$ROOT/etc/systemd/system/"
install -m 0644 99-hyperframes.rules "$ROOT/etc/udev/rules.d/"
mksquashfs "$ROOT" "$OUT" -noappend -no-xattrs
sha256sum "$OUT"
```

4. 封装前确保运行包 root 所有、普通用户只读，系统无密钥、用户资料、额外监听服务或未审核的挂载。内核需要 SquashFS、virtio_console、devtmpfs、procfs、sysfs、tmpfs、网络回环、非特权 user/PID/network namespaces、seccomp filter 和 `/proc/*/status` 的 `Seccomp_filters`、`NSpid`。以 `ro` 挂根，另挂 `/proc`、`/sys`、`/dev`、`/run`、`/dev/shm`、`/tmp`；临时数据限额、无 swap，`/tmp` 独立 tmpfs，模式 1777、nosuid,nodev。让 systemd 在 udev 触发服务前完成挂载和 `lo` 初始化。只配置 127.0.0.1/8，可有 ::1；禁用自动联网和 DNS 转发。udev 赋予端口权限并请求启动 oneshot，无需 enable。宿主应在设备出现前接好通道。

## 协议和失败处理

`/dev/virtio-ports/hyperframes` 双向，一行 UTF-8 JSON，LF 前最多 65536 字节，不等 EOF，不复用。只允许 `{"protocol":1,"preflight":true}` 或 `{"protocol":1,"html":"…"}`。响应为四字节无符号大端**载荷**长度，再接 UTF-8 `{"protocol":1,"isolated":true,"engine":"chromium","network":"none","sandbox":true}` 或原始 MP4，无换行。无错误帧；异常退出非零。宿主须限时、限长、读满并校验类型；断开、短写、非正常结束或超时全部丢弃。发送后发生的传输错误不能回滚，不能只凭长度头判成功。服务总超时 100 秒，宿主另设硬超时。

启动及发送前检查真实挂载、UID/GID、能力、NoNewPrivs、seccomp、sysfs 接口和内核 IPv4/IPv6 全表路由。`network:none` 表示无非回环设备和路由；Producer 本地文件服务需要 `lo`，不能连本地路由也清空。严格依赖 iproute2 输出格式，未知路由或缺字段拒绝。两种请求都先启动一次空白 Chromium，经 CDP 管道核对 renderer 的嵌套 PID 命名空间和额外 seccomp 过滤器。预检不编码；过滤器计数不能证明策略内容，需信任固定镜像及 unit。实际 Producer 另启动 Chromium，共用只读参数守卫并独立检查管道标记；空白页探测不能证明后续每个子进程的状态。禁止通过关闭沙箱解决兼容问题。

渲染参考已有 Linux worker：只写 `source/index.html`，须自包含，根有 `data-composition-id`、偶数宽高（2–1280，面积 ≤ 1280×720）及 1/24–10 秒时长。拒绝 audio/video 标签，允许项目脚本，DOM 检查不等于安全隔离。Producer 单 worker、SDR、24 fps、50 秒预算；ffprobe 校验单轨无声 H.264、尺寸、帧数和时长，最大 240 帧、16 MiB。无远程资产、额外项目文件或渲染回退。

无媒体检查：`node --test guest.test.mjs`、`node --check service.mjs`、`bash -n chrome-guard`。测试使用合成状态和普通字节，不执行服务。udev、systemd、内核策略、Chromium、Producer 与编码链仍需在目标环境独立验证。
