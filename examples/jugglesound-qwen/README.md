# JuggleSound · Qwen3-TTS 单用户自托管服务

这是桌面 `qwen3-voice-design` 协议的参考实现，不是 Qwen 官方 HTTP API。目标是让用户从两段原创试听中选一段，保存后即使服务重启，也能用同一份参考读新文案。**不接收外部真人录音**，不提供通用克隆、模型下载或云端计费。桌面客户端不依赖 Python。

已验证桌面 TypeScript 适配器 → 本机 HTTP → SQLite 加密存取 → 重开服务和数据库 → 删除。自动测试替换了推理端；没有在真实 GPU 上验证依赖组合、模型效果、显存、长文截断或延迟。请先按下文实测，不要直接用于生产。

## 1. 只验证代码（不下载模型）

在桌面仓库 `examples/jugglesound-qwen/` 下运行，使用 Node.js 24.22 或同系列更新版本、Python 3.12/3.13。测试和验收脚本直接引用仓库内的 `apps/server/src/media-generation/sound-adapter.ts`，因此请保留仓库结构。

```sh
node --test bridge.test.mjs
python -B -m unittest -v test_worker
```

测试使用随机临时凭据、随机回环端口和独立数据库。不支持用模拟输出代替真人核听。启动正式进程没有模拟推理开关。

## 2. 单机部署（需要 NVIDIA GPU）

推荐 Ubuntu 24.04 或带 GPU 支持的 WSL2，使用非管理员专用账号。Node.js 24.22+、Python 3.12、可用的 NVIDIA 驱动、与驱动匹配的 CUDA PyTorch 和 SoX 必须就绪。两个 1.7B 模型同时驻留 `cuda:0`，还需留出分词器、缓存、上下文与临时张量的显存；未实测最低配置。先检查 `nvidia-smi`，不要在生产机器上盲目升级驱动。

以下是 **Bash** 命令，在本目录执行。示例使用 PyTorch CUDA 12.8 源，其他驱动按 [PyTorch 安装说明](https://pytorch.org/get-started/locally/) 替换对应命令。先核对 [Qwen3-TTS 上游](https://github.com/QwenLM/Qwen3-TTS) 的版本、许可和模型卡。`requirements.txt` 是待实测的 SDK 版本选择，不是已验收的完整依赖锁。

```bash
umask 077
ROOT="$HOME/.local/share/jugglesound-qwen"
mkdir -p "$ROOT/models"
sudo apt-get install python3.12-venv sox libsndfile1
python3.12 -m venv "$ROOT/venv"
PY="$ROOT/venv/bin/python"
"$PY" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
"$PY" -m pip install -r requirements.txt
"$PY" -m pip check
"$PY" -I -c 'import torch, qwen_tts; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0))'
sox --version
node --version
```

### 准备本地权重

需要 `Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign` 与 `Qwen/Qwen3-TTS-12Hz-1.7B-Base` 两个完整模型目录，含各自的 `speech_tokenizer`。不要换成 CustomVoice、0.6B 或其他型号。以下命令会联网并占用磁盘；通过 `model_info` 先解析确切的提交版本，再按该版本下载。将版本号记录在部署机，不将权重或密钥加入仓库。已有审核过的本地快照可跳过下载。

```bash
"$PY" -I - "$ROOT/models" <<'PY'
from pathlib import Path
from huggingface_hub import model_info, snapshot_download
import sys
root = Path(sys.argv[1])
for role in ('VoiceDesign', 'Base'):
    name = 'Qwen3-TTS-12Hz-1.7B-' + role
    repo = 'Qwen/' + name
    pin = root / (name + '.revision')
    if not pin.exists():
        revision = model_info(repo, token=False).sha
        if not revision:
            raise RuntimeError('no revision')
        pin.write_text(revision)
    snapshot_download(repo_id=repo, revision=pin.read_text().strip(), local_dir=root/name, token=False)
PY
```

### 初始化与启动

```bash
# 只执行一次。目录必须不存在，不会覆盖原密钥。
node server.mjs init "$ROOT/secrets"
# 此后启动或重启均执行这一行；保持该终端运行。所有参数均为绝对路径。
node server.mjs serve "$ROOT/secrets" "$ROOT/state" "$ROOT/models" "$PY"
```

`init` 生成两个独立随机值：`api.token` 只用于服务鉴权，`vault.key` 只用于音色库加密。不要把它们发到聊天、写进脚本、截图或日志。保护整个目录，Linux 下要求密钥文件无组和其他用户权限；备份音色库时将密钥与数据库分开保管。丢失 `vault.key` 无法恢复音色。启动时 Python 使用离线模式，不会按请求下载权重。模型都加载后才监听 **127.0.0.1:9876**。在另一终端测试：

```bash
curl --fail http://127.0.0.1:9876/healthz
```

空闲时返回 `{"ready":true,"busy":false}`。健康检查不证明音质和完整推理可用。按 Ctrl+C 停止。若另开终端，重新定义 `ROOT` 和 `PY`；不要重新初始化密钥。多次测试使用不同的验收目录。

Windows 桌面配 WSL2 时，先在 Windows 中验证本机 `localhost` 转发能访问该健康检查。独立 GPU 主机可使用经授权的 SSH 本地端口转发，例如 `ssh -N -L 127.0.0.1:9876:127.0.0.1:9876 user@gpu-host`，在桌面端仍用回环地址。不向公网开放端口；不同使用者使用不同实例、密钥、目录及网络隔离。本版不是多租户网关。不要让多个实例共用一个库。

## 3. 实机验收（真实推理，独立于签名插件）

在 GPU 主机的第二个终端、同一源码目录执行。验收脚本只向指定本机端口发送内置的原创文字及该服务返回的 B，使用该实例的专用鉴权文件，不读取桌面设置。建议用专门的测试实例，确认端口由本服务占用。每条命令均为显式操作，按顺序逐条执行。

```bash
ROOT="$HOME/.local/share/jugglesound-qwen"
RUN="$ROOT/acceptance-01"
node acceptance.mjs design "$ROOT/secrets" "$RUN"
```

1. 核听 `A.wav`、`B.wav`：同句中文，音色能区分，不朗读描述，正文准确完整。脚本为核听在私人目录写入明文 WAV；**普通工坊候选不这样落盘**。若不满足要求，停止验收。只有确认保留 B 后才执行下一步。

```bash
node acceptance.mjs save-B "$ROOT/secrets" "$RUN"
```

2. 服务用 Base 检查参考可建提示，随后加密保存该候选。测试目录写入 `test.voice` 私有回执。此时在第一终端 **停止进程，用相同路径重新运行 `serve`**。确认健康检查恢复，不再次执行设计或保存。

```bash
node acceptance.mjs reuse "$ROOT/secrets" "$RUN"
```

3. 核听 `speech-1.wav` 至 `speech-3.wav`，与 B 比较音色、重音和语速。记录重庆、银行、API 和数字的读法，有无串读旧句、漏读、截断或明显音色漂移。检查显存和每次调用耗时。脚本返回成功只证明 HTTP 成功，不能代替上述核听。

```bash
# 仅删除本次独立验收的音色，随后断言配音返回 404。
node acceptance.mjs delete "$ROOT/secrets" "$RUN"
```

4. `delete` 不删除已导出的 WAV。完成后由操作者清理整个测试目录及不再需要的备份。若服务超时，不要换请求名重复建档；保留该目录，确认原服务恢复后使用同一份 B 和同一请求标识核对。

## 4. 桌面端配置

需要包含音频模型配置的桌面版本，以及官方签名并启用的 `workshop-sound`（`media:audio`、`voice:enroll`）。在「设置 → AI 提供商」新增一个个人自定义提供商，地址 `http://127.0.0.1:9876`，**不加 `/v1`**。将 `api.token` 的内容直接填入凭据字段，不加 `Bearer `，不要勾选本地免密。不要使用 `vault.key`。同一提供商配置以下两行，均为音频模型、协议 `qwen3-voice-design`、只选 `wav`、不填预设音色。

| 模型 ID（大小写精确匹配） | 模式 | 配对合成模型 ID |
|---|---|---|
| `Qwen3-TTS-12Hz-1.7B-Base` | 仅语音合成 | 留空 |
| `Qwen3-TTS-12Hz-1.7B-VoiceDesign` | 仅声音设计 | `Qwen3-TTS-12Hz-1.7B-Base` |

工坊中刷新，进入声音设计，先用 1 个候选和短句测试，再测试 2 个。确认保存后选择「用此音色配音」，输入新句子，确认输出。独立脚本创建的音色没有桌面端引用，不会显示在工坊内。桌面按连接身份绑定音色，改变提供商 ID、地址、能力或凭据可能使旧音色无法在桌面继续选用；先验证迁移方案再轮换。

## 5. 协议、数据边界与故障判断

| 接口 | 输入 | 输出 |
|---|---|---|
| `POST /v1/audio/voice-design` | JSON `model, language, text, instruct, response_format` | 单声道 24 kHz PCM16 WAV，最多 10 MiB |
| `POST /v1/audio/voices` | multipart `model, name, language, reference_text, file` | `201 {id}`，`name` 使用私有唯一请求名，不是显示名 |
| `POST /v1/audio/speech` | JSON `model, voice, input, response_format`，可选 `language, speed` | WAV，最多 32 MiB；非 1 倍速由 SoX `tempo -s` 处理 |
| `DELETE /v1/audio/voices/:id` | 该实例的 UUID | `204`，可重复删除 |

- 所有音频请求要求 Bearer 凭据和 `Content-Length`。只接受宿主服务请求，不支持浏览器跨域访问。请求与私有响应不记录到访问日志。推理子进程标准错误不转发，避免敏感信息泄露。
- 未保存时只在服务内存中保留候选校验标记，绑定 WAV、标准化换行后的试听正文及语言，最多 256 条。每条从生成时起 15 分钟有效，重启失效；多候选中最早的可能早于桌面的整组倒计时到期。保存只接受本实例匹配的候选。相同请求名与相同内容重复保存返回原 ID，不再建档；同名不同内容拒绝。
- `profiles.sqlite` 保存随机 ID、带密钥的请求和候选摘要、AES-256-GCM 加密的选中 WAV、原文及语言，不保存声音描述或新台词。每次配音由 Base 根据该参考重建提示，不重新调用 VoiceDesign。删除清除当前数据库记录，不承诺擦除备份、外部导出文件或已经发布的成品。
- `401` 查连接鉴权方式；`400` 查两行模型、语言和 WAV 格式；`404` 查是否使用同一库或音色已删除；`409` 查请求名冲突；`410` 查过期、重启、文本或样音是否被修改；`422` 查推理和参考质量；`429` 等待当前串行任务完成。不要对结果未知的写请求自动重试。
- 启动超时 600 秒，单次推理上限 210 秒，超时进程退出以避免混用迟到的响应。桌面端还有整组任务超时，慢卡建议单候选。建议先跑短句；当前没有长文分段与完整性检测。无法启动时检查绝对路径、端口、密钥权限、依赖版本、CUDA、显存及两个快照的完整性。不能用 `ready` 或离线测试替代真实权重验收。
