# Windows Computer Use

## Purpose

Define the Windows preview of the built-in Computer Use extension, not a general desktop access grant.

## Requirements

### Requirement: Windows local desktop chat
The desktop switch SHALL be independent of a project and MCP configuration. Enabling the switch SHALL NOT grant window access. A visible local chat without a project SHALL bind its tasks to the trusted desktop window, current pane, per-mount chat identity, principal and target. Local project sessions additionally require a matching engine session and directory. Remote, sandbox and unattended contexts SHALL be denied.

#### Scenario: User leaves an ordinary chat
- **WHEN** the pane is replaced or the desktop capability is switched off
- **THEN** cancel outstanding requests and refuse old approvals even on return to the same chat.

### Requirement: Windows broker policy enforcement
The Windows broker SHALL use the shared desktop built-in extension policy, including its cache and default behavior, without a separate Cloud polling loop or credential transfer. Explicitly signed-out local sessions require per-task approval. Persistent approval requires an account and organization. Legacy pairing SHALL require a separate opt-in. Disabling the capability SHALL invalidate active approvals, paused plans and control maps without replay.

#### Scenario: Organization policy or identity changes
- **WHEN** the active account or organization changes, or the effective policy disables built-in extensions
- **THEN** neither chat nor legacy MCP may issue a new desktop action or return a late observation.

### Requirement: Windows chat approval boundary
Windows chat tasks SHALL originate from a trusted local user gesture. A remembered application policy SHALL NOT authorize a task on its own. The broker SHALL bind each request to the active principal, workspace, chat, connection, application and window. Screenshots SHALL be excluded from remembered approvals.

#### Scenario: User takes over or a reply is lost
- **WHEN** dispatch may have occurred and verification is interrupted
- **THEN** the broker SHALL release the grant and report an unknown result without replay, rollback or automatic continuation.

#### Scenario: A remembered application has multiple matching windows
- **WHEN** more than one eligible window matches
- **THEN** the user SHALL choose the window and explicitly approve the task before activation.

### Requirement: Platform isolation
Windows SHALL use its local broker and bundled Windows runtime. macOS SHALL retain the existing helper, permission flow and MCP startup behavior.

#### Scenario: macOS starts Computer Use
- **WHEN** a macOS user starts the desktop app or opens Computer Use settings
- **THEN** neither the Windows broker nor the Windows settings implementation is loaded
- **AND** the bundled helper and the shared MCP launcher expose the same macOS tool names and schemas

#### Scenario: Local Windows connection
- **WHEN** the extension connects to a local Windows workspace
- **THEN** the connection alone grants neither window observation nor input

### Requirement: Bounded window plans
The broker SHALL separate one-use observation from approval of a frozen plan and bind each to its connection, workspace and chosen window. Screenshots SHALL be optional.

#### Scenario: Composite task
- **WHEN** the user approves up to four distinct supported view targets in one window
- **THEN** already satisfied targets remain read-only and each other target is dispatched at most once within the approved write budget
- **AND** success requires verification of the complete target state

#### Scenario: Interruption or unknown effect
- **WHEN** the target changes unexpectedly, control is interrupted or an acknowledgement is lost
- **THEN** the task stops without automatically replaying input or reporting unverified success
- **AND** a new connection cannot inherit the previous grant
