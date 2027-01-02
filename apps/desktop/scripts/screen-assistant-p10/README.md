# P10 本机控件操作试用

按 P9 的说明准备资源，退出其他试用程序，再依次构建和验证。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p10
APP="$PWD/tmp/screen-assistant-p10/package/mac-arm64/JuggleWork P10.app"
node --test apps/desktop/electron/screen-assistant/*.test.mjs apps/desktop/electron/pet-window.test.mjs
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p10/verify.mjs "$APP" --full
```

最后一条使用开发 Electron 的设备控制权限，加载交付包及其原生助手，注入本机语音识别终稿，实际操作计算器、词典、时钟和字体册。需要空的词典搜索框、可滚动的字体列表、普通计算器和中文系统。脚本不使用麦克风，真实语音需另测。

真人测试需要设备控制和麦克风，计算器画面核对还需要屏幕录制。请勾选「允许通用控件操作」，取消「仅允许计算器、时钟和字体册」，点击「开始跨应用语音」。逐句说「打开词典」「有哪些控件」「定位搜索框」「点击成语词典」「点击汉语词典」「点击搜索框」「输入春天」「清空搜索」「打开字体册」「向下滚动」「向上滚动」「打开计算器」「七加八等于」「结束对话」。等「正在听」再继续。执行时按 Esc 可急停。

控件点击仅适用于有限名称的原生导航标签、可验证选中状态的按钮和搜索框。普通输入只在已聚焦的空文本框中执行，搜索输入要求唯一可写的空搜索框。不会提交表单。语音指令经过中文规范化，不适合逐字听写。无法确定焦点或效果时停止后续步骤。诊断文件位于 ~/Library/Application Support/com.juggleai.jugglework.p10/p10-status.json，保留最近 512 条状态变化。
