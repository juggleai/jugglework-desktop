# Code Review workbench preview

The full workbench (`dist-workbench`, bridge version 2) is embedded inside the desktop application's rounded content surface. The desktop draws the navigation and top toolbar and owns the inbox sidebar's open state and width. The signed plugin renders only the review content in an isolated `WebContentsView`. Full workbench bundles using bridge version 1 must be replaced with a version 2 bundle when updating the desktop host.

This desktop preview displays a pull request inbox and plain-text summaries. On the built-in Review page, the preview button exports a bounded snapshot from review queries already loaded for the selected local workspace and current account/connection. It uses the same `reviewViewModel` as the built-in Review page. The plugin cannot refresh or mutate reviews; reopen it to get a new snapshot. Summaries are included only for the selected PR if its detail and inbox row are already loaded.

Desktop Main checks the trusted Review frame, selected workspace and desktop policy before opening a sandboxed `WebContentsView` in its own window and ephemeral session. Only verified package assets and the inert JSON snapshot are available there. There is no plugin preload, IPC, credential, or network client. Workspace/route or policy changes, successful upgrades and uninstall close the preview. The built-in Review page remains available.

From the repository root (Bun and the workspace TypeScript install required):

```sh
pnpm --dir plugins/code-review run check
pnpm --dir plugins/code-review run build
pnpm --dir plugins/code-review run test
pnpm --dir apps/desktop run test:code-review-plugin
```

The build writes `plugins/code-review/dist/index.html` and its local assets. The standalone tests use headless Chrome (`CHROME_BIN` may override the default) and a fixture through the host projection. The Electron smoke uses the actual desktop preload, catalog, registry and host, an ephemeral signer/profile and a directory-backed catalog fixture; no GitHub credentials or requests are needed.

To make a signed release available, publish the built flat `dist` contents as a `jugglework/code-review` archive with the existing desktop catalog's detached Ed25519 signature and manifest. Point Main's `JUGGLEWORK_OFFICIAL_PLUGIN_CATALOG_URL` and `JUGGLEWORK_OFFICIAL_PLUGIN_PUBLIC_KEY` at the configured catalog and trust key. Install from the desktop package preview section and open from the Review inbox. There is no shipped catalog/key in this change. Previously downloaded preview copies must be installed again to record the signed runtime proof.
