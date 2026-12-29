# Code Review Bridge v2：桌面界面验收

## Windows x64

从仓库根目录运行。需要已安装的仓库依赖、Git 历史 `5042d80c3`、Windows `curl.exe`，以及可访问 `downloads.jugglework.cn` 的网络。PowerShell 示例（临时父目录必须已存在）：

```powershell
$env:CODE_REVIEW_ACCEPTANCE_TEMP = $env:TEMP
$env:CODE_REVIEW_ACCEPTANCE_RENDERER = Join-Path $env:TEMP ('review-renderer-' + [guid]::NewGuid())
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node apps/app/node_modules/vite/bin/vite.js build --config apps/app/tests/fixtures/code-review-bridge-v2/vite.config.mjs --outDir $env:CODE_REVIEW_ACCEPTANCE_RENDERER
if ($LASTEXITCODE -ne 0) { throw 'Fixture build failed' }
node -e "const r=require('node:child_process').spawnSync(process.argv[1],[process.argv[2]],{stdio:'inherit',timeout:150000});if(r.error)console.error(r.error);process.exit(r.status??1)" ./apps/desktop/node_modules/electron/dist/electron.exe ./apps/desktop/scripts/codeReviewBridgeV2Acceptance.mjs
```

- 每次运行使用独立的 Electron 数据目录与两套临时 registry。运行日志会列出目录，退出后可自行删除。只启动隐藏的 harness 窗口。
- 使用仓库正式公钥及 CDN 原始清单、签名、ZIP。目录发现使用固定版本的夹具；升级先以 `git show 5042d80c3` 提取的旧 installer/registry/verifier 安装 1.0.1，再用当前实现操作同一个 registry 并打开 1.0.2。
- 宿主使用真实 `DownloadedReviewWorkbench`、分发逻辑、preload、IPC 和 `WebContentsView`。工作区查询和 GitHub / Den 数据使用本地夹具。UI 断言用 DOM 事件、命中测试和原生视图边界；隐藏窗口不评估动画流畅性，断言测量过渡结束后的宽度。

## Apple Silicon Mac（正式签名插件的隔离验收，不发布）

从仓库根目录运行：

```bash
acceptance_dir=$(mktemp -d)
pnpm --dir apps/app exec vite build --config tests/fixtures/code-review-bridge-v2/vite.config.mjs --outDir "$acceptance_dir/renderer" &&
env -u ELECTRON_RUN_AS_NODE -u CODE_REVIEW_ACCEPTANCE_LOCAL_WORKBENCH CODE_REVIEW_ACCEPTANCE_TEMP="$acceptance_dir" \
  CODE_REVIEW_ACCEPTANCE_RENDERER="$acceptance_dir/renderer" \
  pnpm --dir apps/desktop exec electron scripts/codeReviewBridgeV2Acceptance.mjs
```

两版均使用 CDN 上的正式签名 `darwin-arm64` 包。升级用桌面 `1.3.2` 发布提交中的 installer/registry/verifier 安装 `1.0.1`，再用当前宿主打开 `1.0.2`。目录仍用夹具固定版本；这不等同于运行打包客户端的应用内升级，也不会写入公开目录。

需要验收本地 workbench 改动时，另用 `vite.code-review.config.ts` 构建并将输出绝对路径传给 `CODE_REVIEW_ACCEPTANCE_LOCAL_WORKBENCH`。此模式仅在独立验收进程信任自生成的测试公钥；正式客户端不信任该签名。
