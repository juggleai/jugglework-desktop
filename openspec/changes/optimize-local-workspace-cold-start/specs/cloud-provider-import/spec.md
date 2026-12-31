## MODIFIED Requirements

### Requirement: Engine application is verified per imported model
Desktop SHALL treat an imported cloud provider as applied only when the engine provider list contains that provider and every model ID recorded in the import baseline. A provider that uses a gateway credential SHALL also need to appear in the engine's connected list, when that list is readable. Models the engine lists beyond the baseline SHALL NOT count as a difference.

#### Scenario: Re-imported credential is not yet read by the engine
- **WHEN** a re-import reinstalled a gateway credential but the reload was deferred (for example 409 while a task was running), so the engine lists the provider and its models but not as connected
- **THEN** Desktop requests one engine reload for that workspace, which runs once the workspace is idle

#### Scenario: Existing provider gains a model while reload is deferred
- **WHEN** the baseline already records the new model list but the engine still lists the provider with the previous models (for example because the reload returned 409)
- **THEN** the next sync does not re-import the provider and instead requests one engine reload for that workspace

#### Scenario: A retired organization group is still connected in the engine
- **WHEN** a successful organization catalog refresh excludes a managed group that the engine still advertises
- **THEN** both session model pickers hide that group immediately and Desktop requests a scoped reload for the difference, including when the last group was removed
- **AND** locally configured providers remain available during reconciliation

#### Scenario: Startup before the first cloud sync completes
- **WHEN** Desktop starts with a signed-in session and the organization catalog has not been confirmed yet
- **THEN** the model pickers use the catalog persisted by the last successful sync for the same deployment, organization, and user
- **AND** the persisted catalog is ignored without an authentication token or on any scope mismatch, and is cleared when the managed catalog is hidden
- **AND** the result of the current sync replaces the persisted catalog once it completes

#### Scenario: Engine lacks the provider entirely
- **WHEN** the baseline records a provider the engine does not list
- **THEN** the sync re-imports the provider once

#### Scenario: Same difference is reported repeatedly
- **WHEN** repeated sync triggers observe the same workspace and the same missing provider/model signature
- **THEN** Desktop requests the reload only once, and requests it again only after the difference disappears or changes

#### Scenario: Several new providers are imported in one sync
- **WHEN** one cloud provider sync imports two or more providers that the workspace has not imported yet
- **THEN** Desktop writes each provider's configuration without disposing the engine per provider
- **AND** it disposes the engine once after the last provider is written, and verifies engine application after that single dispose
- **AND** the per-provider imports of that sync SHALL NOT mark a separate reload request

#### Scenario: A sync fails after writing configuration but before the final dispose
- **WHEN** at least one provider configuration was written without a dispose and the sync then throws, including because the account or organization changed during the sync
- **THEN** Desktop marks the workspace as needing an engine reload so the idle reload coordinator applies the written configuration
- **AND** the original sync error is not swallowed

#### Scenario: A provider is connected outside a sync
- **WHEN** a user or repair flow connects a single cloud provider outside the batched sync
- **THEN** Desktop disposes the engine and marks the reload as before

## ADDED Requirements

### Requirement: New local workspaces prefetch their own model inventory
Desktop SHALL request the new workspace's model inventory in the background once its connection is available. The session picker SHALL reuse that workspace-scoped query without treating a pending request as an empty inventory.

#### Scenario: The target inventory is still loading
- **WHEN** a new workspace has no inventory response yet
- **THEN** the picker shows a loading state and MAY preview permitted organization model names from the same authenticated scope and server
- **AND** preview entries are read-only and do not authorize selection or task submission

#### Scenario: The target inventory arrives
- **WHEN** the new workspace returns its own inventory
- **THEN** the picker uses that inventory rather than supplementing it with preview entries
- **AND** loading failures are distinguished from a verified empty list
