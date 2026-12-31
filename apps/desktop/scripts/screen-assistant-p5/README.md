# P5 试用与复测

在 Apple Silicon Mac 的 jugglework-desktop 根目录运行。使用 [P4 构建环境](../screen-assistant-p4/README.md) 与同一套校验过的本地权重。仅当缺少 tmp/screen-assistant-asr 时执行 P0 的 --setup，准备好中文模型后退出 P0。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p5
APP="$PWD/tmp/screen-assistant-p5/package/mac-arm64/JuggleWork P5.app"
codesign --verify --strict --deep "$APP"
node --test apps/desktop/electron/screen-assistant/*.test.mjs
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP"
```

### P5.1 焦点与连续对话复测

先退出其他试用版，关闭已有的屏幕指引。执行以下命令会新建一个独立的系统计算器实例，测试程序只在确认 PID 和窗口编号对应后绑定。它使用已有的普通话音频和程序逐键确认，检查每次系统回读、自动恢复聆听、停止释放音轨。开发 Electron 有录屏权限时还要求四次视觉回执。查看 calculator-focus.json 的 visual 字段，区分两种验证范围。

```sh
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator --fault
```

第二条命令在测试程序内模拟一次收音错误和一次中间转写错误。验收要求恢复后只执行一次算式，自动续听且停止后活跃音轨归零。每次手动开启的本地连续对话最多恢复两次，沿用原静默截止时间。用户停止、麦克风占用和首次权限失败均不重试。

真实试用时，打开已清零的基础计算器，选「开启实时视觉」「视觉操作」「连续对话」。开始时仅前置一次已绑定的计算器。在「正在听」时说“七加八等于”，每次点击桌宠「确认点击」后等待画面验证。看到 15 并恢复聆听后问“现在显示多少”，再说“结束对话”。不要手动按计算器按键。

焦点校验未通过时暂停麦克风，20 秒内恢复后重新听新指令。确认或执行期间接管会中止。测试窗口共享角标可在下方构建 readout 后运行 `tmp/screen-assistant-p5/readout --visibility`。全窗检查只对计算器自己在标题栏固定位置创建的 66 × 20 点共享角标做例外。按键检查没有例外。P5.1 在本地状态文件保留最近 128 条计算器状态变化，启动新进程后重置，不存口令正文、音频或截图。

脚本从应用包加载实际的页面、音频采集、控制器、模型与原生助手。隔离配置，禁止网络和硬件麦克风，使用 P2 准备的已有普通话词段。视觉试用需要 macOS 14.4 以上，助手只能在自己的固定试用窗口里激活「交换项目」。错误确认 ID、交换后的 OCR、提示、追问、清空、两次自动断句和停麦均有断言。

下列测试单独运行。延迟测试需要 P4 的 dynamic.mjs 产生的两张试验卡片图片。系统计算器测试要求开发 Electron 有设备控制权限，且其他版本的指引面板已关闭。--calculator 在专用计算器进程中进行 4 次测试程序确认，不会选取已打开的计算器窗口。原有显示值可能被新实例继承，非零输入会导致安全中断。此项只验证按键与系统控件回读。

```sh
node apps/desktop/scripts/screen-assistant-p5/latency.mjs "$APP"
apps/desktop/node_modules/.bin/electron apps/desktop/scripts/screen-assistant-p3/verify.mjs "$APP" --calculator
src=packages/handsfree/native/HandsFree/Sources/ComputerUse
swiftc -parse-as-library apps/desktop/scripts/screen-assistant-p5/readout.swift $(find "$src" -maxdepth 1 -name '*.swift' ! -name main.swift) -o tmp/screen-assistant-p5/readout
tmp/screen-assistant-p5/readout
```

readout 需要一个可见的系统计算器，只核对屏幕显示区和按键是否能从系统控件树解析。不会打印读数。应用自带的实时视觉要求为独立标识 com.juggleai.jugglework.p5 授予设备控制和录屏。应用状态在 ~/Library/Application Support/com.juggleai.jugglework.p5/p5-status.json，核对本轮连续状态、画面编号、视觉回读及时间，勿将过去的 verifiedFrame 误当成本次新答案。passed 是 P3 的固定语音算式验收标记。

## 行为边界

- P5 通过 dialogueTrial 开关启用。仅在用户开启的本地中文会话中做能量断句。每次录音最长约 18 秒，静默 60 秒或达到 5 分钟结束连续会话。文字回答和待确认期间暂停麦克风。点击「结束对话」仅停止自动收音，点「停止」同时关闭视觉并清空上下文。
- 保留本窗口最近 4 轮问答、最多 4 个不同的相邻读数。与前文有关的问题最多附带两轮短文本。切换窗口、结束视觉、锁屏和会议会释放原有视觉会话。模型进程在窗口内复用，空闲 90 秒后释放。
- 画面变动后延迟约 360 毫秒确认状态，普通窗口只提示识别出的内容变化，计算器提示前后数值。读数优先从已绑定的系统计算器专用显示区获取。普通视觉问题由本机模型处理，模型输出不能直接执行动作。
- 视觉操作仅覆盖系统基础计算器和受控的试用卡片。原生层对计算器校验应用身份、焦点、画面版本、控件和一次性操作票据。每次按键后，需看到更新的稳定画面、显示区像素变化和与回执一致的系统值。输出区 OCR 能匹配时额外标明。缺失证据会停止操作，不自动重放。
