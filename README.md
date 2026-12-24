<img src="apps/app/public/apple-touch-icon.png" width="88" height="88" alt="JuggleWork" />

# JuggleWork Desktop

**[Download](https://jugglework.cn/#download)** · [Run from source](#run-from-source) · [CLI](apps/cli/README.md) · [Server](apps/server/README.md) · [简体中文](translated_readmes/README_ZH.md) · [More languages](translated_readmes/README.md)

JuggleWork is an open-source desktop app for working with AI agents in your project folders. Open a folder, pick a model, and ask the agent to work with your files, browser, or terminal. You can review the results alongside the conversation and turn recurring tasks into workflows.

## Try it with meeting notes

1. [Download JuggleWork](https://jugglework.cn/#download) for macOS or Windows. The Mac app requires macOS 14 or later.
2. In a new folder, save these two lines as `notes.md`.

   ```markdown
   - Mei will send the revised proposal by Friday.
   - We still need someone to confirm the launch date.
   ```

3. Open the folder as a local workspace. Choose an available model, connect your own provider, or configure a local model with Ollama.
4. Start a new session and send this prompt.

   > Read `notes.md` and create `actions.md` with a table of tasks, owners, and deadlines. Mark missing details as “TBD”. Leave the original notes unchanged.

Open `actions.md` beside the conversation. Mei should be listed for the proposal, and the owner for the launch date should be “TBD”.

For the next meeting, open **Workflows** and try the built-in meeting action items template (**提取会议待办**) with a new Markdown file.

## What you can do

| Task | How it works |
| --- | --- |
| Research a topic | Browse sources in the built-in browser and ask the agent to compile a brief with links. |
| Edit a document | Select text in a Word document, cells in a spreadsheet, or content on a slide and describe the change you want. |
| Automate a report | Start with a weekly report template, test it with sample input, then schedule runs and inspect the results in run history. |
| Connect your tools | Add skills, plugins, and MCP servers to a workspace. Use organization-managed providers and shared resources with JuggleWork Cloud. |
| Work across devices | Connect to a remote workspace to follow a session and respond to permission requests from the remote host. |

### Permissions and data

A local workspace runs the agent on your computer. A cloud model or connected service may still receive prompts and relevant file contents. Choose a provider and tools appropriate for the data you open.

**Request approval** shows the requests raised by the runtime. Actions already allowed by policy can run without a prompt. **Full access** automatically approves eligible new requests for the current session and its subtasks. System permissions and organization policies still apply.

## Run from source

Use **Node.js 24** ([.nvmrc](.nvmrc)), **pnpm 12.21.0** ([package.json](package.json)), **Bun 1.3.14** ([desktop builds](.github/workflows/build-electron-desktop.yml)), and **Git LFS**. On macOS, install Xcode Command Line Tools for the native Swift helpers.

Run the following from the repository root in Bash or Zsh.

```bash
git lfs install --local
git lfs pull
pnpm install --frozen-lockfile
pnpm dev
```

Git LFS fetches the [native Office engine](apps/desktop/resources/office-engine/README.md). On startup, the development script downloads the [pinned OpenCode version](constants.json) from GitHub if needed, builds the shared types and server, then opens Electron. Desktop development data defaults to `~/.jugglework/jugglework-dev`.

For UI work, run `pnpm dev:ui` after installing dependencies. Open the URL printed by Vite (default `http://localhost:5173`). Use `pnpm dev` to test local workspace creation and native desktop features.

### Development commands

| Command | Purpose |
| --- | --- |
| `pnpm typecheck` | Type-check the React app. |
| `pnpm --filter @jugglework/desktop typecheck:electron` | Type-check the Electron code. |
| `pnpm test:e2e` | Run the app's end-to-end tests. Requires `opencode` on `PATH`. |
| `pnpm build:ui` | Build the web UI. |
| `pnpm build` | Build the desktop app and UI before packaging. |
| `pnpm build:cli` | Build the terminal client. |

### Troubleshooting

- **Port 5173 is busy.** Run `PORT=5174 pnpm dev` to use another port for both Vite and Electron.
- **Tests fail with `spawn opencode ENOENT`.** After `pnpm dev` has prepared OpenCode, run `PATH="$PWD/apps/desktop/resources/sidecars:$PATH" pnpm test:e2e` from the repository root.
- **An Office file fails to open in a source build.** Run `git lfs pull` and check the [supported platforms and binary sizes](apps/desktop/resources/office-engine/README.md).

## How it fits together

For a local workspace, [Electron](apps/desktop) hosts the [React UI](apps/app/src/react-app) and runs [JuggleWork Server](apps/server/README.md) in the main process. The server starts and manages [OpenCode](https://github.com/anomalyco/opencode). When you connect to a remote workspace, the agent runs on the remote host.

- **Terminal tasks** — The [standalone CLI](packages/docs/start-here/standalone-cli.mdx) bundles OpenCode in each complete native release archive. Keep the extracted directory together.
- **Headless deployments** — Follow the [Server setup guide](apps/server/README.md) to configure a long-running API host with its own OpenCode executable.
- **Older installations** — See the [migration guide](packages/docs/start-here/migrate-from-orchestrator.mdx) if you used `jugglework-orchestrator`.

## Support and contributions

For [product support](https://jugglework.cn/support/), include your OS, app version, and steps to reproduce the problem. Review diagnostic reports and logs for sensitive information before sharing them.

Before opening a pull request, read the [repository instructions](AGENTS.md) and [relevant specifications](openspec/specs). Use the [PR template](.github/pull_request_template.md) to describe your changes, checks, and results. Include screenshots for visible UI changes.

## License

[MIT](LICENSE). Third-party components retain their original licenses.
