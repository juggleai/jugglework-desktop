# 屏幕助手 P0

此开发入口单独启动 Electron 进程和 Swift 探针，固定绑定本次启动的“季度报表 A”。只有测试页内滚动和高亮两种效果。不会激活其他应用、发送模拟点击或把音频发往外部。不会改变桌宠、聊天听写或已安装的 JuggleWork。

## 运行

在 macOS 14+ 的 jugglework-desktop 仓库根目录运行。需要现有仓库依赖、Swift、Node、npm、pnpm。这里使用独立的离线识别模型，便于无账号复现。模型和测试产物都在被 Git 忽略的 tmp/screen-assistant-asr 下，安装包不包含这些资源。

```sh
# 新环境首次运行，安装 sherpa-onnx-node 2.0.4 并下载约 78 MB 的中文模型
pnpm --dir apps/desktop screen-assistant:p0 --setup

# 本机已经准备好依赖
pnpm --dir apps/desktop screen-assistant:p0
```

1. 确保助手面板和报表窗口可见。先点“导出在哪”验证指引，报表右上角应出现橙色高亮，中心计数保持为零。
2. 在测试应用内按住 Control + Option + J 或“按住说话”，看到“请说话”后说“往下翻一页”，松开。首次使用真实麦克风可能需要系统授权，若在授权时取消了这一轮，请重新按住。冲突时仅用按钮。首期不会在其他应用位于前台时开始录音。
3. 面板显示转写、录音准备、识别和松开到结果耗时。滚动距离固定为 240 px。试试“向上滚动”“导出按钮在哪”“不要往下翻”。无匹配不执行。Esc、停止、移窗、切出、锁屏或超时取消当前请求。关掉任一测试窗口结束演示。
4. 比较首次与后续各 10 次。记录漏首字、口令识别、松键至反馈、取消后是否执行。权限、实际麦克风和环境噪声均会影响结果，样本回放不能替代这些数据。

## 自动验证

请先关闭演示以释放独占快捷键。默认全量验证会在两个同名 Electron 窗口和一个原生 AppKit 测试程序间切换焦点，需保持桌面可交互。后台验证跳过焦点切换与原生程序。两种验证均不请求真实麦克风，经 AudioWorklet 传入已有 WAV 语音。

```sh
pnpm --dir apps/desktop screen-assistant:p0 --verify
pnpm --dir apps/desktop screen-assistant:p0 --verify --background
node --test apps/desktop/electron/screen-assistant/commands.test.mjs
(cd apps/app && bun test tests/voice-dictation.test.ts tests/composer-voice-insertion.test.ts)
```

输出为 results.json 或 background-results.json、panel.png、target.png。窗口 ID、进程启动时间、PID、应用标识、窗口边界与本次令牌一起检查。AX 可用时单独查找测试按钮，不读取表单值。permission_denied 表示只测了窗口元数据。操作效果由 fixture.js 提供，控件定位成功与否请看 axStatus 和 native 中的 ax 字段。

## 代码

- packages/handsfree/native/HandsFree/Sources/ComputerUse/AssistantProbe.swift 实现 assistant 子命令和独占热键。与旧 MCP 的激活路径分离。
- apps/desktop/electron/screen-assistant 负责 stdio 请求匹配、连接异常和口令规则。
- 本目录 main.mjs 管理单次运行、验证结果和清理。panel.js 负责录音，capture.js 采集 16 kHz 单声道音频，asr.mjs 只在本地解码。原生模块和模型仅为开发测试依赖，发布前应另行评估模型授权、体积和签名。
- verify.mjs 通过独立观察页面状态及 native-fixture.swift 上报的事件计数验收。命令行 --verify 使用录音样本和测试触发事件，不能验证物理快捷键、麦克风权限、真实正向语音口令或远端 Realtime 的表现。
