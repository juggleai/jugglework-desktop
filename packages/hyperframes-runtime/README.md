# HyperFrames Runtime · macOS arm64 开发原型

**当前入口：`sh build.sh` 构建 Chromium 虚拟机宿主，未包含可启动镜像。** 设置 `HF_BUILD_ROOT` 为已有临时目录。缺少资源时返回 69。客户机装配要求见 [guest/README.md](guest/README.md)。旧 WebKit 探针不参与插件构建或回退。

## 历史 WebKit 诊断

## 本地复现

在本目录执行，`HF_BUILD_ROOT` 必须指向已批准、已存在的私有临时区：

```sh
HF_BUILD_ROOT="${TMPDIR%/}/opencode" sh build-webkit-probe.sh
```

仅依赖 Apple 工具链；部署目标 macOS 14，Swift 5 语言模式。每次在临时区新建 `hf.*`，包内容只取 `bin/` 和 `libexec/`。其余是测试和缓存。使用 ad hoc 签名、Hardened Runtime、无时间戳，不需证书。Swift 6.4 (swiftlang-6.4.0.34.1)、SDK 27.0 同机两次独立构建 helper SHA-256 均为 `f80d347623f551345997c0b28d7ee526649511665593cab2caf5e5e9347b8549`。跨工具链或源码路径不保证相同。

构建检查严格验签、签入权限全集、合成输入白名单与拒绝样例、源码及包入口的退出码和精确输出。测试程序只解析固定字符串，不包含浏览器和编码器。早期直接测试 ad hoc 裸 Mach-O 的 `--preflight` 两次收到 SIGTRAP，未得到协议响应，原因未确认。最终脚本不启动该 helper。构建成功不代表隔离成功。

## 预留协议与 Producer 差异

单次进程；未来只有真实隔离验证通过才可报告 `{"protocol":1,"isolated":true}` 并退出 0。渲染进程也必须独立复验。输入为截至 EOF 的 UTF-8 JSON `{"protocol":1,"html":"…"}`，上限 64 KiB。设计为完成封装后才写 stdout，仅含单视频轨 H.264 MP4；失败非零，消费者必须丢弃非零退出时的全部输出。

只识别以下原生 HTML 子集，属性顺序、引号和空格固定：

```html
<div data-composition-id="demo" data-width="1280" data-height="720" data-duration="3">
  <div data-start="1" data-duration="2" data-track-index="0">文本</div>
</div>
```

1–5 整秒，最多 12 个纯文本层，按 DOM 顺序纵排，轨号只保留为元数据。固定 30 fps，按绝对帧号重算淡入淡出及横移，可反向定位，不依赖墙钟。与完整 Producer 不等价：不执行项目脚本、GSAP 或自定义时间轴，不接受任意 CSS、外部素材、字体、音视频、嵌套合成或项目目录。WebKit 排版、截图时序和系统编码不承诺与 Producer 逐帧或字节一致。

## 启用前审核（均未完成）

1. 查明启动陷阱，验证受支持的签名、包结构、容器身份及实际启动链。每次启动核验可信代码身份、权限和实际沙箱状态；不能用签名存在、编译选项或预检缓存代替。未通过时维持双重拒绝。
2. 唯一申请权限是 App Sandbox。它仍允许部分系统和容器访问，不能证明 WebContent、Networking、GPU 等独立服务受同一限制。需用隔离测试环境的假文件和受控端点验证全链路拒绝文件、网络、DNS、回环、重定向、下载与跨任务访问，检查继承描述符和环境。无法证明时继续禁用。
3. 审查重建文档、CSP、内容拦截规则、无文件基址、仅首次 about:blank 主帧导航、非持久站点数据、禁页面脚本、无消息桥和媒体暂停。仅固定定位代码在独立脚本世界运行。验证规则编译和命中、媒体捕获拒绝、规则存储及编码临时文件残留；非持久站点数据不等于零落盘。
4. 进程内 45 秒 alarm 不能保证子服务回收。需验证独立超时监管、内存和输出限额、异常清理。另行授权媒体测试后才验证离屏截图、往返定位一致性、帧数、时长、完整封装和无声轨。本轮未运行这些路径。
