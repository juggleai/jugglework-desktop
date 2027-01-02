# global-plugin-catalog Specification

## Purpose
Define the global plugin catalog, plugin composition and source classification, installation state, detail navigation, and workspace visibility boundaries.

## Requirements

### Requirement: Distinguish bundled Office tools from optional JuggleDesign

The desktop catalog SHALL distinguish bundled Office tools from the optional signed JuggleDesign declaration, subject to built-in extension policy.

#### Scenario: Bundled Office tools
- **WHEN** the desktop public plugin catalog is available
- **THEN** Documents, Spreadsheets and Presentations appear as installed without download or uninstall actions

#### Scenario: Install JuggleDesign on demand
- **WHEN** a user installs JuggleDesign in development or packaged desktop builds
- **THEN** the desktop downloads and verifies the signed universal declaration before exposing the local design editor, ignoring legacy development activation records

### Requirement: Discover signed workshops without per-workshop host changes

The official catalog SHALL accept universal `jugglework` packages with IDs matching `^workshop-[a-z][a-z0-9-]{0,47}$` and canonical `2.x.y` versions (ABI 1). Each package SHALL contain exactly `workshop.json`, `studio.mjs` and `parser.mjs`. The legacy `juggle3d` identity keeps its original signed declaration filename and capability contract. No workshop SHALL be installed or enabled by a remote flag.

#### Scenario: Add another workshop
- **WHEN** an approved publisher adds a compatible signed package and catalog configuration
- **THEN** the same desktop binary can discover, install, enable, update, disable and remove the package without adding a plugin-specific branch
- **AND** eligible local sessions compose the verified module's menu, optional project picker, panel, asset actions and file preview contributions
- **AND** the plugin SHALL NOT receive the full service client, raw tokens or additional native privileges via the extension API

#### Scenario: Concurrent workshops
- **WHEN** two installed workshops share the same release number
- **THEN** their module tickets, workers, styles, tabs and version selection are keyed by workshop identity
- **AND** replacing or removing one does not replace the other's active renderer
- **AND** catalog data cannot grant a capability, substitute another plugin's proof or authorize a paid operation

### Requirement: Create workshop projects from an accepted chat turn

Each eligible signed workshop SHALL have one composer menu entry. A workshop with a project picker MAY expose `chatProject`. In that case its entry SHALL select a removable tag without opening a dialog or changing the draft. Without a bound project, the tag SHALL offer access to the picker. Picker-only plugins SHALL open their picker from the single entry.

#### Scenario: Manage a project from the panel header
- **WHEN** a workshop with a project picker has an open project
- **THEN** the panel header exposes its project name beside the fullscreen control and offers the full picker plus only the declared `projectActions` shortcuts (`new`, `switch`, `rename`)
- **AND** a package without shortcuts opens its full picker directly
- **AND** confirmed changes update the tab and any active matching workshop chat tag, without activating an unselected chat mode, creating another project on cancellation or discarding the editor on rename

#### Scenario: Send a project description
- **WHEN** the idle local session accepts the tagged text turn and the same selection, session, workspace and enabled plugin instance remain valid
- **THEN** the plugin creates and binds one project and the host opens its tab without starting media generation
- **AND** a cancelled or rejected send, a removed tag, or text pasted without a selection creates no project

#### Scenario: Continue editing a bound project
- **WHEN** a signed workshop supplies `chatProject.prepare` and a project is created or selected
- **THEN** the composer keeps the project tag until exit and reuses the session binding rather than creating a project for each follow-up
- **AND** the host accepts at most one matching tool plan from a successfully finished, admitted turn; unrelated chat, stale replies and replayed history cannot edit the project
- **AND** model changes are validated against the captured live editor, share manual undo and autosave, and never invoke media generation; deletion and export require confirmation

#### Scenario: Hand off a local reference image
- **WHEN** an eligible workshop declares `chatProject.image` and the user pastes, drops or selects one static JPEG, PNG or WebP with an optional caption
- **THEN** the host validates the original bytes (at most 6 MiB, each dimension 128–5000 pixels) and sends only a text receipt and caption through chat, with no tools, image bytes or attachment path
- **AND** only after admission, with the selection, plugin, project binding, attachment and session still valid, the plugin receives the immutable image once, reuses or creates a project and opens a preview without requesting generation
- **AND** plugins without image support retain their previous behavior

#### Scenario: Approve a reference image submission
- **WHEN** the user reviews the image, model and estimated price and requests generation
- **THEN** only the authorized workshop media route accepts `sourceImage` instead of a prompt or path, validates the static image again and binds idempotency to its digest without persisting the bytes
- **AND** provider submission requires native approval and renewed authorization; a declined, failed or stale result cannot replace the open model and a new path is saved only after a successful preview

### Requirement: Authorize shared services without workshop-specific endpoints

New packages SHALL receive no native grants by default. The reviewed grants in the signed release SHALL reproduce the canonical package declaration. Catalog fields SHALL NOT authorize services. Existing signed legacy inventories retain only their pinned compatibility mapping.

#### Scenario: Media access and revocation
- **WHEN** a workshop calls a registered media service
- **THEN** the host verifies the exact enabled installation, policy, workspace and registered capability, including for previews and asset lists
- **AND** a paid submission requires native approval and a fresh authorization check before dispatch
- **AND** ordinary chat generation remains independent of workshop installation

#### Scenario: Transfer a typed asset batch
- **WHEN** a workshop granted `game:assets` selects a local game and submits a batch for the inspected revision
- **THEN** the host rechecks the target, installation, policy, revision, data formats and budgets before writing into a fresh directory under the verified workshop ID
- **AND** the host accepts neither executable input nor caller-selected paths, and does not prescribe a particular workshop's camera or output combination

### Requirement: Install JuggleSound on demand and isolate voice operations

The desktop SHALL expose `workshop-sound` only after explicit installation, verification and enablement in an eligible local workspace. The signed `2.0.0` release MAY use `media:audio` and `voice:enroll`. Audio models SHALL come from personal provider connections, not organization-managed models.

#### Scenario: Local development preview
- **WHEN** an unpackaged developer explicitly launches `dev:sound` against local Vite
- **THEN** the catalog offers the source-built Sound package without installing it, using its own verification key and registry
- **AND** the preview does not change trust for other packages, regular launches or packaged builds

#### Scenario: Design, clone and reuse a voice
- **WHEN** a user requests a voice design or a clone from an authorized recording
- **THEN** both audio and enrollment grants are checked, and the host requires confirmation before uploading a recording or creating remote voices
- **AND** a private audition is not a published artifact, and playing a different candidate does not change which voice is saved

#### Scenario: Edit and revoke a Sound project
- **WHEN** an accepted chat turn prepares a change in the active Sound project
- **THEN** it cannot overwrite intervening edits or submit generation without explicit panel confirmation
- **AND** switching pages alone does not create a draft version or clear redo history
- **AND** disabling or uninstalling Sound cancels pending edits and exits Sound chat without sending, queuing or discarding the unsent draft

### Requirement: Install Juggle3D on demand

Juggle3D SHALL be optional and uninstalled by default in both development and packaged desktop builds. Listing the catalog SHALL NOT install or update it. The desktop SHALL NOT ship the editor, Three.js, local model parser, sample or a fallback workshop chunk. The host retains the entry points, shared UI, authorization, cost confirmation and trusted file services.

#### Scenario: Explicit installation
- **WHEN** the user installs Juggle3D from the plugin marketplace
- **THEN** the desktop verifies the official universal 2.x package (ABI 1: `juggle3d.json`, `studio.mjs`, `parser.mjs`) before exposing the workshop in eligible local sessions, subject to enablement and organization policy
- **AND** only the trusted main frame may request short-lived single-use module URLs, with the installed version and signed bytes checked at load time
- **AND** an old declaration-only installation does not activate the workshop
- **AND** the development sample requires the same verified installation

#### Scenario: Independent update
- **WHEN** the catalog offers a newer compatible version
- **THEN** the installed version remains usable until the user explicitly updates it
- **AND** a verified replacement preserves the enabled preference and project identities without requiring a desktop update
- **AND** a downgrade, invalid signature, incompatible inventory or failed preparation leaves the previous installation intact

#### Scenario: Disable or uninstall
- **WHEN** Juggle3D is disabled or uninstalled
- **THEN** its session and panel entry points disappear without deleting local projects, models or drafts
- **AND** pending module requests are revoked and reinstalling restores access to saved data

### Requirement: Plugin components are not duplicated as top-level catalog items

The standalone Skills catalog and its Installed shortcuts SHALL exclude skills owned by a plugin package. Ownership SHALL be determined by server-provided exact-path provenance from the active host registry or workspace plugin ledger, never by display name. Plugin-owned skills remain available to the runtime and visible inside their plugin detail. Standalone same-name skills with different paths remain visible.

#### Scenario: TestPlugin includes okf-coding

- **WHEN** `okf-coding` is owned by TestPlugin through Connect, a workspace copy, or a host-global installation
- **THEN** it is not repeated in the standalone Skills source lists or Skills Installed shortcuts
- **AND** it remains visible in TestPlugin details and available to sessions according to plugin readiness

#### Scenario: Independent same-name skill

- **WHEN** another standalone skill has the same display name but a different unowned path
- **THEN** that standalone skill remains listed

#### Scenario: Organization switches

- **WHEN** the active host registry identity scope changes
- **THEN** skill ownership is annotated from one atomic active-registry snapshot so stale organization ownership cannot leak into the next catalog

### Requirement: Host-level Marketplace installation is workspace-independent

The execution host SHALL expose a versioned registry and root-level API for organization Marketplace packages requiring desktop materialization. Records SHALL be scoped by execution environment, Cloud origin, member, and organization and SHALL NOT use a workspace ID or workspace plugin ledger. Installation SHALL project owned resources only into the host global OpenCode environment and a Server-owned MCP overlay.

#### Scenario: Install from the standalone catalog

- **WHEN** an authorized owner installs a desktop or mixed organization package on a supported managed host
- **THEN** a host installation record and owned global resources are committed transactionally
- **AND** the package appears Installed across workspaces on that host for the active identity
- **AND** no workspace `.opencode` file or workspace plugin ledger is created

#### Scenario: Cloud-only package

- **WHEN** all package components run through JuggleWork Connect
- **THEN** no host installation record or local resource copy is created
- **AND** Cloud readiness remains separate from Installed

#### Scenario: Existing workspace copy

- **WHEN** the same package has an existing workspace installation
- **THEN** normal host installation reports a conflict without promoting, deleting, or changing that copy
- **AND** the user may explicitly request a migration plan listing every exact workspace copy and blocker
- **AND** only after confirming that exact fingerprint may a host-authorized transaction remove the listed copies and install globally
- **AND** cancellation performs no mutation, while failure restores the exact workspace bytes, MCP entries, ledger rows, host state, and engine projection

#### Scenario: Conflict or failed mutation

- **WHEN** a target is user-owned, owned by another package, modified after installation, or a mutation/reload fails
- **THEN** unrelated resources remain unchanged and the prior projection is restored
- **AND** incomplete compensation is recorded as repair-required rather than current

#### Scenario: Switch organization or sign out

- **WHEN** the active member/organization scope changes or signs out
- **THEN** the old organization projection is deactivated before the next scope is activated
- **AND** stale requests cannot reactivate old resources

#### Scenario: Unsupported execution host

- **WHEN** the target is direct remote OpenCode, read-only, or not JuggleWork-managed
- **THEN** packages remain discoverable but host mutation is unavailable and no workspace fallback is attempted

### Requirement: Catalog state is conveyed without redundant tags

Plugin cards SHALL omit redundant installation and setup text, including Installed, Not installed, Enabled, and the JuggleWork Extension type tag. Installable entries SHALL expose an Add action when not installed and installation is supported; installed entries expose an overflow action where management actions apply. The mark at the lower-right of the icon SHALL indicate enablement or verified connection for configurable integrations. Preview and Beta release-stage tags remain. The Installed sidebar SHALL show each plugin, skill, or connector's configured/catalog icon, using the existing category icon as fallback.

#### Scenario: Installed enabled plugin

- **WHEN** an installed enabled plugin is listed
- **THEN** its card has an overflow action and an icon status mark, but no Installed or Enabled text tag

#### Scenario: Installed disabled plugin

- **WHEN** an installed disabled plugin is listed
- **THEN** its card has an overflow action and no icon status mark or Enabled tag

#### Scenario: Installed sidebar icon fallback

- **WHEN** an Installed shortcut has an icon URL, icon slug, service URL, or Skill identity
- **THEN** that visual is rendered before its name
- **AND** missing visuals use the existing plugin, skill, or connector category icon

#### Scenario: Built-in setup stays in details

- **WHEN** the user selects the Voice Mode or Google Workspace card
- **THEN** the details open without enabling the feature or starting authorization
- **AND** the details distinguish missing configuration or authorization from a ready integration

#### Scenario: Optional local Ollama installation

- **WHEN** an authorized user clicks Add for Ollama on a supported macOS, Windows, or Linux desktop
- **THEN** the desktop downloads and verifies a pinned official package before installing it or opening the official installer
- **AND** the Installed shortcut depends on detecting the local installation, not on the built-in catalog record or provider connection state
- **AND** model selection, downloads and provider setup remain separate actions in the details

### Requirement: Catalog details are pages, not overlays

The standalone Plugins area SHALL open Plugins, Skills, and Connectors details inline while keeping the category/Installed sidebar visible. The page SHALL include a category/name breadcrumb, icon, title, description and applicable controls. Category breadcrumb returns to the source list preserving its search. Catalog cards and Installed shortcuts SHALL resolve the same item by stable identity, not display-name search. Async inventory loading SHALL not discard a pending selection. Organization and runtime context changes SHALL isolate selection.

#### Scenario: Installed item opens its detail

- **WHEN** the user clicks an Installed shortcut
- **THEN** the correct category and source open the same inline detail as the corresponding card
- **AND** clicking the category sidebar exits detail

#### Scenario: Connector detail does not authorize on click

- **WHEN** a user opens a public or organization connector card
- **THEN** it displays details without connecting or authorizing
- **AND** installation/authorization requires its explicit action

#### Scenario: Workspace dialogs remain compatible

- **WHEN** a detail is opened in session workspace settings rather than the standalone catalog
- **THEN** its existing modal behavior is retained
- **AND** creation and removal confirmations remain dialogs in both surfaces

#### Scenario: Inline skill retains the former detail content

- **WHEN** a global skill detail opens inline
- **THEN** Overview renders the complete selected `SKILL.md` body with frontmatter hidden and Files renders the exact skill's bounded file tree
- **AND** selection is resolved by the owning runtime's exact inventory path, so same-name workspace or global skills cannot replace it
- **AND** remote details never fall back to a local desktop copy

#### Scenario: Organization skill uses the same detail presentation

- **WHEN** a Connect-delivered organization skill opens from its source or Installed
- **THEN** it uses the same Overview/Files detail structure as Personal skills
- **AND** its supplied source is rendered as sanitized Markdown with frontmatter hidden, not exposed as raw source text
- **AND** it never invokes the Personal exact-path loader or desktop filesystem readers
- **AND** when no local file inventory exists, the Files tab is hidden rather than showing an empty file surface

### Requirement: Installation and connection readiness are distinct

Installed connector cards and details SHALL show installation separately from connected, failed, authentication required, disabled, registration required, or unverified runtime state. Missing status SHALL NOT imply readiness. Token/static-header configurations SHALL NOT offer a browser OAuth action. Hints SHALL use safe localized categories rather than raw provider errors or credential values.

#### Scenario: Installed GitHub is not connected

- **WHEN** GitHub configuration exists but its runtime connection failed or remains unverified
- **THEN** its catalog card shows Installed together with the real connection category; failed connections are labeled Not connected without troubleshooting text in cards, details, or composer rows
- **AND** a failure alone does not assert that a token is missing or invalid

#### Scenario: Composer shows unavailable installed connectors

- **WHEN** a configured or organization-assigned connector is unavailable or disabled in the workspace
- **THEN** the composer plus menu keeps its row visible with a safe explanation but blocks mouse, Enter, and Tab selection
- **AND** uninstalled directory entries and internal transports remain excluded
- **AND** Manage connectors opens the current workspace connector settings

#### Scenario: Connector connection controls in the standalone catalog

- **WHEN** a connector is displayed in the standalone Connectors list or detail page
- **THEN** an unconnected connector shows Connect and a connected connector shows Disconnect, with the detail action in the upper-right header
- **AND** clicking the card opens details without authorizing or disconnecting
- **AND** clicking Connect first opens the same authorization dialog used by Code Review; only its Continue button starts the existing connector flow
- **AND** organization GitHub authorization uses the same organization connection API, browser authorization, and completion polling as Code Review
- **AND** successful connection or disconnection updates both card and detail controls without removing the connector
- **AND** organization shared credentials can be connected or disconnected only by administrators, while members manage their own per-member authorizations
- **AND** disconnecting an environment-local connector disables its runtime configuration without deleting its saved configuration
- **AND** closing the consent dialog or switching organization before continuing does not authorize an account

#### Scenario: Status refresh fails

- **WHEN** refreshing connector inventory fails
- **THEN** known installed rows remain visible but stale readiness is cleared, preventing selection until readiness is confirmed

### Requirement: Stable source switching and source-independent adding

Skills and Connectors SHALL expose custom Add in all source tabs. Custom Add SHALL create an environment-local Personal item, not publish to Public or the organization. Successful custom additions SHALL navigate to Personal; Public directory installation SHALL stay Public. Cancellations, failed operations, and completions after a context change SHALL NOT redirect the user. Unsupported environments SHALL keep the action visible but disabled.

#### Scenario: Add from Organization

- **WHEN** a user successfully uploads/installs a skill or creates a connector while browsing Organization
- **THEN** the Personal inventory refreshes and Personal becomes selected
- **AND** the organization inventory remains unchanged

#### Scenario: Switch source without layout jumps

- **WHEN** the user switches Public, Organization, and Personal within the same environment/organization
- **THEN** the page and search input remain mounted, the search query is retained, and toolbar actions stay in place
- **AND** description height, content minimum height, and scrollbar space remain stable
- **AND** changing the actual organization or execution environment still invalidates context-bound details and pending navigation

### Requirement: Shared source classification

Plugins, Skills, and Connectors SHALL each offer mutually exclusive Public, Organization(name), and Personal source tabs in that order. The organization tab SHALL include the selected organization's actual name and SHALL be available for both personal and team organizations when signed in. Public SHALL be curated by JuggleWork and visible independently of sign-in. Personal SHALL show custom environment-local additions only, not installations originating from Public or the organization, and SHALL NOT mean a personal organization. Unsupported installers SHALL NOT claim successful local installation.

#### Scenario: Bundled skill creator is Public

- **WHEN** the desktop app installs its bundled `skill-creator` into the execution host's global skill directory
- **THEN** Skills → Public lists `skill-creator` with its bundled instructions and installed state
- **AND** the same installation does not appear in Skills → Personal
- **AND** the Installed shortcut identifies its source as Public

#### Scenario: Connecting a public directory item

- **WHEN** the user connects Notion from Public
- **THEN** the installed connection remains manageable in Public and does not appear in Personal
- **AND** its stored provenance survives refreshes and app edits
- **AND** legacy unmarked configurations match Public only by exact server name and endpoint/command identity, never name alone

#### Scenario: Custom name collision

- **WHEN** a custom connection uses a public directory server name
- **THEN** explicit Personal provenance takes precedence, and directory installation cannot overwrite the existing connection

#### Scenario: Installed aggregates sources

- **WHEN** the user views Installed
- **THEN** installed Public and Personal items and ready organization items appear with source labels
- **AND** shortcuts navigate to the item's original source, without merging same-name organization and personal items

#### Scenario: Installed follows the selected category

- **WHEN** the user selects Plugins, Skills, or Connectors in the category sidebar
- **THEN** Installed shows only items of that category, across Public, Organization, and Personal sources
- **AND** an empty selected category shows the installed empty state even if other categories have installed items

#### Scenario: Public plugins and connectors

- **WHEN** the user selects Public
- **THEN** Browser and Voice are in Plugins
- **AND** Connectors does not list GitHub, Notion, Linear, Sentry, Stripe, or Context7 under Public
- **AND** installed public entries remain discoverable with installation state distinct from provenance

#### Scenario: No public external MCP catalog

- **WHEN** the user opens Public Connectors
- **THEN** the catalog does not offer external MCP connections for member-managed installation
- **AND** organization-provided connectors remain available under the organization source
- **AND** previously installed GitHub, Notion, Linear, Sentry, Stripe, or Context7 directory entries no longer appear under Public
- **AND** those existing local configurations remain manageable under Personal rather than being silently deleted

#### Scenario: Switch team organizations

- **WHEN** the active organization changes between team organizations
- **THEN** the middle tab displays its name and only its authorized inventory
- **AND** old requests and details cannot repopulate the previous organization's data

#### Scenario: Personal organization identity

- **WHEN** the active organization has kind `personal`, including the legacy `personal` slug fallback
- **THEN** Plugins, Skills, and Connectors show the Organization source category between Public and Personal, labeled `组织(组织名)` in Chinese using the active organization's name
- **AND** their Installed lists include authorized organization-sourced plugin, skill, and connector shortcuts
- **AND** Public and Personal continue to refer to public catalog inventory and execution-environment additions respectively
- **AND** an Organization source selected before switching remains selected and shows only the newly selected organization's authorized inventory without stale organization data

#### Scenario: No public skills feed

- **WHEN** no JuggleWork-curated skills catalog is configured
- **THEN** Public Skills reports an empty catalog rather than mislabeling SkillHub or organization skills

#### Scenario: Skill belongs to a plugin package

- **WHEN** an organization or host-projected Skill is identified by plugin membership or an exact host-owned resource target
- **THEN** it is omitted from the standalone Skills list and Skills section of Installed
- **AND** it remains visible inside the parent plugin detail and available to the session runtime
- **AND** independent Personal Skills remain listed even when their names resemble plugin components

### Requirement: Global catalog navigation remains available

The dedicated Plugins page SHALL retain Plugins, Skills, Connectors, and Installed navigation for globally discoverable items and the global installation actions already supported by each source. Unsupported desktop-only Marketplace packages SHALL NOT be presented as globally installed or installable without a host-level installer.

#### Scenario: Navigate to global skills or connectors

- **WHEN** a member selects Skills or Connectors in the Plugins page sidebar
- **THEN** the corresponding global installation and management surface opens
- **AND** Installed is not populated from a selected workspace's local plugin copies

#### Scenario: Legacy workspace plugin removed upstream

- **WHEN** the selected workspace retains an imported plugin copy that the active organization no longer provides
- **THEN** the standalone Plugins organization tab does not show an upstream-removal warning or workspace-removal action
- **AND** compatibility cleanup remains available only in the workspace Extensions management surface

### Requirement: Dedicated Plugins does not expose workspace installs as global

The dedicated Plugins surface SHALL display built-in, account, organization, and supported personal plugin sources. Public built-ins SHALL be treated as preinstalled. Until a host-level Marketplace registry and materializer exist, organization Marketplace packages SHALL be discovery/readiness-only here. Workspace ledgers SHALL NOT populate Installed or lifecycle state, and workspace Add, Update, Repair, Resync, or Uninstall actions SHALL NOT be exposed as global actions.

#### Scenario: Switching workspaces

- **WHEN** a member switches from one local workspace to another while remaining in the same account and organization
- **THEN** the application-level plugin sources remain available
- **AND** a local plugin copy installed only in the first workspace is not labeled as installed in the second workspace

#### Scenario: Organization package without a global installer

- **WHEN** an organization Marketplace package is viewed in the standalone Plugins page
- **THEN** it does not display workspace-backed Add or Uninstall actions
- **AND** its detail does not show current-workspace delivery summaries, workspace versions, or workspace component badges
- **AND** its catalog card omits redundant delivery/install summary text because Add/overflow actions and icon state already convey installation
- **AND** workspace installation remains available only in an explicitly workspace-scoped compatibility surface

### Requirement: Cloud readiness remains separate from local materialization

The catalog SHALL derive Cloud plugin readiness from Connect authorization and service readiness independently from host installation. A ready assignment SHALL NOT be claimed as globally installed without an explicit host-level install record.

#### Scenario: Cloud plugin ready without local copy

- **WHEN** an organization plugin runs through JuggleWork Connect and its required connection is ready
- **THEN** the catalog reports that the plugin runs in Cloud
- **AND** the card does not expose a workspace Add action or claim global installation

### Requirement: Legacy workspace copies remain compatible

The change SHALL NOT delete, promote, or silently enable an existing workspace plugin copy in another workspace.

#### Scenario: Existing workspace installation

- **WHEN** a workspace already contains plugin-owned files or runtime MCP entries
- **THEN** those resources and their ownership ledger remain unchanged
- **AND** they continue to be manageable through compatibility or advanced workspace management paths
