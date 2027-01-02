# P9 本机应用目录

在 P8 的资源准备完成后，按顺序构建。Electron 类型检查会重建 runtime 文件，需与打包串行执行。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p9
APP="$PWD/tmp/screen-assistant-p9/package/mac-arm64/JuggleWork P9.app"
node --test apps/desktop/electron/screen-assistant/*.test.mjs apps/desktop/electron/pet-window.test.mjs
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p9/verify.mjs "$APP"
```

最后一条检测本机应用目录，验证所有列出名称的打开口令和不支持的复合口令。加上 `--windows` 会通过开发 Electron 的设备控制权限，用交付包中的原生助手和控制器切换时钟、词典和计算器，模拟本机识别终稿，无需麦克风。额外带上 `--chess` 会加入国际象棋的往返，仅切换窗口。输出在 tmp/screen-assistant-p9 下。集成测试时不要操作鼠标键盘。

P9 的独立标识为 com.juggleai.jugglework.p9，试用状态保存在 ~/Library/Application Support/com.juggleai.jugglework.p9/p9-status.json。刷新指引时重启助手，重新生成目录。原生端仅检查 /System/Applications、/Applications 及 ~/Applications 的顶层 .app。额外应用须通过签名和标识检查，启动前重新核对。别名冲突时不猜测，若存在其他唯一名称，可使用桌宠列出的名称。系统设置、终端、钥匙串等部分工具不提供入口。目录只用于打开和切换，原有应用的操作范围不变。

试用时不要勾选「仅允许计算器、时钟和字体册」。点击「开始跨应用语音」，看到「正在听」后逐句说「打开时钟」「打开词典」「现在是哪个应用」「切回上一个应用」「结束对话」。窗口必须可见且能提供标准的前台焦点，首次启动、授权页和文档选择器等情况可能需用户先处理。
