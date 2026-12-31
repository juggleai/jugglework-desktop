## 1. Foundation and feasibility

- [x] 1.1 Implement the portable snapshot builder and byte verification; test order, path conflicts, size limits and tampering.
- [ ] 1.2 Prove packaged platform isolation for preview and Producer; record filesystem/network denials, teardown and a local offline render.
- [x] 1.3 Add and run the macOS arm64 local check for the isolated sentinel helper, trusted Producer fixture, and server tests. This does not satisfy 1.2.
- [x] 1.4 Run combined runtime feasibility experiments and record the observed launch, network and cleanup results. See `apps/desktop/scripts/hyperframes-isolation.README.md`. This does not satisfy 1.2.
- [x] 1.5 Implement a transport-independent read-only snapshot resource handler; test exact URL matching, isolated bytes, MIME and single media ranges. This does not satisfy 1.2.
- [x] 1.6 Render the trusted fixture inside an offline Linux arm64 container with Chromium sandbox enabled; verify network/file sentinels, container teardown, decoded motion and frame count. Packaged Player and desktop integration remain in 1.2.
- [x] 1.7 Exercise Player playback, pause and frame-accurate host seeking in the same offline container. Preserve the stock 24 fps negative control; compare first, middle, last and backward-seek frames against the Producer fixture.
- [x] 1.8 Cancel a live fixture render at the container boundary; verify Chromium and FFmpeg were active, the container was removed, no partial output was published, and the uncancelled control published a verified MP4.

## 2. Conversation and delivery

- [x] Share a signed runtime installer and injected renderer between desktop builds. Test catalog, cached installation and failure paths without a Docker fallback.
- [x] Resolve the ARM64 helper startup trap and probe external file denial, loopback TCP denial and H.264 encoder preparation in the signed development helper.
- [x] Switch the development build to the Chromium VM host, enforce a matching preflight in Electron and test the guest protocol and missing-resource denial.
- [x] Assemble the ARM64 kernel, initramfs and read-only Chromium image, and run a real no-NIC guest preflight from an app-sandboxed development bundle with normal and minimal environments.
- [x] Prototype shared Electron Framework helper loading, test native denials and control-window frame capture, and unit-test the frame and encoder interfaces. This does not satisfy 1.2.
- [x] Resolve SIGTRAP in the temporary shared-framework helper and verify OS denials, sandboxed frame capture and the session preflight protocol.
- [x] Package the encoder and its private libraries, sign the development host, and verify that its dev adapter rejects an unnotarized build.
- [x] Separate local signed dev validation from notarized release validation and verify a real dev startup with the sandboxed helper and remote debugging off.
- [ ] Verify isolated rendering and MP4 playback in a real dev conversation, then verify notarized packaged integration without a second Chromium or Linux image.

- [x] 2.1 Add an internal scoped source repository with revision checks; verify cross-session denial, restart, history, and corruption rejection.
  - [x] Store current chat HTML in a single workspace file, restore it on message undo, resolve old cards to the current file, and verify integrity and path confinement.
- [x] 2.1b Add the strictly scoped source tool service and test default denial, cross-session isolation and reopening storage.
- [x] 2.1c Add bounded project discovery for a verified session; test reopen, scope separation and cursor traversal. Host authorization and UI integration remain in 2.1a.
- [ ] 2.1a Wire host-verified project scope and a first-party plugin/session entry; verify installation, cross-session denial at the API, and reload through the UI.
- [ ] 2.2 Add isolated preview and staged MP4 confirmation; verify frame parity fixtures and byte-identical publication.
  - [x] Persist revisions before preview, refresh a session-bound JPEG player after edits, and request native confirmation before encoding the displayed revision. Cover cancellation and retry after explicit failure in tests.
- [x] 2.3 Add the bounded output proof core; test identical review/confirm bytes and reject stale proof IDs, digests and cross-session access. Durable staging and publication remain part of 2.2.
- [x] 2.4 Bundle an opt-in, fixed-reference canary sidebar in a local macOS arm64 directory build. Verify the panel, scope checks, reload, decoding and byte-identical save with focused UI tests and a separate Electron harness.
- [ ] 2.5 Run the full packaged canary in an isolated profile against a verified non-production sign-in and real session; reopen the session, verify the same fixture project/revision, play and save, and compare the target bytes. This does not replace the production project and runtime gates.
- [x] 2.6 Add an explicit source-development canary entry for `pnpm dev`, bound to a loopback app document and isolated profile with CDP off; verify bootstrap denial cases and a loopback Electron smoke for reload, decode and byte-identical save. Manual verification in the real session UI remains separate.
- [x] 2.7 Enable the fixed silent sample by default for local `pnpm dev` sessions with CDP off. Verify independent session restore, preview proof isolation, byte-identical save, and unchanged packaged default.
- [x] 2.8 Add a distinct stacked-layers icon, a dev-only composer Plugins action for creating a fixture project, and a right-panel preview entry only after the host finds that session's project. Cover missing projects, session separation, and saved output in focused tests.
- [x] 2.9 Reuse Game Workshop's inline extension tag in the composer and initial sent message. Preserve existing text, reject empty descriptions, cancel on deletion, and retain the tagged draft on rejected admission.
- [ ] 2.10 Wire the official composer mode: select without sending or creating a project; send a non-empty visual description through host-authorized native generation. Verify the result is tied to the original submission, never to the fixture. Requires 2.1a.
  - [x] Remove fixture creation from composer selection. While generation is unavailable, preserve the draft, reject ordinary-send and queue fallback, and hide the implicit fixture preview in the conversation UI.
  - [x] Continue editing without repeated tags after admission or explicit project open. Scope the mode to the window, workspace and session; respect menu deselection across navigation.
  - [x] Show the HyperFrames menu in local desktop development conversations independently of renderer availability, with a status indicator on the add button when needed.
  - [x] Implement and test the internal generation service: deny missing authority or isolation, durably claim a submission, request bounded native source from the selected text model, and bind a verified render to the immutable submitted revision. This is not a registered host endpoint or a verified runtime.
  - [x] Connect composer submission, host-token-only embedded route, and pinned local development Docker rendering. Verify actual isolated MP4 rendering against a loopback text-model fixture. Packaged enablement remains gated.
  - [x] Default ordinary local Vite `pnpm dev` launches to generation instead of the sample. Resolve local Docker paths and cache the pinned profile. Preserve opt-out and packaged gates.
- [ ] 2.11 Auto-open the originating conversation's right panel only for a verified playable revision from that submission. Test distinct prompts, failure, session switches, and out-of-date results. Requires 1.2, 2.2 and 2.10.
  - [x] Implement development-only auto-open using verified MP4 bytes. Test rejection of failed, mismatched and late results, including returning to the original conversation after navigating away. No automatic fixture fallback.

- [x] 2.12 Show accepted prompts and real generation stages in the local transcript. Route stop through scoped host cancellation and discard late delivery. Test stop and session isolation.

- [x] 2.13 Supersede the local turn list with ordinary session submission, tool execution, cancellation and persistent workspace delivery. Test service restart, historical cards and file integrity separately.

## 3. Optional generation

- [x] 3.1 Implement a host-only approval core and durable submission ledger; verify with mocks that denied, duplicate and timed-out calls do not submit again, including after reopening the database.
- [ ] 3.2 Wire approvals into the host UI and existing tools, seal upload inputs, and import authorized artifacts; verify tool routing cannot bypass approval and import retry does not regenerate.
