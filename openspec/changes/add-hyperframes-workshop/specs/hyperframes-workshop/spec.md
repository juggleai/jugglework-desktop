## Purpose

Enable conversation-driven native HyperFrames authoring with isolated review, reliable video delivery, and optional media generation.

## ADDED Requirements

### Requirement: Signed desktop plugin distribution
HyperFrames SHALL be distributed as a signed universal desktop plugin containing only its capability declaration. The desktop host SHALL verify the installation before exposing HyperFrames in the conversation menu or allowing its renderer to run. Uninstalling the plugin SHALL revoke rendering access and retain existing projects.

#### Scenario: Uninstall a verified plugin
- **GIVEN** a verified installation has enabled HyperFrames for an existing project
- **WHEN** the user uninstalls the plugin
- **THEN** pending rendering is cancelled and subsequent rendering is unavailable
- **AND** the existing project is retained

### Requirement: Generate from a conversation prompt
HyperFrames SHALL use Game Workshop's inline tag in the initial draft and sent message, without repeating it or requiring reselection for edits in the same workspace and conversation. A non-empty visual description in this mode SHALL generate a native revision in that conversation. The right panel SHALL auto-open only for a host-verified playable preview of that submission in the active conversation.

#### Scenario: Select without submitting
- **WHEN** a user chooses HyperFrames from the Plugins menu
- **THEN** the tag appears inside the editor without discarding existing text, sending a message, or creating a sample project
- **AND** the tag alone cannot be submitted, deleting it cancels selection, and pasted tag text alone grants no authority

#### Scenario: Admission fails
- **WHEN** a tagged submission is blocked or rejected
- **THEN** the tag and description remain available for retry without falling back to ordinary chat or a queue

#### Scenario: Successful generation
- **WHEN** a user selects HyperFrames, enters a visual description, and sends it in an eligible conversation
- **THEN** the sent bubble shows the plugin label once before the description, the submission generates a revision from that description, and the right panel opens the verified preview of that revision

#### Scenario: Continue editing or exit
- **WHEN** the user sends a follow-up after an accepted submission or explicitly opens the project
- **THEN** the composer and follow-up message show no repeated tag, and the application still supplies the scoped instruction on each enabled submission
- **AND** deselecting HyperFrames in the menu exits editing, and loading historical messages alone does not re-enable it

#### Scenario: Failure or conversation switch
- **WHEN** generation fails, the isolated preview is unavailable, or the user switches conversations before completion
- **THEN** the app does not auto-open a preview or substitute a fixed sample or previous result; a completed revision remains in its originating conversation

### Requirement: Native source snapshots
The workshop SHALL preserve native files in bounded, deterministic snapshots with a portable relative path namespace and a root `index.html` entry. It SHALL reject invalid or conflicting paths and modified snapshot contents.

#### Scenario: Stable source identity
- **WHEN** the same source bytes and paths are submitted in a different order
- **THEN** the snapshot identity is unchanged and the source remains byte-identical

#### Scenario: Invalid revision contents
- **WHEN** a candidate contains an invalid path or its snapshot bytes no longer match its manifest
- **THEN** the candidate is rejected rather than made executable

### Requirement: Isolated conversation preview
The desktop SHALL show the authorized project's current revision beside its conversation and run its source only in a verified isolated runtime.

#### Scenario: Runtime isolation unavailable
- **WHEN** the host cannot establish filesystem, process, and network restrictions
- **THEN** the composition is not executed and existing source and outputs remain accessible

### Requirement: Output confirmation
The workshop SHALL bind export to the selected source, assets, runtime and settings and publish the verified MP4 reviewed by the user without re-rendering.

#### Scenario: Edit during rendering
- **WHEN** the user changes the composition after starting export
- **THEN** the reviewed and published output remains tied to the selected revision

### Requirement: Optional authorized media acquisition
The workshop SHALL reuse existing media generation tools and obtain host-verified user confirmation before a chargeable or unpriced submission or an unauthorized reference upload.

#### Scenario: Duplicate confirmation
- **WHEN** the same approved generation request is submitted twice
- **THEN** it is dispatched at most once and resolves to its existing state

#### Scenario: Unconfigured model
- **WHEN** no compatible media model is configured
- **THEN** native editing, preview, and export remain available without model generation
