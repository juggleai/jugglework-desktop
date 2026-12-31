## Why

Vertical workbenches should be independently installable without shipping all of their resources with every desktop client.

## What Changes

- Add a signed desktop-package delivery path and authoritative local install state.
- Migrate Toon Factory, Code Review and Game Workshop behind the same install lifecycle without changing their project formats.

## Capabilities

### New Capabilities

- `desktop-plugin-platform`: verified desktop packages, navigation contributions, runtime authorization and ownership-aware removal.

### Modified Capabilities

None specified separately; existing business workflows remain compatible once the feature is installed.

## Impact

Electron host, release packaging, extensions UI, workspace routing, OpenCode tools and review authorization.
