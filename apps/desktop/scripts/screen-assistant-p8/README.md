# macOS P8 跨应用语音试用

在 Apple Silicon 上复用 P3 的固定版本中文模型和 P4 的本机视觉资源。按 P3、P4 的说明准备资源后，在仓库根目录执行以下命令。

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/desktop build:electron
pnpm --dir apps/desktop screen-assistant:p8
APP="$PWD/tmp/screen-assistant-p8/package/mac-arm64/JuggleWork P8.app"
codesign --verify --strict --deep "$APP"
node --test apps/desktop/electron/screen-assistant/*.test.mjs apps/desktop/electron/pet-window.test.mjs
```

## 试用范围

在桌宠中点击「开始跨应用语音」后，等待「正在听」。只有本机转写终稿可触发操作。用「然后」连接最多五步。任何一步无法解析时整句不执行，执行途中无法核验时不再派发下一步。已经完成的步骤不会撤销。录音时说「结束对话」可提前停止。执行期间麦克风暂停，用 Esc 中止。

- 计算器普通模式支持双整数四则运算、续算、读数。可单独关闭画面核验。开启时只查看该计算器窗口。
- 时钟只切换页面。字体册只在空搜索框搜索，并只允许清空本轮填写且仍一致的内容。可用「指一下七按钮」等指令只读定位控件。
- 默认检测本机七个候选应用。访达、Safari、Chrome 仅启动或切换，文本编辑还支持在唯一垂直滚动区域滚动。没有可绑定的标准窗口时请处理应用自己的对话框。限制开关可收窄为计算器、时钟、字体册。
- 失焦后需重说应用名。仅保留本轮两分钟内计算结果用于重新绑定，进程、启动时间、窗口号、结果状态和读数都要一致。不会重复提交写操作。

## 联调

先退出其他试用版，准备普通计算器、空搜索框的字体册和时钟。首项会在真实窗口写入测试算式、切换时钟视图、搜索并清空宋体。使用模拟识别终稿，另两项使用既有中文录音。需要开发 Electron 的设备控制权限，录屏未开启时首项仅检查系统控件。

```sh
RUN=apps/desktop/node_modules/.bin/electron
"$RUN" apps/desktop/scripts/screen-assistant-p7/verify.mjs "$APP" --round-trip --p8
"$RUN" apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator
"$RUN" apps/desktop/scripts/screen-assistant-p5/verify.mjs "$APP" --calculator --fault
```

试用版诊断文件在 ~/Library/Application Support/com.juggleai.jugglework.p8/p8-status.json。只保留最近 512 条状态变化。验收核对同一轮的 binding、sequenceState、completedBatches、visualCheck、result、voiceStop 和释放事件。passed 只为 P3 的固定算式 7+8=15 设计，下一次聆听时清零。

普通桌面包的本机语音入口默认关闭。内部灰度需在签名前由构建配置一起打包 speech-zh 资源、设置 JUGGLEWORK_LOCAL_GUIDE=1，并在本地工作区的电脑操作设置中开启屏幕指引、受限操作与语音。普通包不自动弹出助手或保存试用日志。关闭环境开关并重启可回退到原有路径。该入口仍需在正式签名包单独验证。

在仓库根目录运行 `node apps/desktop/scripts/screen-assistant-p8/check-capture.mjs` 可用已有录音对照 P7 和 P8 的拾音分段。运行 `node apps/desktop/scripts/screen-assistant-p8/check-session.mjs` 只读核对最近一轮 P8 的绑定、动作顺序、视觉验证次数和会话释放。诊断记录没有语音正文，须另行观察窗口和桌宠，确认说出的数字、字体与返回值。
