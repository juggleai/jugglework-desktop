## Why

OpenCode v2 is the path to improved long-running session recovery and continued upstream feature support. JuggleWork must preserve confirmation, workspace isolation, and user history across the engine upgrade.

## What Changes

- Pin v2.5.0 as a candidate and qualify it in isolated runtime state before replacing the default.
- Adapt managed startup, session protocol, plugins, and data migration without exposing engine-version differences in JuggleWork's public session contracts.
- Require packaged verification and a rollback drill before switching the default.

## Capabilities

### New Capabilities

- `managed-engine-upgrade`: authenticated qualification, isolated migration, and compatibility gates for an OpenCode major upgrade.

### Modified Capabilities

None. Existing user-facing functionality must retain its contracts.

## Impact

Desktop, embedded and headless Server, CLI, engine plugins, remote session consumers, and release assets. Cloud gateway and current user data are not modified during development. See `docs/opencode-v2-upgrade-evaluation.md` for the assessment.
