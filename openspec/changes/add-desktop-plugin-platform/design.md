## Context
The workspace design is in `../docs/jugglegame-optional-extension.md` relative to the desktop repository. The host currently owns the three workbench entry points and two game service launch paths.

## Goals / Non-Goals
Share the release and installation lifecycle; preserve workspace data. Do not implement arbitrary third-party execution or replace GitHub Connect.

## Decisions
Release follow-up: after macOS and Windows plugin install/use acceptance reported by the user, current desktop packaging no longer includes the old workbench fallbacks. Both packaged and development clients use the verified installed packages. Shared host integration and media tooling remain; the historical rollout notes below describe earlier builds, not the new release defaults.

Verify a detached signed release manifest before extracting the ZIP. Stage in the installation volume and commit a version reference only after verification. Keep server and desktop authorization independent of renderer-controlled state. Migrate Toon Factory first, then Code Review and Game Workshop; retain current production packaging until the replacement channel is verified.

The initial single-writer registry uses an atomic JSON snapshot to exercise promotion and unregister without a database dependency. Package collection and startup reconciliation are not implemented by this primitive; the host must account for live leases and rollback references before collecting files.

### Preview feed contract

Production distribution uses `https://work.juggle.im/jwork/api/v1/desktop-plugins` for discovery and `https://downloads.jugglework.cn` for downloads from the `jugglework` bucket. Each asset is pinned to `desktop-plugins/v1/jugglework/<id>/<version>/<target>/{package.zip,release.json,release.sig}`; no redirects, URL queries, or alternate origins are accepted. The release public PEM must be supplied at build time as `apps/desktop/electron/desktop-plugin-release-public.pem`; packaged builds neither use the development PEM environment variable nor obtain trust keys from the catalog. Without the release PEM, downloads do not activate. See `jugglework-server/docs/desktop-plugin-catalog.md` in the workspace for rollout.

The preview appears on the public extensions page only when the Electron host is configured with `JUGGLEWORK_OFFICIAL_PLUGIN_CATALOG_URL` and `JUGGLEWORK_OFFICIAL_PLUGIN_PUBLIC_KEY`. The latter is the public Ed25519 PEM, never a private signing key. The catalog is HTTPS and packages, manifests and detached 64-byte signatures must be on its origin with no redirects. The renderer only sends a plugin ID and version, not URLs. The catalog is `{ "schemaVersion": 1, "entries": [...] }`; entries have `id`, `name`, `version`, `target`, `archive`, `manifest`, and `signature`. Preview selection accepts one release per ID and target, preferring the exact platform/architecture over `universal`.

The preview store is `<userData>/desktop-plugins/preview-v1`; it is never used as a runtime source. Preview updates and removal collect unregistered package directories because no process leases them. Existing entry points and bundling remain unchanged. Production needs host-controlled release configuration, signed real artifacts, runtime lease management and recovery; test fixtures and this environment-variable preview are not the production trust bootstrap.

The desktop release trust anchor is checked in as the public-only `apps/desktop/electron/desktop-plugin-release-public.pem`, covered by the existing `electron/**/*` pack rule. It is unrelated to macOS or Windows platform signing. The package verifier does not accept a replacement key from the release manifest.

### Local release signing

The signing command performs no network operations. Supply `JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE` as an absolute path to a matching Ed25519 private PEM outside the checkout. Use a `0600` regular file on Unix and a restricted ACL on Windows. In a future protected CI job, materialize the private key in the runner's private temporary directory, not the checkout; remove it after signing, and never include it in artifacts or logs. No CI secret has been provisioned by this change.

- Reproduce the inert fixture test from the repo root with `JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE="$HOME/.jugglework/desktop-plugin-release-keys/desktop-plugin-release-private.pem" pnpm --dir apps/desktop run test:desktop-plugin-signing`. Omit the variable for ordinary verification tests; the private-key fixture test is then skipped.
- The local signing command is `pnpm --dir apps/desktop run sign:desktop-plugin --id <id> --version <major.minor.patch> --target <target> --archive <absolute-zip-path> --out <new-absolute-output-directory>`. Invoke it only on release-approved inputs. Use ZIPs with explicit file entries and no directory records. The command binds the archive and per-file hashes to the identity, signs the exact manifest bytes, and runs the desktop verifier before emitting `package.zip`, `release.json`, and `release.sig`. It will not overwrite an existing output directory. The upload and catalog steps are separate.

### Windows plugin releases

From the repository root on Windows, with workspace dependencies installed, use PowerShell:

```powershell
pnpm.cmd --dir apps/app exec vite build --config vite.code-review.config.ts
node apps/desktop/scripts/buildJuggleGame.mjs
node apps/desktop/scripts/buildToonFactory.mjs --windows-plugin candidate-1 $x64Bun $arm64Bun
$candidates = "$PWD\out\windows-desktop-plugins-candidates"
node apps/desktop/scripts/packageWindowsDesktopPlugins.mjs --toon-build candidate-1 --out $candidates
```

`$x64Bun` and `$arm64Bun` are absolute paths to the upstream Windows Bun executables pinned in `toonFactoryBundle.mjs`. The Toon build compiles clean Git `HEAD` sources with the pinned host Bun; it validates both target executables and assembles the portable JS/static assets without copying FFmpeg. Windows x64 and ARM64 still need runtime acceptance on their actual Electron targets. A ZIP passing local staging checks is not a signed release. Code Review and Game Workshop use identical ZIP bytes on both targets, but each release manifest binds a separate target. The Game Workshop ZIP includes the authoring skill in addition to the packaged runtime resources.

With `JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE` supplied securely by the release operator, sign approved candidates into a new directory. Example versions match the existing macOS releases; increment a version if its Windows object keys already contain different bytes.

```powershell
$releases = "$PWD\out\windows-desktop-plugin-releases"
$versions = @{ 'code-review' = '1.0.1'; 'toon-factory' = '1.0.0'; 'jugglegame' = '1.0.0' }
foreach ($target in @('win32-x64','win32-arm64')) {
  New-Item -ItemType Directory -Path "$releases\$target" -Force | Out-Null
  foreach ($id in $versions.Keys) {
    node apps/desktop/scripts/signDesktopPlugin.mjs --id $id --version $versions[$id] --target $target --archive "$candidates\$target\$id.zip" --out "$releases\$target\$id"
    if ($LASTEXITCODE -ne 0) { throw "Signing failed: $id/$target" }
  }
}
node apps/desktop/scripts/publishWindowsDesktopPlugins.mjs --releases $releases --code-review 1.0.1 --toon-factory 1.0.0 --jugglegame 1.0.0
```

After local verification, run the last command with `--upload` using the authorized `qshell` profile. This verifies the official signatures, uploads only missing objects without overwrite, and compares all 18 CDN objects byte-for-byte, without redirects. It does not update the catalog. Publish catalog entries separately only after validating the relevant clients: the current packaged app does not enable the complete downloaded Code Review bridge and still uses built-in Toon Factory and Game Workshop runtimes.

Windows catalog rollout (2026-12-21): `code-review` `1.0.1`, `toon-factory` `1.0.0`, and `jugglegame` `1.0.0` are published for both `win32-x64` and `win32-arm64`. All 18 CDN objects matched the signed local files. The domestic and overseas catalogs each added the six Windows records without changing their existing macOS records. Health and readiness passed in both regions. The desktop catalog client selected only the three matching releases per target, then downloaded, verified, staged, and prepared them in isolated registries against both live feeds. This did not verify click-through on packaged Windows clients or change packaged runtime behavior.

### Development UI acceptance

Website Clone (`web-clone`): the first downloadable release targets `darwin-arm64` at `1.0.0`. The signed ZIP contains only `SKILL.md`. The desktop app keeps the restricted collector and isolated renderer as host infrastructure, with no bundled plugin skill fallback. The installed skill is synchronized from the verified registry. Installation can migrate an untouched bundled copy after release verification, but preserves user-owned or modified copies. Uninstall removes the unmodified managed copy; failure to clean up orphaned package files must not prevent that step after registry removal. Production publication and real-client acceptance are tracked separately from fixture verification.

Run `pnpm --dir apps/desktop dev`. The development client uses the China production catalog (`https://work.jugglework.cn/jwork/api/v1/desktop-plugins`) and pinned Qiniu CDN, with the repository release public key and a separate `<userData>/desktop-plugins/downloaded-dev-v1` registry. The old local activation JSON is not used. A fresh profile hides the three workbench routes until installation. Open **插件** in the left navigation rail to download and install the packages. Code Review mounts only a verified installation with the full-workbench bridge; the legacy preview cannot open this view, and there is no built-in page fallback. Toon Factory and Game Workshop use signed installed runtime paths, with no bundled dev runtime fallback. The launcher defaults the frontend cloud origin to `https://work.jugglework.cn` when starting a new Vite instance; stop any stale Vite process before acceptance. For a clean profile, set `JUGGLEWORK_ELECTRON_USERDATA` and `JUGGLEWORK_DATA_DIR` to separate subdirectories of a fresh temporary directory. Packaged fallback behavior and build resources stay unchanged.

The three packages use the same grid, clickable cards and detail page as Computer Use. The card's quick action installs an available package; the installed card's action menu offers removal and updates when available. The detail page shows package versions and the same lifecycle actions. These actions still use the dedicated signed-package installer, not the built-in enable/disable path.

In download-based development mode, the session composer’s plus menu uses the same Game Workshop installation state as navigation. It shows the localized Game Workshop name in eligible local sessions only while the package is installed, and updates without reopening the menu. Packaged clients retain their existing built-in behavior.

The isolated preview smoke still checks that a stale Electron workspace selection is denied and that preview launch succeeds after synchronization. The download-based review route does not call preview IPC; it synchronizes selection on entry to an ordinary local workspace, never in response to a guest request.

### Full Code Review package release gate

The full release must mount the review surface from the signed package on the existing review route, without a read-only launcher or a silent built-in fallback in the download-based development flow. The review UI should share the existing components rather than implement a second PR workflow. Preserve GitHub connection setup and recovery, inbox and PR details, all permission-scoped review actions, and the AI review/fix and linked-session workflow. Host-owned connection and session surfaces can still be invoked through explicit actions; the plugin package must own the review UI itself.

Introduce a signed full-bundle descriptor with a versioned bridge contract, separate from the snapshot format. Serve only verified package assets in an isolated renderer. Provide an explicit typed review bridge, scoped to the mounted instance, current workspace, and active account/organization/connection. Keep GitHub authorization, tokens, and server access in the host. Preserve existing server-side authorization, revision checks, and mutation semantics; do not grant an unrestricted desktop IPC or HTTP proxy. Revoke the bridge on route departure, context changes, update or uninstall. A legacy snapshot package must not be mistaken for a full installation or granted the full bridge.

Before publishing, verify source provenance in the installed renderer (rather than checking only that the old page renders) and run the connection, inbox, permission-scoped writes, AI review/fix and linked-session flows against controlled fixtures or a test organization. Verify unsigned/incompatible packages and stale or cross-workspace bridge requests are rejected, and verify update/uninstall behavior. Publish a new immutable version for the supported target, never overwrite `1.0.0`. Verify all three public Qiniu objects byte-for-byte and by signature before changing the domestic catalog. Finally reinstall from the live catalog in a clean desktop profile and record the installed version and workflow results. A new client is required for the full bridge and bundle support; an older client reinstalling from Qiniu alone cannot activate it.

Implementation checkpoint: the download-based `pnpm dev` review route uses the embedded workbench host, not the built-in review page. The installer identifies the format from the signed inventory. The host rejects a legacy installation for the full bridge, reverifies installed full-bundle assets, and mounts a scoped guest as a child view. Electron smoke covers GitHub setup and the PR inbox with fixtures, the desktop preload and IPC round-trip, and revocation on route departure. The plugin opens review conversations in the host, using the workspace recorded in the server's review run; fix tasks open in the source workspace. Fixture tests cover publish, AI review, fix creation and session navigation. The built-in inline conversation panel is not embedded, and live GitHub writes and AI review/fix are not yet verified. Packaged routing is unchanged.

Qiniu acceptance build: `code-review` `1.0.1` (`darwin-arm64`) is signed and uploaded without replacing `1.0.0`. All three CDN objects were read back without redirects, matched the local signed release byte-for-byte, and passed verification. The public domestic catalog still advertises `1.0.0`. On Apple Silicon, start a new development process from the desktop repository with `JUGGLEWORK_CODE_REVIEW_ACCEPTANCE=1 pnpm --dir apps/desktop dev`, then update or install Code Review via **插件**. This opt-in changes only the Code Review catalog entry in the unpackaged development client; assets still use the pinned CDN and official verification. An isolated registry test downloaded, installed, reread the verified full assets and uninstalled the public `1.0.1` via this catalog path. Public catalog promotion and signed-in UI acceptance remain open.

Production promotion: after user acceptance, the domestic catalog (`work.jugglework.cn`) was updated first, and the overseas catalog (`work.juggle.im`) was updated after domestic health, readiness, and catalog checks passed. Both now advertise the same signed `code-review` `1.0.1` (`darwin-arm64`) release. The server binaries and Qiniu objects were unchanged; the other domestic entries stayed on `1.0.0`. The development acceptance flag is no longer needed for discovery. A desktop client that supports the full workbench bridge is still required.

From the desktop repository root, run `node apps/desktop/scripts/desktopPluginUiE2e.mjs` (Node 22+). The opt-in test starts `pnpm dev` with fresh temporary storage and separate loopback ports. Sign in through the test window and open a local workspace when prompted; the default wait is three minutes (`JUGGLEWORK_E2E_SIGNIN_MS=300000` allows five minutes). The test uses desktop clicks and the live official feed; it does not seed credentials, intercept the feed, or preinstall packages. The `Evidence:` directory contains `report.json` and any captured PNGs. The script deletes the temporary profile on exit. Evidence is local and may contain workspace information; review before sharing.

The first signed-in run displayed all three cards in the same grid as Computer Use and installed Code Review `1.0.0` using the real UI. The Code Review navigation check timed out before the read-only workbench opened; the other two plugin lifecycles were not reached. The screenshot also showed a legacy `JuggleGame` row in the Installed sidebar before the downloadable Game Workshop package was installed. The acceptance task remains open. The follow-up script clicks the default pinned entries on the left rail, checks that these entries also disappear after removal, and records sanitized route and renderer diagnostics on failure.

Run `pnpm --dir apps/desktop exec electron scripts/desktopPluginProductionSmoke.mjs` for the read-only network acceptance. On `darwin-arm64` with Electron `44.0.0`, it installed all three official `1.0.0` packages into an isolated registry, exercised their downloaded runtimes, rejected modified local release proofs, and removed their registrations and package directories after shutdown. The extension-center and workspace-route tests cover visibility separately. A full `pnpm dev` launch reached the Electron shell and the local runtime health endpoint, but the fresh-profile click-through remains unchecked in `tasks.md`.

## Risks / Trade-offs
External Bun signing, remote caller identity, and tool refresh in existing sessions require separate validation. A validated bundle is not yet an installed or authorized plugin.

### Local migration gate

Run `pnpm --dir apps/desktop exec electron scripts/toonFactorySmoke.mjs --plugin-lifecycle` from the desktop repository with a valid host-target Toon Factory build in `apps/desktop/resources/toonFactoryV2`. The smoke script builds a temporary signed archive and file-backed catalog, runs the existing Electron sidecar and project regressions from the installed location, then drains the runtime before update and removal. Two release versions deliberately reuse one verified build: this exercises promotion and replacement, not data-schema compatibility between business versions. The local feed and key are isolated to the smoke script, and production continues to use the bundled entry path. The next Code Review slice should pass only workspace-bound read DTOs into an isolated view; never hand over a generic endpoint or token.

The read-only Code Review slice builds under `plugins/code-review`. `pnpm --dir apps/desktop run test:code-review-plugin` validates the local signed packages and isolated Electron preview: the host binds the snapshot to the current authorized local workspace and passes no credentials or write interface to the plugin. The smoke uses synthetic data; it does not establish production server authorization or live GitHub interoperability. The built-in review remains available.

After the Code Review gate, `pnpm --dir apps/desktop exec electron scripts/juggleGamePluginSmoke.mjs` verified install, launch through Electron and OpenCode stdio, upgrade, tamper rejection and uninstall of the actual Game Workshop build with a temporary signer. The workspace files remained unchanged. Two test versions reuse the same build; production managed-session switching, versioned data migration, and packaged cross-platform regression remain open. No built-in routes or packaged resources have been removed.
