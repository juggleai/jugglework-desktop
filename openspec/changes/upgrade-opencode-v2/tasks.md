## 1. Candidate qualification

- [x] 1.1 Verify the official macOS arm64 archive and exercise authenticated startup, session submission, and message retrieval in isolated state.
- [x] 1.2 Add explicitly versioned managed startup with engine identity verification; test acceptance, rejection, cleanup, and the unchanged legacy path.

## 2. Integration

- [x] 2.1 Verify the v2 session and inbox transport against the real candidate, including interruption, unchanged message IDs, and upstream replay behavior.
- [x] 2.2a Implement the persistent admission journal and verify changed-payload retries, lost receipts, and cancellation across journal reopen against fixtures and the isolated candidate.
- [x] 2.2b Wire the journal into version-selected workspace session and inbox commands; verify route authorization, cancellation and read-only reconciliation of ambiguous outcomes end to end.
- [x] 2.3 Adapt native permission and session form commands; verify parent/child scope, single settlement, and failure without legacy write fallback.
- [ ] 2.4 Normalize transcript pagination, real-time state, and reconnect snapshots; verify Desktop, file window, CLI, and remote consumers.
  - Desktop single-input cohort: verified a real window send, one loopback model request on double click, and matching message IDs/text after a read-only restart. No transcript rows were seeded. Lost receipts are not retried. This is not the normal multi-turn shell or a final installer.
  - Persistent cohort: authenticated root creation/detail and scoped Desktop snapshot reads. After Server restart, the production Electron entry reopened the same confirmed root read-only and rendered both offline synthetic transcript rows without duplication. Missing ownership, wrong workspace, revoked generation and conflicting evidence deny reads. No model prompt, final installer or remote coordinator acceptance is implied.
  - Verified: the actual Desktop entry and built renderer take an explicit, isolated read-only path before loading legacy; failures do not fall back. App HTTP, file-window and CLI readers recover the same real v2 transcript. The remote adapter verifies candidate root ownership and reads candidate detail/snapshot. Remaining: full remote snapshot and reconnect with authoritative `pending` and `session-runs`; normal Desktop startup and final packaged acceptance are not established by the isolated entry test.
  - Verified: the pinned engine received exactly two text turns through the persistent product run routes, with only snapshot reads between turns. The host reconciles the previous run from exact persisted evidence before admitting the next; idle alone cannot release the fence. The renderer adapter validates an acknowledged run's scoped identity on GET, discards mismatched or revoked responses, and never replays a write. The normal Electron host does not supply this binding yet. Exact run stop is not enabled: the pinned engine's session-level interrupt does not fence run generations.
  - Verified separately: root-owned list and paging routes, an opt-in writable reopen for a qualified loopback-fixture slot, and the private worker and window-scoped IPC adapters. The pre-import profile gate does not admit an unbound host. These tests do not exercise the ordinary window with a real provider or qualify a development default switch.
  - Candidate source now shares the main window factory, preload, and normal renderer entry; its workspace and session routes select the scoped IPC binding before loading legacy providers. Renderer and IPC tests cover this split. The default dev launcher does not supply the candidate lease, and a live Electron run of this path is still pending.
  - `pnpm dev:v2` now selects the normal development host and AppRoot with an independent temporary profile, Den sign-in and automatic model selection. Use `pnpm dev:v2:prod` for the production site. Tested the actual preload handlers and two real engine turns with simulated Electron events and Cloud responses, including logout and organization fencing. Live staging login and restart continuity remain unverified. No default change.
- [x] 2.5a Lock down the isolated managed candidate independently of plugin registration; test default denial and rejection of permission overrides.
- [x] 2.5b Implement and test proposal-only adapters for calendar, meeting, and IM, with dedicated host credentials for settlement.
- [x] 2.5c Verify turn ownership and same-response IM proposal preparation on a real v2 engine in a host-exclusive single-input session, including one host claim with a synthetic write sink.
- [x] 2.5d Integrate the proven scope into product routing without granting authority to ambiguous shared sessions; verify missing-plugin denial and the actual Electron confirmation card with isolated accounts/fixtures.
- [ ] 2.5 Migrate required plugins and provider/MCP configuration; test actual confirmation and workspace isolation, including plugin failures.
  - Verified: two sandboxed candidates isolate synthetic provider and legacy MCP credentials. The host-only exclusive proposal binding requires registration proof; missing, broken or unattested plugins are rejected before session creation, even when authenticated engine readiness succeeds. Remaining: project provider data without credentials and qualify the required product plugins and connector configuration beyond the exclusive fixture.
  - Verified separately: the v2 `capabilities-knowledge` context hook injects passive guidance without registering tools; an absent or failed setup does not inject guidance or grant tools. Provider/model ID projection and loopback-only MCP allowlisting pass synthetic tests but are not connected to the normal host.
  - Verified with synthetic Cloud HTTP responses: the official pinned v2 engine uses a host-authorized loopback relay for the staging provider; Cloud credentials remain in the host. Tool requests and mismatched Cloud connection metadata are rejected. Live staging sign-in, provider authorization, and ordinary-window acceptance remain pending.
  - The staging handoff helper exchanges a fresh grant and checks exact organization membership and activation before requesting model access. Verified with injected responses; it is not yet called by the default launcher.
- [ ] 2.6 Replace blueprint direct writes and verify representative legacy history migrations plus recovery from a consistent backup.
  - Verified: dual-engine migration/restore including committed WAL data, text-only starter import and restart readback, and a persistent pre-write journal. An isolated engine-first bootstrap and host-anchor revocation drill passed with v2.5.0. Product materialization stays disabled until managed startup/restore owns that lifecycle and binds the journal to it with durable template mapping/ownership; broader legacy fixtures remain pending.

## 3. Distribution and switch

- [ ] 3.1 Pin and verify packaged Desktop/CLI/container assets, and drill rollback before switching the default.
  - macOS arm64 minimal functional `.app`: verified one UI input and reply, full shutdown and read-only restart using live processes mapped to the bundled pinned v2.5.0 executable, not a development binary. This is an ad-hoc local acceptance bundle, not the signed distribution build.
  - Built and unpacked an offline unsigned macOS arm64 candidate CLI archive. Packaged CLI and engine run; real loopback engine authentication, version/PID and shutdown passed. Full workspace `status` remains unavailable and returns nonzero rather than falling back to legacy.
  - The isolated macOS arm64 data rollback drill and offline PIN-checked candidate sidecar acquisition passed. Other target archives (including x64 baseline variants where used), final Desktop/CLI/container assets and packaged rollback remain unqualified.
- [ ] 3.2 Switch the pinned default and verify the packaged end-to-end acceptance matrix.

## 4. Development window follow-up (2026-12-31)

- [x] Integrate local dev baseline 9ab3015ad, keep v1 default and separate the pinned engine preparation and test commands.
- [x] Reuse the ordinary sidebar, task starters and composer model menu. Automatically restore an available model and retain history when switching models within a site, account and organization.
- [x] Add site, account and organization Cloud slots, fresh authorization on reopen, transcript paging and fenced stop for a verified single active turn. Cover denied, stale, concurrent and ambiguous requests with local tests.
- [x] Add bounded text and inline image inputs, passive product guidance, workspace-filtered MCP tool selection and model argument proposals, and host-confirmed image generation.
- [ ] Run the pinned worker restart suite and real Electron staging login. Verify gateway access, active transcript updates, interruption and next-turn safety, restart continuity and account changes.
- [ ] Validate live multimodal, MCP and media responses. Qualify native calendar, meeting and IM proposals in multi-turn sessions, delegated agents and remaining plugins before claiming parity.
