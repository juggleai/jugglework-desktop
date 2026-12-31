# HyperFrames macOS arm64 隔离探针

在 `jugglework-desktop` 根目录以普通用户运行（需要 Python 3.9+ 和已配置的本地 Apple Swift/macOS SDK）：

```sh
python3 -B apps/desktop/scripts/hyperframes-isolation.py
```

1. 用 `xcrun swiftc` 构建 thin arm64 helper；以 `codesign --sign - --timestamp=none` 本地签名。运行前严格校验签名、包封装和实际嵌入的 entitlements：父进程只有 `app-sandbox`，子进程只有 `app-sandbox` 和 `inherit`，对照 helper 没有 entitlements。
2. 对照 helper 在本次生成的目录中读取一字节哨兵、创建新哨兵文件，并连接仅绑定 `127.0.0.1` 的临时监听端口。不使用 DNS，不发送应用数据。对照在隔离测试前后各执行一次，验证文件权限和监听器确实可用。
3. 沙箱父进程和其直接启动的固定子进程必须分别得到 `EPERM` 或 `EACCES`，才能算沙箱外哨兵读取、文件创建和回环 TCP 连接被拒绝；两者也必须能读写并移除各自的临时哨兵。父进程必须回收子进程；驱动再核对沙箱外哨兵无变化、监听器无额外连接。

只有全部检查完成才输出 `OS PROBE PASS` 并退出 `0`。构建、签名、启动、对照、拒绝证据或清理失败均停止并退出非零；超时会终止当前测试进程组。构建目录和沙箱外哨兵目录在退出时清理。每次使用新 bundle ID 避免复用旧容器；macOS 可能为其创建容器元数据，探针不操作容器目录。

本机实测：macOS 27.2.1（26B131）、Apple Swift 6.4、arm64。构建和 ad-hoc 签名通过；父子进程的三项拒绝均为 `EPERM`（`errno=1`），临时读写、子进程回收和前后对照均通过。

`PRODUCER: NOT VERIFIED` 独立于无参探针的退出码。无参结果只覆盖上述 helper 和哨兵。

## 1.2：同一 OS 边界内的正式渲染尝试

在仓库根目录运行。实验只接受既有的可信依赖树，不安装或下载软件，不接受项目路径。以下是本机复跑所用目录；换位置可以，但内容必须匹配探针中的树摘要。现有开发 smoke 的临时在线安装不能替代此依赖树。

```sh
MODULES="${TMPDIR%/}/opencode/hyperframes-smoke-inspect.ba1clt/node_modules"
python3 -B apps/desktop/scripts/hyperframes-isolation.py --render "$MODULES"
python3 -B apps/desktop/scripts/hyperframes-isolation.py --render-packed "$MODULES"
python3 -B apps/desktop/scripts/hyperframes-isolation.py --render-seatbelt "$MODULES"
```

使用 Producer 0.10.67、Node v24.21.0、Google Chrome 159.0.8154.113（Chromium）、FFmpeg/ffprobe 9.0.2。执行前验证 Node、FFmpeg/ffprobe 可执行文件摘要、整棵 npm 依赖树摘要、Chrome bundle 的深度签名与 arm64 CDHash；打包变体另验证 `libnode` 摘要。Homebrew 动态依赖仍来自本机，不是可分发的自包含锁定运行包。Chrome 使用临时 profile、mock keychain 和 CDP 管道，守卫拒绝无沙箱、单进程、调试端口等参数。仅使用摘要固定、无音频的仓库 fixture。

本机实测（macOS 27.2.1 / 26B131，arm64）：

| 模式 | 实测结果 |
| --- | --- |
| `--render` | App Sandbox 父子哨兵均拒绝，子 helper 已回收；`execve` 启动原位 Homebrew Node 失败：`render worker exec: errno=1`。退出 `1`。 |
| `--render-packed` | 将同一份 Node 和 `libnode` 放入探针包，给 Node 仅 `app-sandbox` + `inherit`，不添加路径或网络 entitlement。`execve` 推进到 dyld，但加载 `/opt/homebrew/opt/libuv/lib/libuv.1.dylib` 被文件沙箱拒绝（`file system sandbox blocked open()`），子进程收到 SIGABRT，外层退出 `1`。未进入 JS。 |
| `--render-seatbelt` | 独立诊断 profile 使用 `deny network*` 和真实用户 home 拒绝规则。Node 的哨兵读、写、回环 connect、回环 listen 均为 `EPERM`。FFmpeg/ffprobe 在这条进程链内完成独立静音 H.264 编码和探测。Chrome 在临时 profile 初始化时因 Unix `SingletonSocket` 的 `bind()` 得到 `EPERM`，早于 CDP 握手；Puppeteer 的“已有浏览器”提示不是这次的根因。Producer 完成 fixture 编译，正式作业在 `file_server` 阶段收到 `listen EPERM: operation not permitted 127.0.0.1`，早于捕获和正式编码。退出 `1`。 |

三个变体均核对 worker 已回收、原进程组为空、沙箱外哨兵未改变且监听器无意外连接；对照能读写哨兵及连接监听器。进程组检查不证明独立进程组或系统服务的回收。Seatbelt 使用已弃用的 `sandbox-exec`，其诊断 profile 不是完整文件系统隔离策略，也不用于执行不可信内容。

**1.2 仍阻断。** 没有正式 MP4，也没有验证打包后的 Player。仅更换 CDP 为管道不能解决 Producer 的 HTTP 服务依赖，亦不能消除本 Chromium 构建的 Unix socket 启动需求。本锁版 `executeRenderJob` 的公开配置未发现可注入无网络资源加载器的入口；低层 `createCaptureSession(serverUrl, …)` 不等价于正式渲染。后续应验证支持该传输的上游接口，或验证有独立网络域且无外部网络的完整运行包，再复跑相同静音 fixture、拒绝哨兵和回收检查。

## Seatbelt 最小权限诊断：未通过

在同一台 macOS 27.2.1（26B131）arm64 上，从仓库根目录用上节的锁定依赖树运行：

```sh
python3 -B apps/desktop/scripts/hyperframes-isolation.py --render-seatbelt-local "$MODULES"
```

该模式需要宿主有一个非回环 IPv4 地址用于同端口对照。驱动在 `127.0.0.1:0` 绑定一个临时 TCP socket，只把该描述符传给隔离 worker；worker 仍在同一 Seatbelt 下启动 Producer 的 HTTP 监听。锁版 Producer 没有公开的渲染文件服务端口参数，因此 worker 只在 `executeRenderJob` 期间把一次特定的 `listen(0, '127.0.0.1', callback)` 映射到该描述符。没有授予新的 TCP bind 权限。单独的 Unix bind 候选规则只匹配 `/private/tmp/hf-<随机值>/chrome/com.google.Chrome.<随机值>/SingletonSocket`，浏览器通过 `MAC_CHROMIUM_TMPDIR` 使用这棵私有目录。所有临时目录和哨兵监听随本次探针清理。

实跑结果：

- 初版直接允许 `localhost:<端口>` 的绑定时，IPv4 通配地址也能监听。换为预绑定描述符且显式拒绝新的 TCP bind 后，同端口 IPv4/IPv6 通配监听、另一回环端口的连接、临时目录外的 Unix socket（相对于 Chrome 私有 socket 子树）的连接和无关 Unix bind，以及真实 home 哨兵读写均得到 `EPERM`。
- 在补齐同端口非回环哨兵之前，曾观察到锁定的 Producer 在 `127.0.0.1:52939` 完成 `file_server`，独立 FFmpeg/ffprobe 静音编码检查通过。正式作业进入 `capture_streaming`，但 Chromium helper 初始化自身沙箱报 `sandbox initialization failed: Operation not permitted` / `aperitif: Failed to initialize sandbox`，GPU 进程不可用，Chromium 以 `SIGTRAP` 退出。该次仅用于定位渲染阻塞，不能作为网络隔离或 MP4 通过证据。
- 最终复跑（端口 `53883`）在渲染前检查同一端口的另一个监听器：正对照确认其绑定在宿主非回环 IPv4，且可接受本地连接。候选 Seatbelt 的 `remote tcp "localhost:<端口>"` 仍允许 worker 连到该哨兵，驱动确实接收到了意外连接。探针退出 `1`，未启动该次 Chromium 或 Producer；Unix 与原宿主哨兵后置对照及原进程组检查通过。测试只使用本机自建监听器，不向外部目标发包。

正式输出目标为 `<本次工作目录>/scratch/smoke.mp4`；没有产出经验证的正式 MP4。`encoder-check.mp4` 是临时独立编码对照。此分支只用于证伪候选规则；不能作为工作坊隔离策略，OpenSpec 1.2 仍未通过。

## Linux arm64：可信静音 fixture 实际离线渲染通过

本机 Docker Desktop（Engine 29.10.2，LinuxKit 7.0.14 arm64）默认 seccomp 下，非 root `unshare --user --map-root-user true` 返回 `EPERM`，Chromium 的 zygote 也因无法建立命名空间退出。采用 [Playwright 官方 Docker seccomp profile](https://playwright.dev/docs/docker#crawling-and-scraping) 后，用户命名空间可建；只使用 `--cap-drop=ALL` 时 Chromium 在命名空间沙箱的 `chroot` 检查失败，因此复跑只保留 `SYS_CHROOT`，保留 `no-new-privileges`。没有改宿主设置或关闭 Chromium 沙箱。容器内仅挂入固定 worker 和 fixture 两个只读文件，没有挂入仓库目录、凭证或 Docker socket。

在仓库根目录复跑。构建需要本机已有的 `hf-linux-dev-probe:bookworm-arm64` 镜像（Dockerfile 固定其摘要），以及用于准备 Debian FFmpeg 和 npm 依赖的网络。准备阶段不属于离线渲染；当前 Dockerfile 未锁定所有传递依赖，下面的实测镜像摘要标识实际运行的字节。

```sh
set -eu
RUN=$(mktemp -d "${TMPDIR%/}/opencode/hf-linux-task12.XXXXXX")
PROFILE="$RUN/playwright-seccomp.json"
curl -fsSL --max-time 20 \
  https://raw.githubusercontent.com/microsoft/playwright/v1.60.0/utils/docker/seccomp_profile.json \
  -o "$PROFILE"
printf '%s  %s\n' cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849 "$PROFILE" | shasum -a 256 -c
docker build -t hf-linux-offline-smoke:task12 - < apps/server/script/hyperframes-linux-smoke.Dockerfile
NAME="${RUN##*/}"
docker run --pull=never --rm --name "$NAME" --init --network=none --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=512m --cap-drop=ALL --cap-add=SYS_CHROOT \
  --security-opt=no-new-privileges --security-opt "seccomp=$PROFILE" --user 65534:65534 \
  --mount "type=bind,src=$PWD/apps/server/script/hyperframes-linux-smoke.mjs,dst=/opt/hyperframes-smoke/hyperframes-linux-smoke.mjs,readonly" \
  --mount "type=bind,src=$PWD/apps/server/script/hyperframes-smoke-fixture.html,dst=/opt/hyperframes-smoke/hyperframes-smoke-fixture.html,readonly" \
  hf-linux-offline-smoke:task12 timeout -k 5 60 node hyperframes-linux-smoke.mjs > "$RUN/smoke.partial"
test -z "$(docker ps -aq --filter "name=^/${NAME}$")"
mv "$RUN/smoke.partial" "$RUN/smoke.mp4"
shasum -a 256 "$RUN/smoke.mp4"
```

实测镜像 `sha256:705ced6b16477623dfb1d92bfe2d822fed7d151c4fee0e8fc6ba5b41605a319c`：Node 24.21.0、Debian Chromium 156.0.8078.159、FFmpeg/ffprobe 5.1.9、Producer 0.10.67。worker 只看到 `lo`；非回环文档地址连接返回 `ENETUNREACH`，容器内专用哨兵读写返回 `EACCES`，只读镜像上的创建返回 `EROFS`。Producer 的私有回环 HTTP 和 Chromium CDP pipe 正常；正式 `executeRenderJob` 完成捕获、编码和封装。容器退出 `0`，`docker ps -a` 确认该容器已移除。

宿主再次对输出执行 `ffprobe`：只有一个 H.264 视频流，320×180、24 fps、24 帧、1.000 秒，无音轨。worker 解码首尾帧验证方块确实位移。该轮 MP4 为 7,481 字节，SHA-256 `a8dd762f395c11f7eb82f2ee43de8d3af35fb0fb05e35f25ada1c8c1f4fdb076`。

这补齐了 1.2 的可信 fixture 离线渲染证据。哨兵覆盖这一 Linux 实验的容器边界；仍未验证发行版打包后的 Player 和 Producer 的端到端平台隔离，因此 1.2 总项仍未勾选。

### Player 帧一致性与取消回收

在同一 Linux arm64 镜像和容器策略下，从仓库根目录运行。下列命令要求上一节的 seccomp 文件和可信参考 MP4 已分别放在脚本声明的 `${TMPDIR%/}/opencode/hf-playwright-v1.60.0-seccomp.json` 和 `${TMPDIR%/}/opencode/hf-task12-silent.mp4`，且摘要一致。下载官方 Player 包只发生在容器外。

```sh
npm pack --ignore-scripts @hyperframes/player@0.10.67 --pack-destination "${TMPDIR%/}/opencode"
bash apps/server/script/hyperframes-linux-player.sh             # 保留的负例：预期退出 1
bash apps/server/script/hyperframes-linux-player.sh --aligned24 # 帧时钟对齐：预期退出 0
node apps/server/script/hyperframes-linux-cancel.mjs "${TMPDIR%/}/opencode/hf-playwright-v1.60.0-seccomp.json"
```

- 默认 Player 可以播放、暂停、前拖和回拖，但运行时默认按 30 Hz 向下量化，内建拖条还受连续鼠标坐标取样影响。单独声明 `data-fps="24"` 不会修好内建拖条。对照组声明同一帧率，并用宿主整数帧拖条调用 `seek(frame / 24)`；等待运行时报告目标时间后再采样。首帧、前拖到 12/20/23 帧、回拖到 4 帧全部通过，方块左缘偏差 0 px。负例和通过组使用相同像素阈值。
- 取消探针在 Producer、Chromium 和 FFmpeg 都活跃时终止容器；实测约 72 ms 确认退出，退出码 137、非 OOM，容器已移除，无成片发布。正常对照经复核才发布 MP4。传 `--manual` 可在检查点按 Enter，仍走相同的容器级取消路径；不代表已验证 Producer `AbortSignal` 或桌面取消按钮。
- Player 测试的实际合成 iframe 仅有 `allow-scripts`，父页无法读取其 DOM；Chromium 仍报一条尚未定位来源的 iframe 沙箱警告。这里的通过结论限于固定样片与原型拖条，不替代打包态验收。
