## Context

JuggleMotion uses a first-party capability declaration and host-owned panel. HyperFrames needs a separate capability because arbitrary source does not fit the existing scene model. The workspace technical plan is `docs/jugglework-hyperframes-plan.md`.

## Goals / Non-Goals

Native source, conversation-scoped revisions, isolated offline rendering and optional media acquisition. No general UI plugin SDK or source execution inside the host.

## Decisions

- Reuse the Game Workshop inline extension token and message label renderer for the initial selection. Keep the visible draft tag separate from window-local editing state keyed by workspace and session. Only explicit selection with the draft tag, an accepted turn, or opening a project activates the corresponding mode. Follow-ups carry the host's per-turn instruction, not another label. The tag itself never authorizes generation.

- Conversation HTML lives in a single `HyperFrames/<projectId>/index.html`. Keep trusted digest and submission bindings, not extra source versions. Undo restores verified bytes from the existing message history. Migrate only the current legacy file; never clean up existing user files automatically.

- Replace the current file atomically on each enabled turn. Preview via bounded JPEG sequences from the sandboxed helper, never via application HTML injection. Native confirmation of the displayed content precedes MP4 encoding. A preview or export failure does not remove the file.

- Target a separate signed helper sharing the host Electron Framework, not a second Chromium or a Linux distribution. Keep the VM as historical evidence only. Require OS network and filesystem denial alongside a working sandboxed renderer; do not substitute the main app session or count service crashes as denial.

- Start with a pure, bounded source snapshot builder. Accept bytes from an already authorized caller; do not read a workspace or execute code. Store sorted portable paths and content digests; verify before use. Separating disk IO and authority makes the initial domain contract testable without a browser.
- Later add session-owned persistence and a signed renderer package with separate preview and render processes. A host iframe alone is not an isolation boundary. Use a common immutable snapshot and runtime profile; validate the platform isolation before exposing execution.
- Use Player for quick feedback; use Producer and actual staged MP4 playback as output proof. Publish those exact verified bytes instead of re-rendering.
- Keep plugin selection local to the composer. On submit, bind the generation request to the host-verified workspace, session, and submission ID; authorize native source creation only in that scope. Prompt guidance and assistant text are not authorization or delivery evidence. Open the tab once for the host-verified playable revision of that submission, without taking focus from another conversation. Keep fixed fixtures separate from actual generation.
- Route optional generation through existing media tools with host-owned approvals. No network access in composition code and no implicit retry of a potentially billable request.
- Internal SQLite foundation: immutable source revisions with scoped blob deduplication and atomic compare-and-set, plus a unique submission claim before any provider call. A claim without a terminal outcome is unknown and must not retry. Keep this unexposed until authority, UI, and asset intake are wired. Native media is not stored as source blobs; quotas, retention, and project export remain integration work.

## Risks / Trade-offs

- Arbitrary source can be nondeterministic; require timeline checks and output proof rather than claim universal preview parity.
- Platform sandbox support may fail in packaged builds; keep execution unavailable until independently verified.
- Provider pricing may be unknown; require explicit confirmation or deny if a hard budget cannot be checked.

## Migration Plan

Ship behind a separate disabled-by-default capability; preserve existing Motion behavior. Disable execution on rollback, preserving source bundles and outputs.
