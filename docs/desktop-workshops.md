# 官方桌面工坊接入（ABI 1）

适用范围：受信任的官方浏览器模块，使用现有会话、工具面板、项目、文件预览和 Worker 接口。不是任意第三方脚本沙箱。模块与主界面共享渲染进程、DOM 和 React；签名前必须审查代码、依赖、样式和数据访问。不得从网络加载实现、执行外来脚本或把密钥打包进模块。

## 最小可运行包

在独立目录 `notes/` 放置 `studio.mjs`。包内的 React 来自宿主，其他依赖须自行打包；使用 `createParser()` 时另放 `parser.mjs`，不使用时打包器自动补空模块。

```js
export const abi = 1, version = "2.0.0";
export function activate({ react }, createParser) {
  function Studio({ workspaceId, sessionId }) {
    const key = JSON.stringify(["workshop-notes", workspaceId, sessionId]);
    return react.createElement("textarea", {
      key, "aria-label": "本机笔记", defaultValue: localStorage.getItem(key) ?? "",
      onChange: event => localStorage.setItem(key, event.target.value),
    });
  }
  return { Studio, description: () => "打开本会话的本机笔记" };
}
```

在 `apps/desktop` 运行（输出必须是新文件）：

```powershell
node scripts/buildWorkshopPlugin.mjs --id workshop-notes --version 2.0.0 --dir notes --out package.zip
```

打包器生成固定声明 `workshop.json`，只收录声明和两个非空 UTF-8 模块，单模块上限 8 MiB。模块必须自包含，`abi` 和 `version` 必须与包匹配。不要复用已经发行的版本号。使用已有受控签名流程 `scripts/signDesktopPlugin.mjs` 生成 `release.json` 和 `release.sig`，发行工具和开发目录工具都支持 `--workshop workshop-notes@2.0.0`。不要将签名密钥放进工作区。发布仅限正式授权的发行流程。

在受控 `desktopPlugins.entries` 配置中添加条目，名称由配置提供，不得自定义下载地址：

```yaml
- id: workshop-notes
  name: 笔记工坊
  version: "2.0.0"
  target: universal
```

ID 匹配 `^workshop-[a-z][a-z0-9-]{0,47}$`；版本为 `2.x.y`，每段无前导零、最多 20 位。旧客户端可能忽略新 ID。目录只展示，不自动下载；用户安装且启用后，组织策略允许的本地桌面会话才加载模块。移除插件不删除用户数据，插件须按 ID、工作区、会话或项目 ID 区分数据。

## 可选扩展点

- `activate(shared, createParser, services)` 同步返回对象，`Studio` 是必需的 React 函数组件。可导出 `styles` 字符串，选择器应限定在自己的容器。卸载时组件清理副作用，可返回 `dispose()` 释放模块级资源。
- `title()`、`description()` 返回显示文本，缺省用目录名。默认直接打开面板。提供 `ProjectPicker({workspace,session,open,close})` 时必须同时提供 `snapshot(workspace)`、`subscribe(notify)`、`projects(raw)`。快照是稳定字符串或空值；解码结果为 `{ projects: [{id,title}], sessions: { [session]: projectId } }`。先保存绑定并通知，再调用 `open(card)`。项目选择器、导入格式和存储迁移由插件负责。
- 每个工坊在会话“＋”菜单中只显示一次。带选择器的工坊可额外导出 `chatProject: { instruction: string, create(workspace, session, description): { id, title } }`。点击后选中可移除的输入框标签；未绑定项目时可点标签旁的文件夹打开已有项目。标签不是草稿文本，不能靠粘贴或历史回填激活。宿主在空闲本地会话中发送用户的纯文字描述和独立的合成指令，消息获接收且原会话和插件实例仍有效时才同步调用一次 `create`。插件负责命名、保存和通知，返回后宿主打开项目面板。此接口不授予媒体生成或付费权限。
- 项目管理位于右侧面板顶部、全屏按钮旁。工坊可选导出 `projectActions = ["new", "switch", "rename"]` 的子集，宿主仅显示声明的快捷操作和“管理全部项目”。快捷操作通过 `ProjectPicker` 的 `action` 属性指定初始界面；管理全部时不传具体操作。插件负责校验与持久化；切换、重命名后，已经选中的同一工坊对话标签跟随本会话绑定，普通聊天不会被自动切换。
- 3D 工坊的描述用于项目命名和预填文字提示词，生成仍需另行操作。未声明 `projectActions` 的已发布包（如 2.5.0）点击面板项目名直接打开完整选择器。只有选择器的旧包（如 2.2.0）从“＋”唯一入口也能打开选择器。不要覆盖已发布的签名包。
- 工坊可选提供 `chatProject.image(workspace, session, projectId | undefined, caption, image: Blob): Project`。选择工坊后，输入框支持粘贴、拖入或选择一张静态 JPG、PNG、WebP（宽高各 128–5000 像素，≤ 6 MiB）。可以只发图。先加图片再选工坊时使用压缩前的源文件。宿主检查原始字节和尺寸、解码并固定快照。聊天只发送文字说明与可选配文，仍属于普通聊天模型回合；不传图片、附件路径或工具访问说明，不允许执行生成、编辑或其他工具。缺少此能力的旧插件仍只接收文字。
- 消息获接收后，宿主复核插件实例、会话、项目绑定与附件，才一次性交接图片并打开工坊。3D 插件复用当前项目；若无绑定，则按配文或默认名称新建。参考图按工作区、会话和项目隔离，仅在内存中暂存，替换、移除或退出面板会释放预览。配文不是图生模型的提示词，不改写已有项目描述。未配置模型时仍可预览和移除。
- 只有用户点击“确认费用并生成”，插件才向本地 `model3d.generate` 传递 `mode: "image-to-3d"` 与 `sourceImage: { mime, base64 }`，不得混用 `prompt` 或 `sourceImagePath`。受保护的服务重新校验编码、静态格式、尺寸及实际解码，使用完整图片摘要绑定幂等请求，原生弹窗只展示格式和短摘要。用户确认后再次核对权限和模型配置，才提交给提供商。普通扩展仍仅支持原有路径接口，不开放隐藏目录。拒绝或失败不替换原模型；新模型可预览后才记录新路径。
- 多轮工坊还可提供 `chatProject.prepare(workspace, session, projectId, text)`，返回当前状态说明 `instruction` 与一次性 `apply(command, signal)`。创建或从管理入口打开后保留“工坊 · 项目名”标签，点击标签退出；重新选择时恢复会话绑定。插件只向当前聊天模型提供项目名、提示词及有限的模型状态摘要，不发送模型文件或工作区路径。工具 `jugglework_workshop_plan` 只回传数据，不执行代码。宿主在消息接收后匹配原始会话快照中的用户消息、合成指令、随机回合标识和唯一完成的工具输入输出，正常结束后才交给原插件实例处理。停止、退出、切换会话、停用、超时均不重放。
- 3D 编辑需要保持项目面板及模型打开。没有模型时可修改文字描述，但不创建几何体。模型编辑复用手动历史、校验和自动保存，单轮最多 32 个部件及 32 个材质；状态摘要最多列 64 个部件和 32 个材质。视角和自动旋转不进入模型撤销栈。删除和导出需要二次确认。不提供生成、脚本、路径或任意文件写入命令。客户端、OpenCode 扩展和新增接口的签名插件需配套更新。
- `Preview` 与 `extensions`（小写、无点的后缀数组）注册文件预览；`Assets` 注册工具栏。预览接收 `workspaceId` 和相对路径 `path`，不自动获得文件内容或任意文件读取权。`Studio` 接收 `workspaceId`、`sessionId` 和可选的 `projectScope`。普通新包没有原生能力，`full` 为 `undefined`。不要依赖宿主内部模块、全局桥或其他插件的服务。
- `createParser()` 返回已校验的独立 Worker；任务结束调用 `terminate()`。每次模块加载使用新的短期单次 URL。不同插件即使版本相同也有独立的模块和生命周期。
- 新增系统权限、文件解码格式或付费服务需要另行审查宿主契约。旧声明式 1.x 不激活。旧 `juggle3d.json` 的精确签名格式仍可验证，但旧实验包依赖的五个 HTTP 地址及 `threeDGame` 桥已移除。应先部署新版宿主，再以未发行过的更高版本更新插件；不要原地替换同版文件。升级与卸载不清除项目和模型缓存。

## Dev 公开目录与本地目录

仅未打包的 Dev 主进程读取 `JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG` 指向的绝对路径。设置或取消该变量后须重启 Dev 主进程，修改同一文件中的条目后刷新目录即可。正式版完全忽略该变量。

本地文件采用 `{"schemaVersion":1,"entries":[{"id":"workshop-notes","version":"2.0.0","target":"universal"}]}` 格式，只需列出测试插件。两份目录分别校验，平台专用版本优先于通用版本，同 ID、同平台时本地优先；不会自动安装或降级已安装的工坊。本地文件缺失或无效时保留公开列表；公开目录不可用时仍可列出本地测试条目。下载始终使用指定 CDN，并执行正常验签和授权。

### 声音工作台：从当前源码安装（仅本地开发版）

完全退出已运行的开发版。在桌面仓库根目录执行 `pnpm.cmd run dev:sound`（Windows PowerShell）或 `pnpm run dev:sound`（macOS/Linux）。使用默认的本机 Vite 启动方式，不指定外部启动地址或远程调试端口。此命令走正常桌面开发启动流程，首次准备开发依赖、加载其他插件的公开目录可能需要网络。

1. 看到终端提示「声音工作台（本地开发版）已加入插件市场」后，打开插件市场的公开目录，搜索「声音工作台」或 `JuggleSound`，点击安装，确认已启用。
2. 在本地工作区会话输入框点「＋」→「声音工作台」。未绑定项目时，点输入框标签旁的文件夹 →「创建并打开」，无需向聊天模型发送消息。已绑定项目时，点右侧面板顶部的项目名管理项目。
3. 如需生成，在「设置 → AI 提供商」配置个人音频模型。真实生成、克隆和远端设计可能产生服务商费用。

此专用启动方式只为 `workshop-sound` 增加本地来源；从本仓库编译并在内存中签名，不从 CDN 获取声音包，不接受外部 ZIP。开发密钥由系统安全存储加密，安装记录独立于普通开发版和正式版，安装及权限校验不变。重新体验请仍用 `dev:sound`；修改插件源码后须重启并卸载再安装同版本，项目数据保留。普通 `dev` 和打包版不加载此来源。

### 音乐工坊：本地器乐开发版

在桌面仓库根目录运行 `pnpm.cmd run dev:music`（macOS/Linux 为 `pnpm run dev:music`）。先退出其他开发版，使用默认本机 Vite，不指定外部启动地址或远程调试端口。等待「音乐工坊（本地开发版）已加入插件市场」后手动安装并启用。普通 `dev` 和正式版不加载该本地来源。请勿同时指定声音与音乐两个开发目录。音乐开发版使用独立开发密钥和安装记录，开发启动及公共目录加载可能联网。

1. 在本地会话选「＋ → 音乐工坊」，直接输入创作描述（例如「日落海边的轻快配乐，96 BPM」）。输入框没有文件夹按钮。消息发送成功后，右侧打开新项目，自动制作两版 8 小节器乐小样。音乐标签留在已发消息上，输入框恢复普通聊天。再次选择音乐工坊会开始新项目。
2. 保持该会话的音乐项目面板在前台，可直接说「把速度改成 108 BPM」或在歌曲项目中说「把副歌改成：晚风吹过海岸」。明确的修改消息也带音乐标签。段落歧义时先指定段号。普通聊天不绑定项目，关闭或切走面板后停止关联。聊天会将你输入的正文发给所选聊天模型，可能有聊天费用；不自动附带本地私有原文。
3. 右侧面板标题可管理项目。工作区索引仅保存项目卡片及会话绑定，草稿与历史按工作区、会话和项目隔离。出现「仅留在内存」或冲突提示时先保留修改再关闭。修改草稿不会覆盖原小样，点制作新小样即可试听新速度。试听 A/B 后选成品并下载 WAV；自填歌词成品可确认另存制作时的明文歌词。歌词、风格和简报是创作笔记，本地合成不演唱、不解释提示词。

`workshop-music@2.2.1` 为 ABI 1 零授权插件，不要求声音工作台，不调用音乐 API。从旧版更新时，先保存草稿，用原开发数据目录重启音乐开发版，再到插件市场点击「更新」，不必卸载。仅刷新网页不会更新签名包。`apps/desktop` 目录下运行 `pnpm.cmd run test:music-plugin` 验证签名安装，`pnpm.cmd run test:music-studio` 在隔离 Electron 会话验证实际播放、下载和重载。开发测试使用临时签名材料，不是正式发行签名。

#### 首次创作完整歌词

选择音乐工坊，发送「写一首关于毕业季的校园民谣，副歌押江阳辙」。保持右侧项目打开。桌面优先校验本轮工具提交的定稿；若没有调用工具，等回复结束后在本地识别本轮助手正文，不额外请求模型。工具调用出错不会转为文本导入。

单版歌词有明确歌名、分段标题、主副歌各至少两行，且没有明显歧义时，自动填入「自填歌词」。支持《歌名》、Title、Markdown 标题，以及中英文的主歌、预副歌、副歌、桥段、前奏和尾声。重复段保留顺序，多个同名段请按页面序号指定。整次写入可撤销或重做。标题和歌词不进入公开项目索引，原始需求仍在「歌曲灵感」。

标题缺失或存在多个版本时，回复下方会显示「歌词预览」。多版先选一版，核对内容后点「导入音乐工坊」。成功后显示已写入段落数。预览只对当前活动项目的首发回合有效，请在发送下一条消息、切换项目或刷新之前操作。历史消息不会自动重放。

仅当模型明确给出五项有效分数时，展开「歌词 · 模型自评」可查看叙事与意象、韵律与字调、可唱性、Hook、风格与原创表达，每项 20 分。它是模型的文字判断，不是对真实演唱的测量。改稿后隐藏旧分数。手动修改、切走项目或回复不完整时不自动覆盖草稿。只写片段、纯音乐、点评和提示词请求不自动导入整首。未识别到可预览的结构时仍可手动复制。

#### 查看自动选用的技能

展开右侧「创作技能」，勾选表示本项目最近一次发送时选用的技能，不代表模型已完成或已写入。记录仅在内存中，重载后清空。插件按当前需求和草稿模式在本地选择 `domains/music/skills/<id>/SKILL.md` 的内容，随一次普通聊天请求提交，不注册全局技能，不为每项技能单独发请求。

- 「写一首关于毕业季的民谣歌曲」：音乐制作人、风格设计、歌曲结构、专业编曲、专业作词、演唱设计。整首定稿可自动填入歌词页，不会自动改变右侧器乐小样或生成人声。
- 「为游戏设计可循环的纯音乐」：纯音乐创作，不加入人声技能。「分析这首歌的和弦」使用乐理与作曲；「给一份音乐提示词」仅输出可复制文本。
- 「点评这段副歌」使用作品评审，只读；请在聊天中提供希望评审的内容。明确写入如「把副歌改成：晚风吹过海岸」使用精准改稿，仍需本轮工具校验，不自动上传已有歌词。

## 受控服务

默认无权限。`buildWorkshopPlugin.mjs` 打包时可重复指定 `--grant`；签名人员须独立审核并向 `signDesktopPlugin.mjs` 提供相同权限集合，不能从包自动照抄。签名清单 `workshopGrants` 必须与包内规范化声明的摘要一致。未知、重复、缺失或额外授权均拒绝。市场条目不能授权。新版 3D 包需要 `--grant media:model3d --grant directory:list --grant game:assets`，只导出图片的工坊可以只申请 `--grant game:assets`。

| 权限 | 接口与限制 |
| --- | --- |
| `directory:list` | `full.tree.file.list({path})`，绑定工作区根，只允许安全相对目录。 |
| `media:model3d` | `full.client.model3d` 提供 `models(mode)`、`jobs()`、`generate(body)`、`assets()`、`preview(path)`；预览和资产栏的 `client` 只有后两项。工作区、会话、插件和版本由宿主绑定。 |
| `media:audio` | 声音工作台通过 `full.client.audio` 访问个人音频模型、合成任务和作品。宿主绑定工作区及会话，聊天改稿不会自动生成。 |
| `voice:enroll` | 需同时具备 `media:audio`，用于授权录音克隆、音色设计、私有试听及音色管理。上传录音和远端建档需原生确认。 |
| `game:assets` | `activate` 的第三个参数提供 `services.gameAssets(request)`；须另有已安装的游戏服务和已授权本地游戏工程。 |

媒体服务由服务端注册表选择，不接收插件自定义的地址或权限名。接口前缀为 `/workspace/:id/workshops/:plugin/:version/media/:service`。读取使用 GET，生成及音频任务、音色管理写操作使用 POST。服务端复核本地工作区、安装签名、当前启用版本和组织策略；生成另需可写权限、可信费用确认及提交前复核。普通聊天直接使用共用生成运行时，不要求安装工坊。授权不提供同一主框架中不同脚本之间的进程隔离。

### 游戏资产写入示例

先调用 `{kind:"targets"}` 列出目标，用户明确选择后用 `{kind:"inspect", workspaceId, projectId}` 取得 `revision`，再提交：

```js
const result = await services.gameAssets({
  kind: "import", workspaceId, projectId, revision,
  files: [{ name: "badge", format: "png", bytes: pngBytes }],
});
```

每批 1–16 个文件。`png` 和 `glb` 使用 `Uint8Array`，`json` 使用受限的规范 JSON 文本（最多 4096 字节）。`name` 仅为逻辑名，不包含路径或后缀。可选 `module: {name:"asset", exports:[{name:"badgeUrl",type:"url",from:"badge"}]}` 由宿主生成固定代码；`url`、`bytes`、`json` 分别引用 PNG、GLB 和 JSON，`from:null` 表示空值。不接收插件提供的脚本或任意路径。宿主校验图集边界，不规定相机、朝向或网格。单批含内嵌副本不超过 8 MiB，预览合计 32 MiB，工程合计 64 MiB。写入 `assets/<已验证插件 ID>/<UUID>/`；修订冲突必须重新确认，不自动重试。

## 离线验收

在 `apps/desktop` 运行 `node --test --test-concurrency=1 electron/workshopPlugin.test.mjs electron/juggle3DProtocol.test.mjs electron/three-d-local.test.mjs`。夹具使用临时目录、临时签名密钥和内存下载源；同一个渲染页面测试笔记工坊与 3D 工坊同版本共存、独立 Worker、升级及卸载。完整安装包仍需单独验收。

在 `apps/desktop` 运行 `node --test --test-concurrency=1 electron/game-asset-host.test.mjs electron/game-asset-import.test.mjs electron/three-d-dev-sample.test.mjs electron/three-d-game-scene.test.mjs electron/three-d-workshop.test.mjs` 验证纯 PNG、图集、模型、安全写入与模拟生成。在 `apps/server` 运行 `bun.cmd test --no-env-file --isolate src/routes/workshop-media.test.ts src/media-generation/three-d-runtime.test.ts` 检查旧路由关闭、撤权和普通聊天独立生成。
