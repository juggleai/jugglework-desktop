## Decisions
- Build `workshop-music@2.2.1` as ABI 1 with no capabilities. Use a separate development registry and safeStorage-backed development key. No implicit install.
- Whole-song requests use one correlated workshop turn. The first admitted message opens a fresh project. Prefer a verified `writeSong` result. Only a completed tool-free turn may pass its visible assistant text to the signed local parser. Auto-apply a single unambiguous complete song; preview other candidates on the matching reply and revalidate the turn at selection. Both paths share one write guard and one undo operation. Preserve the idea, original take and history. Ratings are optional model self-assessments, not audio measurements.
- Bundle 11 plugin-local Markdown skill packs as text in the signed studio. Route by current request, mode and allowed edit fields. Include selected instructions in the existing model turn, not in global skills or additional network calls. Read-only consultations use the tool-free workshop envelope, never the create callback. Display ephemeral skill selection after admission only.
- Keep explicit creation separate from implicit editing. Consume the selection only on admission, retain a synthetic music marker for sent messages, and resolve follow-ups against the visible session-bound project without locking the composer.
- Keep only project cards and session bindings in the public index. Store private revisions in a distinct encrypted IndexedDB database keyed by workspace, session and project. Never send stored text automatically to chat.
- Bind one-shot edits to the active panel, selected section and edit epoch. Do not accept tool commands to run audio, download or switch providers.
- Record immutable arrangement recipes and their input snapshots, not PCM. Render eight bars locally and align the two variants by beat. Export only the selected take. A recipe is not vocal synthesis or AI interpretation of text.

## Risks
Downloads depend on renderer policy. Mark memory-only storage and conflicts visibly. A paid backend would require a separate capability, explicit billing review and real-account verification.
