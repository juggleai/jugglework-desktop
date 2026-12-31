# P3 · 本机试用构建

在 Apple Silicon Mac 上用仓库根目录运行。沿用桌面端的 Swift、Office、Electron、pnpm 和媒体工具构建环境。仅首次缺少 tmp/screen-assistant-asr 时运行 P0 的 --setup 准备模型，结束后退出 P0。试用版禁用协议接管、文档关联和自动更新，使用单独的应用标识、用户目录及 XDG 路径。

```sh
pnpm --dir apps/desktop screen-assistant:p0 --setup
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p3
APP="$PWD/tmp/screen-assistant-p3/package/mac-arm64/JuggleWork P3.app"
codesign --verify --deep --strict "$APP"
```

构建命令将重建临时产物。试用前将应用复制到固定位置，之后保持该副本不变。临时签名绑定构建内容，重新签名后可能需要重新授权。正式发布仍走原发布流程。试用签名保留 FFmpeg 构建清单及原文件，经签名前后复核。不能使用本地试用流程代替发布签名和公证。

## 复测

```sh
node apps/desktop/scripts/screen-assistant-p2/fixtures.mjs --benchmark
node apps/desktop/scripts/screen-assistant-p3/benchmark.mjs "$APP"
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p3/verify.mjs "$APP" --calculator
```

- 默认回放测试禁止访问硬件麦克风和网络。用 Web Audio 将真人词段送入实际打包的录音工作线程，经过包内预加载脚本、中文模型以及项目解析器。开发测试脚本使用源码版本的主进程逻辑。
- 只有显式传入 --calculator 才启动独立的系统计算器实例，按新进程及窗口编号核对目标，按次调用确认接口并校验回读。开发 Electron 需要自己的设备控制授权。过程中切换前台或手动接管会使测试中断。
- 真人测试必须由使用人按住桌宠语音键。先选计算器，点「操作」，让计算器位于前台，待显示「正在听」后说“七加八等于”，松开后逐项核对并确认。诊断位于 ~/Library/Application Support/com.juggleai.jugglework.p3/p3-status.json。仅对口令解析为 7+8= 且同一语音操作经四次确认回读 15 的情形设置 passed。每次开始说话都会重置本轮的结果。
- 试用版使用本机滚动识别。选择在线听写前会检查试用版配置和原有语音配置。只有手动选择在线模式才调用现有实时听写服务。服务端走 dictation，前端指定 zh，不开启工具或自动分段。试用版发起的在线会话在托管服务 503 时中止。不会把密钥写进包或桌宠。
- 模型来自 sherpa-onnx-paraformer-zh-small-2024-03-09，模型来源说明位于包内 Contents/Resources/speech-zh/README.md。使用 sherpa-onnx-node 2.0.4。分发前需复核模型和第三方库许可。测试录音来自 Yue Tan 的 [audio-cmn](https://github.com/hugolpz/audio-cmn) HSK 词段，CC BY-SA，仅用于本地回放，未随应用分发。
