## ADDED Requirements

### Requirement: Authenticated desktop packages
The desktop host SHALL validate a release signature against a host-provided trusted key and verify the selected plugin, platform, package digest, and file inventory before promoting any downloaded files.

#### Scenario: Package integrity failure
- **WHEN** the signature, target, digest, or inventory is invalid
- **THEN** the package is not promoted and any currently installed version remains usable

### Requirement: Independent plugin lifecycle
The desktop host SHALL allow independently installing and uninstalling Toon Factory, Code Review, and Game Workshop, without deleting project data or shared credentials.

#### Scenario: Uninstall an active plugin
- **WHEN** a user uninstalls an installed plugin
- **THEN** the host blocks new work, safely drains existing work, unregisters the entry points and removes unreferenced package files without modifying projects

### Requirement: Full downloaded Code Review workflow
The desktop client SHALL render the existing Code Review workflow from a verified full-workbench package, keeping GitHub connection setup, inbox and PR details, permission-scoped review actions, and linked review and fix sessions. The host SHALL retain credentials and authorize each scoped operation independently of package verification.

#### Scenario: Open a verified full-workbench installation
- **WHEN** the user opens Code Review from navigation after installing a compatible full-workbench package
- **THEN** the review surface renders from the installed package and offers the existing GitHub connection setup or connected review workflow, without launching a read-only preview or substituting the built-in review page

#### Scenario: Lay out the embedded Code Review workbench
- **WHEN** the desktop opens a full-workbench package supporting bridge version 2
- **THEN** the host renders the navigation, top toolbar, and rounded outer frame, and the isolated view renders only the review content
- **AND** expanding, collapsing, or resizing the inbox updates the embedded layout without remounting the workbench

#### Scenario: Incompatible package or revoked context
- **WHEN** the package does not implement the supported full-workbench contract (including bridge version 1), or its workspace, account, or organization context is revoked
- **THEN** the host does not grant or continue to honor full-workbench permissions for that instance

### Requirement: Desktop releases omit bundled workbench fallbacks
Desktop releases SHALL omit the built-in Code Review page and bundled Toon Factory and Game Workshop runtime resources. The desktop host SHALL use the verified installed package across workbench routes and runtime launch paths. Host integration, shared media tools and workspace data SHALL remain independent of plugin payloads.

#### Scenario: Plugin missing after upgrade or uninstall
- **WHEN** an upgraded or fresh client has no compatible verified installation, or a user uninstalls the plugin
- **THEN** its navigation entry is unavailable, direct routes do not open a built-in fallback, and users can install a compatible package from the catalog where available
- **AND** existing projects and shared credentials stay untouched
