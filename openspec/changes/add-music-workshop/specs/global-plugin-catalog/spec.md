## ADDED Requirements
### Requirement: Independent local music workshop
The desktop SHALL support a signed zero-grant music workshop without enabling remote music generation.

#### Scenario: Explicit installation
- **WHEN** a developer starts the music-only preview and installs and enables its verified entry
- **THEN** a local conversation offers one music project entry without requiring the sound workshop

#### Scenario: One-shot creation
- **WHEN** the user selects Music and submits a plain text brief without a folder step
- **THEN** only an admitted request creates a new project with two local previews, marks the sent message and clears the composer selection

#### Scenario: Continue in ordinary chat
- **WHEN** the user explicitly requests a music edit while the session's bound music panel is active
- **THEN** the desktop targets that project and marks the sent edit without requiring another selection
- **AND** unrelated chat and pasted plugin markers MUST NOT trigger a music edit or music label

#### Scenario: Automatic selection of music skills
- **WHEN** a music brief, consultation or edit is sent
- **THEN** the signed plugin SHALL select relevant guidance from its 11 bundled skills for that turn, without separate installs or music API calls
- **AND** the panel SHALL indicate the selection after admission without saving it in the project index
- **AND** a review or prompt consultation MUST NOT apply a draft change

#### Scenario: Whole-song first draft
- **WHEN** an admitted whole-song brief produces a verified complete song plan while its original project is still active and unchanged
- **THEN** the desktop SHALL populate the private title, ordered lyric sections and five model self-ratings as one undoable edit, preserving the original brief and audio
- **AND** the desktop MUST NOT import partial text, unrelated turns, excerpts, reviews or stale results

#### Scenario: Tool-free first draft
- **WHEN** the same admitted whole-song turn finishes without a tool call
- **THEN** the workshop SHALL parse only the matching final assistant text locally and automatically import only one high-confidence complete song
- **AND** uncertain or alternative versions SHALL require preview and explicit selection on the matching reply, with the reply and unchanged project rechecked before import
- **AND** absent scores MUST NOT be invented; failed tools, historical messages and replayed results MUST NOT cause a text import

#### Scenario: Private edits
- **WHEN** an edit arrives after a manual change, switch or disable
- **THEN** the workshop MUST NOT apply the stale edit or submit any job

#### Scenario: Local audition
- **WHEN** a user switches playback from a selected A take to B
- **THEN** the workshop keeps the selected A take for WAV export and performs no remote request
