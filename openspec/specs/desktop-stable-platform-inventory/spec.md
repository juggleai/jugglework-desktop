# Desktop Stable Platform Inventory Specification

## Purpose

Allow macOS and Windows Stable releases to advance independently while keeping legacy clients on versions available to both platforms. Alpha is outside this contract.

## Requirements

### Requirement: Stable version selection by operating system

With `desktop.platforms.mac` and `desktop.platforms.windows` configured, `GET /v1/app-version` SHALL expose `platforms.mac` and `platforms.windows`, each with `minAppVersion`, `latestAppVersion` and `publishedDesktopVersions`. Desktop SHALL select its own platform policy before choosing a package by CPU. Each platform's eligible published versions SHALL remain intersected with global `allowedDesktopVersions` when configured.

#### Scenario: Different releases on the two platforms

- **WHEN** Mac offers 1.4.0 and 1.4.2 and Windows offers 1.4.0 and 1.4.1, all eligible
- **THEN** Mac selects 1.4.2 and Windows selects 1.4.1 on both arm64 and x64
- **AND** each client resolves only its matching architecture's artifact

#### Scenario: Global restriction excludes a published version

- **WHEN** a platform publishes 1.4.2 but global authorization permits only 1.4.0
- **THEN** 1.4.2 remains unavailable even if marked latest or present in a feed

### Requirement: Legacy compatibility

The server SHALL derive the legacy top-level Stable version fields automatically from the intersection of both platforms' usable versions. Without platform groups the server and client SHALL retain the existing top-level configuration and selection behavior.

#### Scenario: Legacy client sees only common releases

- **WHEN** the eligible inventories are Mac [1.4.0, 1.4.2] and Windows [1.4.0, 1.4.1]
- **THEN** the top-level published inventory contains only 1.4.0 and the top-level latest is 1.4.0

#### Scenario: Ungrouped configuration

- **WHEN** `desktop.platforms` is absent
- **THEN** existing clients can use the legacy response without migration or a platform block

### Requirement: Safe transition and isolated promotion

The first split SHALL retain legacy configuration and require a shared, platform-aware transition release accessible to old clients on both systems. A single-platform promotion SHALL preserve the other platform's inventory and feed manifest.

#### Scenario: Transition package missing

- **WHEN** the common version is excluded by policy or a supported architecture lacks a verified package on either platform
- **THEN** the first split is blocked even if both inventories list the version

#### Scenario: Windows-only promotion

- **WHEN** Windows advances after its manifest and each supported architecture's package, CPU, size and digest are verified
- **THEN** the Mac inventory and manifest digest remain unchanged and the legacy view advances only if the common eligible set permits it
