## Purpose

Qualify major OpenCode engine upgrades without interrupting existing workspaces or weakening confirmation and isolation guarantees.

## ADDED Requirements

### Requirement: Authenticated candidate qualification
Managed candidate startup SHALL verify the selected engine's identity through its authenticated readiness interface before admitting traffic.

#### Scenario: A process advertises a listener but fails readiness
- **WHEN** the candidate listener rejects authentication or reports an unexpected engine identity
- **THEN** startup fails and the managed process is stopped without admitting work.

### Requirement: Existing session contracts survive an engine upgrade
Changing the default engine SHALL require passing session, interaction, and plugin behavior checks against the packaged runtime.

#### Scenario: Candidate confirms a write only after approval
- **WHEN** a candidate run requests an operation that requires confirmation
- **THEN** the operation cannot execute before valid approval, even if a required plugin fails to load.

#### Scenario: Model prose or a generic reply mentions approval
- **WHEN** the model or a generic interaction states that an operation may proceed without a host approval for its frozen request
- **THEN** the protected operation remains unapproved and cannot execute.

#### Scenario: Session stream is interrupted
- **WHEN** a running session reconnects after losing real-time events
- **THEN** its messages and final state converge without redelivering a previously admitted user request.

### Requirement: Independent qualification and rollback state
Candidate qualification SHALL use data isolated from the running stable engine. Stable history SHALL have a recoverable backup before migration becomes available to users.

#### Scenario: An upgrade is rolled back
- **WHEN** an upgrade is rejected after opening the candidate database
- **THEN** rollback restores the previous compatible engine and state without opening the candidate database with the previous engine.
