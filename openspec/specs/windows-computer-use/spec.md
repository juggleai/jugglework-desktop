# Windows Computer Use

## Purpose

Define the Windows preview of the built-in Computer Use extension, not a general desktop access grant.

## Requirements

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
