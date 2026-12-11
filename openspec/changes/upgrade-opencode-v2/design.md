## Context

The current v1 engine exposes both legacy and early `/api` contracts. V2 changes authentication, HTTP and SSE shapes, plugin registration, and storage. Keeping the stable entry point intact during qualification avoids making an engine that can start but cannot safely run available to users.

## Goals / Non-Goals

- Qualify an exact upstream release; preserve Desktop, CLI, and worker session contracts through a versioned engine boundary.
- Do not implement a general dual-write storage layer, expose a partial v2 runtime to existing workspaces, or change the production gateway byte limit in this change.

## Decisions

1. **Explicit candidate startup.** Keep the legacy default; use a loopback-only candidate with injected credentials and isolated state. Verify authenticated `/api/info` identifies the spawned process and pinned version. Do not discover support by replaying a write against a different protocol.
2. **Adapt at the engine boundary.** Normalize the v2 inbox, transcript, paging and state to JuggleWork contracts, then reconcile on SSE gaps. Direct clients must use the normalized contract or remain on v1 until compatible.
3. **Migrate behavior before packaging.** Port plugin entrypoints and test confirmation/permission behavior, not just files on disk. Replace legacy blueprint direct writes via a verified import interface before enabling blueprints on v2.
4. **Release by verified cohort.** Pin archive hashes per platform and qualify final Desktop, CLI, and container assets. Opening a new workspace and migrating an existing workspace are separate gates.

## Risks / Trade-offs

- V2 prompt replay is first-write-wins even when the content changes; cancelling a queued item removes the row that made its ID deduplicate → persist immutable admission fingerprints and cancellation intent in JuggleWork before relying on the v2 inbox. Never infer delivery from a cancellation's `204` or from inbox absence alone. Do not replace `noReply` with `resume:false` (the latter only suppresses wakeup).
- The candidate journal reserves an ID before POST and never automatically resends an unconfirmed write. This deliberately leaves some requests unresolved after a crash, even if the POST was never sent. Workspace integration must reconcile from inbox and transcript reads and surface the unknown outcome, not ask the client to generate a fresh ID. Reconcile legacy in-flight writes before cutover; v2 journal IDs use their own namespace for new requests.
- Lost SSE deltas → refresh the authoritative snapshot and deduplicate by stable message identity.
- **Restart ownership requires verified database continuity.** Before adopting candidate sessions across restarts, bind host session ownership, run generations, pending operations and blueprint import records to an independently verified database identity. A version, process ID, path or engine session ID is insufficient on its own. If the database is replaced or restored, do not adopt records from a different binding or restart an unconfirmed write. An engine inbox or activity flag cannot stand in for the host's pending-operation or run ledger.
- Incomplete plugin activation → fail closed for required protections; do not enable the candidate by default.
- **Selected: official binary, host-enforced structured approval.** The OpenAI-compatible parser can emit a tool call before `text-end`. Never infer approval from prose, history polling, or event order. Candidates default to denying model tools. Migrate calendar, meeting, and IM via the existing host-only proposal claim and frozen execution payload: the model-facing adapter can prepare and read status only. Other sensitive tool surfaces must have an equivalent independently enforced approval or stay disabled; granting a generic shell or connector permission is not an approval for a host action. A real same-response confirmation/tool regression remains a release gate.
- **Proposal ownership is not inferred from transcript order.** The v2 tool context provides an assistant message ID and a call ID, not the user message ID; v2 history does not expose the legacy assistant `parentID`. Before registering the tools, prove the call belongs to a single delivered, live user turn in the configured workspace. Unknown or ambiguous ownership leaves the tools unavailable; never use the latest message or the active window as a substitute. Settlement requires the dedicated host token, not an owner bearer.
- The qualified narrow path creates a fresh root session on a privately controlled engine, admits exactly one host-generated user message ID, and revokes the binding on close or failed submission. During tool execution it reads that exact delivered user message and the exact assistant message, matching a single running tool part by ID, name and input. This relies on exclusive write access for the lifetime of the session; it does not authorize existing sessions, concurrent writers, forked tasks, or a binding reconstructed after restart.
- The local product server exposes preparation only with an explicitly injected private binding, a client bearer and a separate prepare capability. There is no HTTP route to create the binding. Closing the turn prevents further preparation; it does not replace or consume a pending proposal. The Electron card lists and settles that same proposal through the product routes. The qualification harness uses the product card and a memory-only send dependency, not the packaged Desktop shell or an IM account.
- Lossy historical import → compare representative copies with fixtures covering tool outputs, attachments, approvals and pagination.
- Incorrect default-sidecar switch → retain both independently versioned artifacts and drill rollback before release.

## Migration Plan

Isolated probe and startup support → session/interaction adapter → plugins/data/provider qualification → packaged verification and canary → default switch. Back up the previous database consistently before migration, keep candidate writes separate, and preserve v2 data separately on rollback.
