## 1. Package foundation

- [x] Verify and stage signed release ZIPs with inventory and path checks; add focused tests.
- [x] Wire the configured official preview catalog, bounded downloads and scoped installer IPC into the extension center.
- [x] Verify preview package install, update, failed update and removal for all three plugin IDs with signed fixtures.
- [x] Connect the desktop distribution client to the server catalog and pin Qiniu downloads to immutable per-version paths.
- [x] Wire the release public PEM into desktop packaging and verify the local signing command with an inert fixture.
- [x] Sign release-approved packages, upload and verify Qiniu objects, and configure the domestic server catalog.
- [x] Verify real domestic catalog discovery, CDN download, release verification, and install/run/uninstall for all three plugins with the isolated Electron production smoke.
- [ ] Verify the official release feed and package signatures in a packaged client; implement activation and startup recovery before enabling runtime consumption.

## 2. Migrate the workbenches

- [x] Exercise the real Toon Factory build through a signed local catalog: install, launch, reject an invalid update, reopen a project after upgrade, and uninstall without changing its canvas.
- [ ] Migrate Toon Factory and verify external Bun on release targets.
- [x] Build the read-only Code Review slice and smoke-test signed installation, update, rendered inbox from the installed directory, and removal with local data.
- [x] Verify the Code Review Electron preview with a workspace-scoped read-only snapshot, signature and asset checks, upgrade and uninstall.
- [ ] Migrate Code Review UI and enforce scoped server authorization without breaking shared GitHub access.
- [x] Build and mount the signed Code Review workbench from the verified installation in download-based development, without falling back to the built-in page.
- [ ] Implement and verify the versioned, revocable Code Review bridge for GitHub setup, PR reads and writes, and review/fix session actions without exposing credentials.
- [ ] Prove full workflow and installed-renderer provenance in Electron, then publish a new immutable Code Review release to Qiniu, verify the public objects, update the domestic catalog, and verify live reinstall with a compatible client.
- [x] Verify the real Game Workshop service from two locally signed installs through Electron and OpenCode stdio, then uninstall without changing the project.
- [ ] Migrate Game Workshop service and skill and enforce lifecycle across both service launch paths.

## 3. Release verification

- [x] Add unpackaged development catalog, persistent install state and navigation/direct-route gating, with registry and renderer regression tests.
- [x] Present Code Review, Toon Factory and Game Workshop in the same plugin grid, detail page and action controls as Computer Use, while preserving signed-package installation and removal.
- [x] Gate the session composer’s Game Workshop plugin entry on the shared download catalog in development, with a live install/uninstall renderer regression.
- [x] Verify stale workspace selection denial and recovery for the isolated Code Review preview in Electron.
- [x] Keep the existing GitHub connection setup and full review page behind the Code Review installation gate in development, without a read-only launcher.
- [ ] Verify the complete `pnpm dev` desktop UI with a fresh profile: download and install all three packages from **插件** in the left navigation rail, launch them from their new navigation entries, then uninstall and confirm the entries disappear and direct routes are blocked.
- [x] Remove the built-in workbench fallbacks from desktop routes and packaging after macOS and Windows plugin installation and use were confirmed by the user.
- [ ] Verify the next fallback-free packaged macOS and Windows candidates: install, update, uninstall, old-session behavior and data preservation.

The local macOS arm64 1.3.1 candidate starts from `origin/dev` at `bce81e1124f1f78c3c6a96a1d0ccf819ccab27e9` with `origin/main` at `c92867c422d96cf0e3b6cf76250b0b2dd404ba39`. It synchronizes App/Desktop/Server versions and fixes the Electron typecheck for the downloaded-only host without restoring bundled fallbacks. Packaged acceptance, when run, must bind its evidence to the resulting local commit and final artifact digests. This note does not close any lifecycle or publication tasks.
