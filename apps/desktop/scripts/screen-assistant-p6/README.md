# P6 本机中文语音计算器

使用 Apple Silicon Mac，在仓库根目录复用 P5 的语音与视觉模型。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p6
APP="$PWD/tmp/screen-assistant-p6/package/mac-arm64/JuggleWork P6.app"
codesign --verify --strict --deep "$APP"
node --test apps/desktop/electron/screen-assistant/*.test.mjs apps/desktop/electron/pet-window.test.mjs
```

### 集成复测

关闭旧试用版屏幕指引以释放辅助进程。下列测试独立运行，第一、二项会创建临时系统计算器，只操作绑定过的新进程，开发 Electron 需有辅助功能授权。测试会使用现有语音样本替代麦克风硬件。第二项同时模拟采集错误和临时转写错误。第三项验证视觉模型与记忆。

```sh
RUN=apps/desktop/scripts/screen-assistant-p5/verify.mjs
apps/desktop/node_modules/.bin/electron "$RUN" "$APP" --calculator
apps/desktop/node_modules/.bin/electron "$RUN" "$APP" --calculator --fault
apps/desktop/node_modules/.bin/electron "$RUN" "$APP"
```

### 真人使用

在桌宠中选择普通模式的 macOS 计算器，按需开启实时视觉。选择「操作」或「视觉操作」，再点「连续对话 · 自动计算」。说「三加二等于」，看到 5 并恢复「正在听」后说「再乘以四」，问「现在显示多少」，最后说「结束对话」。

仅 P6 本机语音在计算器操作模式可以直接执行完整的双整数四则算式。可使用零至 999 的阿拉伯数字，中文支持逐位数字或十位数词。接续算式要求同一会话有成功的上轮结果且与当前读数一致。单个按键、未说完整、否定、复合指令和除零不自动执行。窗口处于未完成输入时请先清零。文字输入、其他应用保留原确认流程。

采集在计算期间暂停，按 Esc 或点停止可立即取消后续按键。失焦、手动接管、画面未更新、回执不明时不会重试写操作。连续对话的 60 秒静默、5 分钟总时长和两次采集重连上限不变。

P6 的标识为 com.juggleai.jugglework.p6。状态文件位于 ~/Library/Application Support/com.juggleai.jugglework.p6/p6-status.json，保留最近 256 条计算器事件。检查 batch、batchSize、completedBatches、batchMs、verifiedKeys、visualKeys、voiceStop 和事件顺序。每轮开始时 verifiedKeys 重置，passed 只验证固定的 7+8=15。诊断不保存原始问答、语音或屏幕截图。
