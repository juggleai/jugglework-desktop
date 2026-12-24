# P4 单窗口实时视觉

在 Apple Silicon Mac 的 jugglework-desktop 根目录运行。沿用 [P3 构建环境](../screen-assistant-p3/README.md)。仅首次缺少 tmp/screen-assistant-asr 时运行 `pnpm --dir apps/desktop screen-assistant:p0 --setup`，完成后退出 P0。P4 构建会准备并校验固定版本的本地模型和运行库，见 [NOTICE](NOTICE.md) 和 [setup.mjs](setup.mjs)。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p4
APP="$PWD/tmp/screen-assistant-p4/package/mac-arm64/JuggleWork P4.app"
codesign --verify --deep --strict "$APP"
```

独立标识 com.juggleai.jugglework.p4，临时签名。重建前退出正在运行的测试副本。将试用包放到固定位置后再授权，签名内容改变可能需要重新授权。仅试用包启用本地视觉。

## 复测

```sh
node --test apps/desktop/electron/screen-assistant/*.test.mjs
node apps/desktop/scripts/screen-assistant-p4/dynamic.mjs "$APP"
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p4/verify.mjs "$APP"
```

- dynamic.mjs 需要开发进程能读取辅助功能树。它启动原生测试窗口，独立读取控件树，将当前窗口截图和同一问题提供给包内模型。交换自绘标签后验证不同答案和递增的画面编号。仅测试脚本保存自有窗口样本。
- verify.mjs 从包内加载桌宠页面、预加载脚本、主进程指引控制器、助手和视觉运行时，使用隔离的 Electron 配置。检查问答、位置标记和停止。产物在 tmp/screen-assistant-p4/evidence。此测试不使用麦克风，不涉及外部应用。
- 验证者也可启动完整试用包，通过桌宠「试试实时视觉」进行相同操作。macOS 14.4 以上可直接观察本进程演示窗口。外部窗口需要分别授予 P4 屏幕录制和设备控制权限。选择不含敏感数据的窗口，检查输入框遮盖，等待画面编号变化后再提问。诊断文件在 ~/Library/Application Support/com.juggleai.jugglework.p4/p4-status.json。

## 实现边界

WindowVision.swift 限定单窗口，最长边 1280 像素，每秒最多 5 帧。帧变化后异步 OCR，与 GuideWindow 的系统控件按位置匹配。外部窗口无法确定输入区域时拒绝处理。controller.mjs 优先匹配标签，必要时启动独立的本地视觉模型进程。模型只能回答或引用已有目标，返回后再次检查画面版本。进入操作模式时释放采集，原生侧也拒绝在采集期间提交操作。
