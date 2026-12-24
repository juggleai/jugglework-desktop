# P7 跨应用语音

在 Apple Silicon Mac 上复用 P6 的语音和视觉资源。从仓库根目录执行。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p7
APP="$PWD/tmp/screen-assistant-p7/package/mac-arm64/JuggleWork P7.app"
codesign --verify --strict --deep "$APP"
node --test apps/desktop/electron/screen-assistant/*.test.mjs apps/desktop/electron/pet-window.test.mjs
```

## 复测

先退出其他试用版。开发 Electron 需要设备控制权限。请在普通模式的计算器、空白字体册搜索框和可见的时钟主窗口上测试。应用未启动时，集成测试会启动它们。第一个脚本使用模拟语音转写，驱动真实窗口切换，选择秒表、搜索宋体、清空本轮输入、显示世界时钟和切回计算器。另两项用已有语音运行 P6 正常及故障注入回归，并独立创建临时计算器进程。

```sh
RUN=apps/desktop/node_modules/.bin/electron
"$RUN" apps/desktop/scripts/screen-assistant-p7/verify.mjs "$APP"
"$RUN" apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator
"$RUN" apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator --fault
```

## 语音模式

桌宠 → 屏幕指引 → 开始跨应用语音。此模式只接收本机最终语音转写。等待「正在听」后再说下一句。

- 打开计算器，三加二等于
- 打开时钟，切到秒表
- 打开字体册，搜索宋体
- 清空搜索
- 切回计算器，再乘以四
- 现在显示多少
- 停止

控制器只接受固定的系统应用和限定操作。NSWorkspace 发起一次激活，按系统路径、应用标识、进程、前台焦点及窗口边界重新绑定。每次切换都停止旧画面，丢弃先前的操作凭据。计算器在授权后核对画面，时钟和字体册仅核对系统控件。仅在进程、窗口和显示值相符时复用本次会话的计算结果。不会在应用之间传递输入文本。字体册只向空搜索框填写内容，清空时要求仍为同一窗口且搜索词完全一致。聆听时发生手动接管会丢弃本句、解除绑定，继续等待带有应用名的指令。执行时接管以及按 Esc 或语音停止会中止后续操作。P7.1 对字体册搜索独立纠正「送体」「宋品」等识别偏差，同时检查搜索词和列表变化。

试用包标识 com.juggleai.jugglework.p7，日志位于 ~/Library/Application Support/com.juggleai.jugglework.p7/p7-status.json。保留最多 512 条状态事件，不含问答原文、搜索词、截图或原始音频。按事件时间检查 binding、target、boundWindow、appAction、outcome、batch、verifiedKeys、visualKeys 和 voiceStop。passed 只用于固定的 7+8=15 测试。

## 往返续算回归

在测试用计算器显示 0 或已完成的结果、字体册搜索框为空时执行。脚本会在真实计算器中新增两条试算记录，并切换时钟页面和字体册搜索。该测试以模拟终稿输入，检查切回同一窗口后能否从 15 续算至 75，并将结果写入 tmp/screen-assistant-p7/evidence/round-trip.json。运行测试的进程没有录屏权限时，仅核验系统控件。

```sh
"$RUN" apps/desktop/scripts/screen-assistant-p7/verify.mjs "$APP" --round-trip
```
