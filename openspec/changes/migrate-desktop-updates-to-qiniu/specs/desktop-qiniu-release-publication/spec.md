## Purpose

Define a reproducible and auditable release process that publishes immutable desktop artifacts to Qiniu, promotes channel manifests only after verification, and coordinates bridge and Den version metadata safely.

## ADDED Requirements

### Requirement: First new Stable feed is initialized only after proven absence
The macOS arm64 Stable route starting at `1.2.41` SHALL use bucket `jugglework` and HTTPS origin `downloads.jugglework.cn`. Legacy publication routes SHALL remain read-only in the current publisher.

#### Scenario: Approved manual transition to Stable 1.2.41
- **WHEN** the operator explicitly selects `manual-transition-1.2.41` with the existing standing policy and both independent reasons
- **THEN** the publisher SHALL prove authenticated Qiniu object absence and the exact public Qiniu HTTP 404 before and after taking the promotion lock, recheck lock ownership, and create the channel object insert-only
- **AND** an existing object, unexpected error or response, conflicting predecessor digest, lock loss or insert collision SHALL stop promotion
- **AND** evidence SHALL record both absence checks rather than a predecessor digest, and retain immutable-cache, Qiniu size/ETag, CDN refresh, public Range and full digest verification
- **AND** the standing policy SHALL waive only its existing canary and mutable Cache-Control actions; other versions SHALL continue to require a real expected predecessor digest

#### Scenario: Initialize Windows Stable with exact 1.2.46 from the local CLI
- **WHEN** a separately approved operator selects local `promote-channel --bootstrap manual-transition-windows-1.2.46`
- **THEN** the mode SHALL be accepted only for exact Stable Windows `1.2.46`, both `arm64` and `x64`, bucket `jugglework`, and the exact new-origin shared `stable/windows/latest.yml`, without a predecessor digest or any exception other than the separately selected absent-canary exception
- **AND** the publisher SHALL retain digest-bound signing and ARM64 NSIS payload verification and fresh authenticated and full public immutable object verification; both physical native canaries SHALL be required unless the absent-canary exception applies
- **AND** before and under the owned platform/channel lock, the publisher SHALL check authenticated Qiniu absence before and after an exact public HTTP 404 with `Document not found`, and SHALL recheck lock ownership before an insert-only channel write; existing objects, unexpected responses, loss of ownership or insert collisions SHALL fail closed
- **AND** channel size/ETag, conditional mutable Cache-Control update and verification, CDN refresh, exact public SHA-256 and size read-back, and durable evidence with the selected mode and both absence proofs SHALL be required before unlocking; a potentially mutating failure SHALL retain the lock for audited recovery
- **AND** the default versioned plan and existing matching evidence SHALL remain usable without a schema change; the separate Windows `manual-transition-windows-1.2.42` mode and normal approved-predecessor behavior SHALL remain unchanged

### Requirement: Stable macOS ARM64 standing policy is explicitly selected per release
Releases selecting `stable-mac-arm64-standing-policy` version 1 SHALL use legal exact stable macOS ARM64 versions at or above `1.2.35`, independent audited reasons and durable release-bound evidence.

#### Scenario: Explicit current and future release selection
- **WHEN** the operator selects the standing policy for exact stable/mac/arm64 `1.2.35`, `1.2.36` or a later legal stable version
- **THEN** CLI and trusted dev continuation SHALL require explicit policy selection, two independent reasons of at least 20 trimmed characters, policyVersion 1 and minimumVersion `1.2.35`
- **AND** each used exception SHALL record scope `stable-mac-arm64-standing-policy`, policy version/minimum, exact release coordinates and reason; historical exact-version candidates and evidence SHALL retain their existing semantics
- **AND** standard `releasePolicy` SHALL include `scope`, `policyVersion`, `minVersion`, `currentCoordinates` bound to full source commit/immutable manifest digest/mutable manifest key, and separate `reasons.canary` / `reasons.mutableCacheControl`; workflow SHALL record `authorization: standing_policy`, `explicit: true`, applicable `skipped_by_standing_policy` dispositions, observed/absent/unknown mutable Cache-Control and older-version cache risk
- **AND** supplied canary evidence SHALL match the full source commit and complete artifact SHA-256 inventory, in addition to the existing version/architecture/manifest/check contract
- **AND** only an absent real-client upgrade canary and mutable Cache-Control metadata preflight/mutation/validation MAY be omitted; supplied failed/mismatched canary, Alpha, Windows, x64/universal, malformed/below-minimum versions, missing/wrong policy/reason and notarization/broader cache exemptions SHALL be rejected
- **AND** signing, separate accepted App/DMG notarization, staples, Gatekeeper, package/media trust, immutable non-overwrite and full public bytes, workflow serialization, lock ownership, explicit predecessor/race, channel size/ETag, CDN refresh, exact public digest/size and durable evidence before unlock SHALL remain mandatory
- **AND** install/relaunch/retained-state and fleet cache convergence SHALL remain explicitly unverified

#### Scenario: Candidate envelope preserves only the fixed workflow policy enum
- **WHEN** release evidence or a promotion-candidate envelope records the standing policy workflow disposition
- **THEN** the secret scanner SHALL permit only the literal `standing_policy` at structural paths `$.workflow.authorization` and `$.evidence.workflow.authorization`
- **AND** it SHALL reject other authorization values, object/array values, arbitrary nested authorization fields, dotted-key path impersonation and token/secret fields alongside the permitted enum
- **AND** this scanner compatibility SHALL NOT waive candidate schema, source/manifest binding, receipt, canary or promotion gates

#### Scenario: Future committed candidate continuation is bound to trusted source and exact bytes
- **WHEN** trusted `workflow_dispatch` on `dev` selects the policy for a future legal stable version
- **THEN** continuation SHALL require exactly `apps/desktop/release-records/<version>-candidate.json`, valid candidate schema, committed `releasePolicy` with matching scope/version/minimum/reasons/coordinates, exact HEAD/origin/dispatch SHA, source ancestry and all three runtime versions at source and tooling checkout
- **AND** manifest/object digests, immutable key paths, approved predecessor, original accepted App/DMG receipts and fresh package/media/Apple/CDN verification SHALL remain strongly bound before promotion
- **AND** no hard-coded latest-version allowlist SHALL prevent explicitly selected `1.2.36`; wrong paths, uncommitted/mismatched candidates or absent policy SHALL stop before authentication or remote effects

#### Scenario: Resume exact macOS ARM64 Stable 1.2.46 from the new bucket
- **WHEN** the existing Qiniu Desktop Release workflow is dispatched from `dev` in `promotion-only` mode for the committed 1.2.46 candidate and the standing policy is explicitly selected
- **THEN** continuation SHALL bind the candidate to the reviewed source commit, digests of all five already uploaded objects and the approved 1.2.45 predecessor, with no rebuild, immutable upload or bootstrap
- **AND** it SHALL restore and verify package trust and the full immutable CDN bytes on `downloads.jugglework.cn`, use the `jugglework` bucket and the existing `qiniu-desktop-release-stable-mac` concurrency group with cancellation disabled, and retain every existing new-origin lock, predecessor/race, CDN refresh, mutable read-back and evidence gate
- **AND** verification-only SHALL stop before any lock or write, and historical continuation SHALL remain read-only

### Requirement: Versioned desktop release objects are immutable
Every published desktop version SHALL have an immutable version directory under `jugglework/releases/v<version>/`, and the release process MUST refuse to overwrite an existing versioned object.

#### Scenario: Exact 1.2.34 committed-candidate continuation
- **WHEN** the operator independently authorizes stable macOS arm64 `1.2.34` to skip only the real-client upgrade canary and mutable Cache-Control metadata mutation/validation
- **THEN** trusted dev dispatch SHALL require the exact committed `apps/desktop/release-records/1.2.34-candidate.json`, source ancestry and three runtime versions, accepted App/DMG receipts and exact immutable bytes
- **AND** both reasons SHALL be independently recorded with scope `stable-1.2.34-only`; failed or mismatched canary, wrong path, Alpha, Intel, 1.2.35 and notarization exemptions SHALL remain rejected
- **AND** fresh package/media/Apple trust, full CDN verification, ownership lock, predecessor/race checks, channel size/ETag, CDN refresh and exact public digest/size read-back SHALL remain mandatory
- **AND** install/relaunch/retained-state and fleet cache convergence SHALL remain explicitly unverified

#### Scenario: New version publication
- **WHEN** no object exists at the requested version/platform/architecture keys
- **THEN** the process may upload the verified release objects without overwrite

#### Scenario: Versioned key already exists
- **WHEN** any target versioned key already exists
- **THEN** publication stops before modifying that object or promoting a channel manifest

### Requirement: A macOS release contains a complete updater artifact set
A macOS release SHALL publish an updater ZIP, manual-install DMG, generated blockmaps, and `latest-mac.yml`, with the manifest naming every supported architecture and selecting ZIP as the primary path.

#### Scenario: arm64 release artifacts are generated
- **WHEN** an arm64 macOS release is prepared
- **THEN** the version directory contains the arm64 ZIP, ZIP blockmap, DMG, DMG blockmap, and macOS manifest
- **AND** manifest sizes and SHA-512 values match the local artifacts

#### Scenario: Manifest references release files
- **WHEN** the version manifest is finalized
- **THEN** every URL is absolute HTTPS under the release route's exact approved origin (`downloads.jugglework.cn` for macOS arm64 Stable starting at `1.2.41`, legacy origin for historical evidence)
- **AND** every URL targets the immutable version directory rather than a mutable channel directory

### Requirement: Publication is ordered and serialized
The release process MUST serialize promotion and SHALL publish binary resources before manifests so clients never observe a manifest that references incomplete objects.

#### Scenario: Successful stable publication
- **WHEN** a stable release is published
- **THEN** ZIP/DMG/blockmap objects are uploaded and remotely verified first
- **AND** the immutable version manifest is uploaded only after those objects pass verification
- **AND** the stable manifest is replaced only after version-feed canary verification succeeds

#### Scenario: Concurrent publisher attempts promotion
- **WHEN** another publisher holds the release/promotion lock
- **THEN** the second publisher fails before changing an immutable object or channel manifest

#### Scenario: Failure occurs before channel promotion
- **WHEN** any build, upload, remote verification, or canary step fails
- **THEN** the existing stable/alpha channel manifest remains unchanged

### Requirement: Local and remote release evidence match
The release process SHALL verify local artifacts, Qiniu object metadata, and public CDN downloads before channel promotion and SHALL produce a non-secret audit record.

#### Scenario: Remote objects match local artifacts
- **WHEN** uploaded objects are inspected
- **THEN** Qiniu size and ETag match local values
- **AND** a CDN download matches the manifest SHA-512 and expected size

#### Scenario: CDN behavior is compatible with updater downloads
- **WHEN** the release is verified through `downloads.jugglechat.cn`
- **THEN** HTTPS, MIME type, Content-Length, full GET, and byte-range behavior meet the updater requirements

#### Scenario: Audit evidence is recorded
- **WHEN** publication or promotion completes
- **THEN** the evidence records version, commit, platform, architecture, artifact keys, sizes, SHA-256, SHA-512, Qiniu ETags, signer identity, notarization result, timestamps, and promoted channel
- **AND** it contains no access key, secret key, token, cookie, or signing credential

### Requirement: Stable macOS releases pass signing and notarization gates
Stable macOS channel promotion SHALL require the expected bundle identity, Developer ID Team identity, hardened runtime, successful Apple notarization, stapling, and Gatekeeper acceptance.

#### Scenario: Stable candidate is fully trusted
- **WHEN** codesign deep verification, notarization, stapling, and Gatekeeper assessment pass for the candidate
- **THEN** the candidate may proceed to version-feed canary and stable promotion

#### Scenario: Notarization credentials or result are unavailable
- **WHEN** notarization cannot be performed or Gatekeeper rejects the candidate
- **THEN** the release may remain a local or unpublished candidate
- **AND** it MUST NOT replace the stable channel manifest

#### Scenario: Explicit 1.2.15 migration exception
- **WHEN** an operator supplies the audited notarization-exception reason for stable `1.2.15`
- **THEN** promotion may proceed without notarization, stapling, and Gatekeeper acceptance only after all remaining gates pass
- **AND** the same exception fails closed for every other version or channel
- **AND** stable `1.2.15` MAY use this explicitly audited one-time exception for notarization, stapling, and Gatekeeper status; it SHALL NOT bypass Developer ID identity, Team identity, hardened runtime, artifact integrity, remote verification, or real-client canary requirements

#### Scenario: Explicit 1.2.16 live-upgrade exceptions
- **WHEN** an operator separately authorizes unnotarized stable `1.2.16` publication and promotion before its real `1.2.15` client canary
- **THEN** promotion may proceed only after Developer ID, Team, hardened-runtime, immutable-object, and public-CDN evidence pass
- **AND** both audited exception reasons are recorded with scope `stable-1.2.16-only`
- **AND** the exceptions fail closed for Alpha, every other version, missing or short reasons, invalid signing identity, mismatched artifacts, or an existing failed canary
- **AND** a real installed `1.2.15` client SHALL subsequently discover, download, install, and restart into `1.2.16`, and that result SHALL be recorded before rollout completion
- **AND** stable `1.2.16` MAY use separately audited one-time exceptions for notarization, stapling, and Gatekeeper status and for pre-canary promotion to expose `1.2.16` to the installed `1.2.15` UI; neither exception SHALL bypass artifact integrity, immutable publication, Qiniu/CDN verification, promotion locking, cache refresh, or public channel read-back, and a present failed or mismatched canary SHALL NOT be ignored

#### Scenario: Explicit 1.2.17 notarization exception
- **WHEN** an operator authorizes unnotarized stable `1.2.17` publication
- **THEN** tooling accepts a signed candidate only with an audited reason scoped to `stable-1.2.17-only`
- **AND** it still requires a passed `1.2.16 → 1.2.17` canary and every non-Apple publication gate
- **AND** it rejects the exception for any other version or channel
- **AND** this one-time exception SHALL NOT bypass Developer ID identity, Team identity, bundle identity, hardened runtime, artifact integrity, immutable publication, Qiniu/CDN verification, promotion locking, cache refresh, or public channel read-back

#### Scenario: Explicit 1.2.18 macOS exceptions
- **WHEN** an operator authorizes unnotarized stable `1.2.18` publication without a local macOS canary
- **THEN** tooling accepts a signed candidate only with separate audited notarization and pre-canary reasons scoped to `stable-1.2.18-only`
- **AND** it still requires every non-Apple and non-canary publication gate
- **AND** it rejects both exceptions for Windows, every other version, and every other channel
- **AND** these one-time exceptions SHALL NOT bypass Developer ID identity, Team identity, bundle identity, hardened runtime, package inventory, artifact integrity, immutable publication, Qiniu/CDN verification, promotion locking, cache refresh, or public channel read-back

#### Scenario: Explicit 1.2.18 channel-cache exception
- **WHEN** exact stable macOS `1.2.18` has been promoted with the verified immutable manifest bytes and its mutable object inherits a one-year public cache response header
- **THEN** an operator MAY explicitly authorize continuing the rollout without changing that header
- **AND** the system still requires CDN refresh and exact public digest and length read-back
- **AND** the exception is invalid for every other coordinate
- **AND** this separately audited operator exception applies only to the observed `Cache-Control: public, max-age=31536000` on the promoted channel object and SHALL NOT permit different manifest bytes

#### Scenario: Explicit 1.2.19 macOS release exceptions
- **WHEN** an operator authorizes exact stable macOS `1.2.19` without production notarization or a local installation canary
- **THEN** tooling accepts a signed candidate only with separate audited reasons scoped to `stable-1.2.19-only`
- **AND** it still requires every signing, package, immutable publication, CDN byte, controlled cache metadata, lock, refresh, and public read-back gate
- **AND** it rejects the exceptions for Windows, every other version, and every other channel
- **AND** these one-time exceptions SHALL NOT bypass Developer ID identity, Team identity, bundle identity, hardened runtime, package inventory, artifact integrity, immutable publication, Qiniu/CDN byte verification, controlled channel cache metadata, promotion locking, cache refresh, public channel read-back, or serialized Den exposure

#### Scenario: Explicit 1.2.20 macOS recovery exceptions
- **WHEN** an operator authorizes exact stable macOS arm64 `1.2.20` without Apple notarization or a local installation canary
- **THEN** tooling accepts a signed arm64 candidate only with separate audited reasons scoped to `stable-1.2.20-only`
- **AND** it still requires packaged runtime-contract, signing, package inventory, immutable publication, CDN byte, controlled cache metadata, lock, refresh, and public read-back gates
- **AND** it rejects the exceptions for Windows, every other architecture, every other version, and every other channel
- **AND** these one-time recovery exceptions SHALL NOT bypass Developer ID identity, Team identity, bundle identity, hardened runtime, complete ZIP/DMG/blockmap inventory, artifact integrity, immutable non-overwrite publication, Qiniu/CDN byte verification, controlled channel cache metadata, promotion locking, cache refresh, public channel read-back, or serialized Den exposure

#### Scenario: Explicit 1.2.21 channel-cache exception
- **WHEN** exact stable macOS arm64 `1.2.21` has passed all release gates except the Qiniu management-API cache-metadata mutation and the operator explicitly directs promotion to continue
- **THEN** the promoted mutable object MAY retain the observed one-year public cache header
- **AND** the system still requires the exact verified manifest bytes, promotion lock, prior-digest race check, CDN refresh, digest and length convergence, mutable Stable-feed discovery, and China-then-overseas Den read-back
- **AND** the exception is invalid for every other coordinate
- **AND** this separately audited operator exception applies only to `stable/mac/latest-mac.yml` carrying the exact verified `1.2.21` immutable-manifest bytes and SHALL NOT bypass Developer ID identity, notarization, stapling, Gatekeeper, immutable byte verification, or a real lower-version canary

#### Scenario: Explicit 1.2.22 macOS ARM64 pre-canary exception

- **WHEN** an operator authorizes exact stable macOS ARM64 `1.2.22` without a local real-client upgrade canary
- **THEN** tooling accepts the fully signed, notarized, stapled, and Gatekeeper-accepted candidate only with an audited reason scoped to `stable-1.2.22-only`
- **AND** it still requires packaged verification, immutable publication, CDN byte verification, controlled cache metadata, promotion locking, refresh, public read-back, and serialized Den exposure
- **AND** it rejects the exception for Windows, x64, Alpha, every other version, and every other channel
- **AND** this one-time exception SHALL NOT bypass Developer ID identity, Team identity, bundle identity, hardened runtime, packaged runtime-contract verification, complete ZIP/DMG/blockmap inventory, or immutable non-overwrite publication

#### Scenario: Explicit 1.2.23 macOS ARM64 cache exception

- **WHEN** an operator authorizes exact stable macOS ARM64 `1.2.23` without mutable-channel Cache-Control management, CDN refresh, or public Stable-manifest convergence validation
- **THEN** tooling writes and verifies the channel object under the promotion lock with an audited reason scoped to `stable-1.2.23-only`
- **AND** it still requires immutable object verification, signed/notarized package verification, channel-object Qiniu metadata verification, and serialized Den exposure
- **AND** it rejects the exception for Windows, x64, Alpha, every other version, and every other channel
- **AND** exact stable macOS arm64 `1.2.23` MAY use separately audited one-time exceptions for the local real-client upgrade canary and mutable Stable channel cache convergence; the cache exception SHALL bypass only mutable-channel Cache-Control management, CDN refresh, and public Stable-manifest convergence validation

#### Scenario: Explicit 1.2.24 macOS ARM64 release exceptions

- **WHEN** an operator authorizes exact stable macOS ARM64 `1.2.24` without a local real-client upgrade canary and without forcing cached Stable-manifest convergence
- **THEN** tooling requires separate audited reasons scoped to `stable-1.2.24-only` and still verifies signed and notarized packages, immutable CDN bytes, the locked Stable object write, and its Qiniu metadata
- **AND** it rejects these exceptions for Windows, x64, Alpha, any other version, or any other channel
- **AND** exact stable macOS arm64 `1.2.24` MAY independently use the same one-time pre-canary and cache-convergence exceptions; neither version's exceptions SHALL bypass Developer ID identity, Team identity, bundle identity, hardened runtime, successful Apple notarization, stapling, Gatekeeper acceptance, packaged runtime-contract verification, complete ZIP/DMG/blockmap inventory, immutable non-overwrite publication, immutable Qiniu/CDN byte verification, promotion locking, the Stable object write, Qiniu metadata verification of that object, or serialized Den exposure

#### Scenario: Explicit 1.2.26 macOS ARM64 release exceptions

- **WHEN** a user separately authorizes exact stable macOS ARM64 `1.2.26` without a local real-client upgrade canary and without forced mutable Stable cache expiry, CDN refresh, or public convergence validation
- **THEN** tooling MAY omit only those two gates and SHALL record separate audited pre-canary and cache reasons scoped to `stable-1.2.26-only`
- **AND** it SHALL still require Developer ID and Team identity, bundle identity, hardened runtime, accepted app and DMG notarization, staples, Gatekeeper, complete packaged verification, immutable non-overwrite publication and Qiniu/CDN byte verification, promotion locking and prior-digest race checks, Stable object write and Qiniu metadata verification, and serialized Den exposure
- **AND** it SHALL reject a notarization exception, a present failed or mismatched canary, or either exception for Windows, x64, Alpha, another version, or another channel

#### Scenario: Explicit 1.2.27 macOS ARM64 metadata-only and pre-canary exceptions

- **WHEN** the user authorizes exact stable macOS ARM64 `1.2.27` without a local real-client upgrade canary or Qiniu mutable-channel Cache-Control metadata verification
- **THEN** tooling SHALL require separate audited reasons scoped to `stable-1.2.27-only` and SHALL skip only those two gates, not use the older cache exception
- **AND** it SHALL retain Developer ID/Team identity, bundle identity, hardened runtime, app and DMG notarization, staples, Gatekeeper, packaged verification, immutable non-overwrite publication and Qiniu/CDN byte verification, promotion locking, prior-digest race checks, Stable object size/ETag verification, CDN refresh, and exact public Stable digest/size read-back before recording verified promotion
- **AND** failed refresh, public read-back, or durable evidence SHALL retain the lock for audited recovery; a present failed or mismatched canary SHALL be rejected
- **AND** tooling SHALL reject notarization and cache-convergence exceptions for `1.2.27`, and SHALL reject the metadata-only or pre-canary exceptions for Windows, x64, Alpha, any other version, or any other channel
- **AND** skipping Cache-Control metadata verification risks an inherited long-lived public cache header and stale clients even if the observed public read-back matches; missing real-client canary leaves update installation behavior unproven

#### Scenario: Explicit 1.2.28 macOS ARM64 metadata-only and pre-canary exceptions

- **WHEN** the operator separately authorizes exact stable macOS ARM64 `1.2.28` without a real-client upgrade canary and without Qiniu mutable Stable Cache-Control metadata verification
- **THEN** tooling SHALL require separate audited reasons scoped to `stable-1.2.28-only` and skip only those two gates, not CDN refresh or public digest/size read-back
- **AND** it SHALL retain signing, app and DMG notarization, staples, Gatekeeper, packaged verification, immutable non-overwrite Qiniu/CDN verification, promotion locking, prior-digest race checks, Stable object size/ETag verification, CDN refresh, and exact public Stable digest/size read-back before recording verified promotion
- **AND** failed refresh, public read-back, or durable evidence SHALL retain the lock; a present failed or mismatched canary SHALL be rejected
- **AND** it SHALL reject notarization and cache-convergence exceptions for `1.2.28`, and reject metadata-only or pre-canary exceptions for Windows, x64, Alpha, other versions, or other channels
- **AND** skipping metadata verification risks stale clients under inherited long-lived cache headers despite an observed read-back; missing a real-client canary leaves installation unproven

#### Scenario: Explicit 1.2.29 macOS ARM64 metadata-only and pre-canary exceptions

- **WHEN** the operator separately authorizes exact stable macOS ARM64 `1.2.29` without a real-client upgrade canary and without Qiniu mutable Stable Cache-Control metadata change/verification
- **THEN** tooling SHALL require separate audited reasons scoped to `stable-1.2.29-only` and skip only those two gates, not CDN refresh or exact public Stable digest/size read-back
- **AND** it SHALL retain Developer ID/Team and bundle identity, hardened runtime, app and outer-DMG notarization, staples, Gatekeeper, complete ZIP/DMG/blockmap/package verification, immutable non-overwrite Qiniu/CDN integrity checks, promotion locking, prior-digest race checks, and Stable object size/ETag verification
- **AND** failed refresh, public read-back, or durable evidence SHALL retain the lock; a present failed or mismatched canary SHALL be rejected
- **AND** it SHALL reject notarization and older cache-convergence exceptions for `1.2.29`, and reject either new allowance for Windows, x64/mixed/universal architectures, Alpha, other channels, or later versions without separate exact-version authorization; previous exact-version authorizations remain unchanged
- **AND** after verified Stable promotion, Den exposure SHALL be configuration-only in China first and overseas second with independent backups and health, inventory, effective allowlist, and unchanged binary verification; Windows and the public website SHALL remain unchanged
- **AND** operational tasks SHALL remain pending until the corresponding authorized build, publication, promotion, and Den verification have actually completed
- **AND** inherited long-lived cache headers can leave clients stale despite observed read-back; omitted real-client canary leaves installation/relaunch and retained state unproven

#### Scenario: Explicit 1.2.30 macOS ARM64 metadata-only and pre-canary exceptions

- **WHEN** the operator separately authorizes exact stable macOS ARM64 `1.2.30` without a real-client upgrade canary and without Qiniu mutable Stable Cache-Control metadata change/verification
- **THEN** tooling SHALL require separate audited reasons scoped to `stable-1.2.30-only` and skip only those two gates, not CDN refresh or exact public Stable digest/size read-back
- **AND** it SHALL retain Developer ID/Team and bundle identity, hardened runtime, separate accepted app and outer-DMG notarization receipts, staples, Gatekeeper, complete ZIP/DMG/blockmap/package verification, immutable non-overwrite Qiniu/CDN integrity checks, promotion locking, prior-digest race checks, and Stable object size/ETag verification
- **AND** failed refresh, public read-back, or durable evidence SHALL retain the lock; a present failed or mismatched canary SHALL be rejected
- **AND** it SHALL reject notarization and older cache-convergence exceptions for `1.2.30`, and reject either new allowance for Windows, x64/mixed/universal architectures, Alpha, other channels, or `1.2.31` under this authorization; previous exact-version authorizations remain unchanged
- **AND** after verified Stable promotion, Den exposure SHALL be configuration-only in China first and overseas second with independent backups and health, inventory, effective allowlist, and unchanged binary verification; Windows and the public website SHALL remain unchanged
- **AND** code/docs preparation SHALL synchronize App, Desktop, and embedded Server to `1.2.30` without changing dependency lockfiles or historical evidence; authorized commit/push dev, merge/push main, build, publication, promotion, and Den tasks SHALL remain pending until actually executed and verified
- **AND** inherited long-lived cache headers can leave clients stale despite observed read-back; omitted real-client canary leaves installation/relaunch and retained state unproven

#### Scenario: Exact 1.2.32 macOS ARM64 pre-canary and metadata-only tooling authorization

- **WHEN** the operator authorizes implementing and locally verifying exact stable macOS ARM64 `1.2.32` without a real-client upgrade canary or Qiniu mutable Stable Cache-Control metadata change/verification
- **THEN** tooling SHALL require independent audited `--pre-canary-exception-reason` and `--metadata-exception-reason` values of at least 20 trimmed characters each, recording each used exception with exact scope `stable-1.2.32-only` in durable promotion evidence
- **AND** without each explicit reason its corresponding normal gate SHALL remain required; a present failed or mismatched canary SHALL always be rejected
- **AND** only the real-client canary and Cache-Control metadata preflight, mutation, and validation MAY be omitted; notarization and older broader cache-convergence exceptions SHALL be rejected
- **AND** Developer ID/Team/bundle identity, hardened runtime, accepted app and outer-DMG notarization receipts, staples, Gatekeeper, complete package verification, immutable non-overwrite Qiniu/CDN integrity, scheduler serialization by channel/platform with `cancel-in-progress: false`, lock ownership, prior-digest/race checks, channel size/ETag, CDN refresh and exact public SHA-256/Content-Length/byte-length read-back SHALL remain required
- **AND** post-mutation refresh, public read-back, or durable-evidence failures SHALL retain the lock for audited recovery
- **AND** Windows, x64/mixed/universal architectures, Alpha, other channels and future `1.2.33` SHALL reject these exceptions; prior `1.2.31` and earlier exact-version rules SHALL remain unchanged, and their historical exclusions of `1.2.32` SHALL NOT override this separate grant
- **AND** this tooling-only work SHALL NOT change tasks or version files, commit/push, package, publish, promote, change Den, or perform production operations; real canary generation or fabricated operational evidence SHALL NOT occur
- **AND** installation/relaunch, retained state and fleet-wide cache convergence SHALL NOT be reported as verified

#### Scenario: Latest explicit 1.2.31 macOS ARM64 pre-canary and metadata-only continuation

- **WHEN** the operator explicitly authorizes completing stable macOS ARM64 `1.2.31` while skipping the real-client upgrade canary and Qiniu mutable Stable Cache-Control metadata mutation/validation
- **THEN** tooling SHALL require separate audited reasons of at least 20 characters, independently scoped to `stable-1.2.31-only`, and record both exceptions in durable promotion evidence
- **AND** it SHALL preserve Developer ID/Team/bundle identity, hardened runtime, accepted App and outer-DMG notarization receipts, staples, Gatekeeper, full package verification, immutable non-overwrite Qiniu/CDN integrity, serialized workflow, lock ownership and approved predecessor checks, channel size/ETag, CDN refresh and exact public Stable digest/size read-back
- **AND** failed/mismatched canaries, notarization or broader cache exceptions, Windows, other architectures/channels and future `1.2.32` SHALL remain rejected; installation/relaunch and retained state SHALL NOT be reported as verified
- **AND** verified Stable promotion SHALL precede configuration-only China Den then overseas Den changes, preserving existing inventory/policy and verifying each environment independently

#### Scenario: Earlier 1.2.31 macOS ARM64 cache metadata only exception with required real canary

- **WHEN** the operator requires a real local upgrade canary and separately authorizes exact stable macOS ARM64 `1.2.31` without Qiniu mutable Stable Cache-Control metadata mutation/validation
- **THEN** tooling SHALL require a separate audited metadata reason of at least 20 characters scoped to `stable-1.2.31-only` and skip only Cache-Control metadata preflight, mutation, and validation
- **AND** promotion SHALL require a passed machine-generated real lower-version macOS ARM64 upgrade canary matching the exact target version, architecture, immutable feed and manifest digest, including discovery, download, install, restart, installed version, and retained user data, workspace access, and permissions; missing, failed, or mismatched canary evidence SHALL be rejected
- **AND** it SHALL reject pre-canary, notarization, and older broader cache-convergence exceptions for `1.2.31`; no prior release exception SHALL waive its real canary or notarization
- **AND** it SHALL retain Developer ID/Team and bundle identity, hardened runtime, separate accepted app/outer-DMG notarization receipts, staples, Gatekeeper, complete package verification, immutable non-overwrite Qiniu/CDN integrity checks, promotion locking, prior-digest race checks, and channel object size/ETag verification
- **AND** CDN refresh and exact public Stable digest/size read-back SHALL remain mandatory; failed refresh, public read-back, or durable evidence persistence SHALL retain the lock for audited recovery
- **AND** the metadata-only exception SHALL be rejected for Windows, x64/mixed/universal architectures, Alpha, other channels, and future `1.2.32`; previous exact-version authorizations SHALL remain unchanged
- **AND** inherited long-lived cache headers may leave clients stale despite observed read-back; the exception SHALL NOT imply general CDN convergence or authorize version changes, commits, merges, packaging, publication, promotion, or Den changes during tooling-only preparation

### Requirement: Channel manifests have controlled cache behavior
Mutable stable/alpha manifests SHALL use short-lived or revalidation-required caching, while immutable version objects SHALL use long-lived immutable caching.

#### Scenario: Version object caching
- **WHEN** a versioned artifact or version manifest is served
- **THEN** it may be cached long-term as immutable content

#### Scenario: Channel promotion
- **WHEN** stable or alpha manifest content changes
- **THEN** the object is updated only after all gates pass
- **AND** while holding the promotion lock, its cache metadata is conditionally set to `no-cache, no-store, must-revalidate` against the post-upload hash, size, and `putTime`
- **AND** the object bytes and resulting `cacheControl` are verified before refresh
- **AND** the CDN cache is refreshed or purged and the public response is read back until the new content is observed
- **AND** an indeterminate overwrite or failed metadata, read-back, or durable-evidence step retains the lock for audited recovery

### Requirement: Den version metadata is announced after publication
Den SHALL NOT advertise a desktop version as published/latest before its Qiniu version feed is complete and a real client canary has installed it.

#### Scenario: Candidate is not yet promoted
- **WHEN** Qiniu artifacts exist but version-feed canary or stable promotion has not completed
- **THEN** Den published/latest metadata remains unchanged

The explicitly audited stable `1.2.16` live-upgrade exception MAY reverse the canary and announcement order only so an installed `1.2.15` client can exercise the normal Den-selected UI path. This exception is not reusable for another version.

#### Scenario: Stable promotion succeeds
- **WHEN** the stable manifest is publicly verified and canary installation succeeds
- **THEN** the existing Den administration path may add the version to published inventory and advance latest version
- **AND** organization allowlists are changed only by an explicitly authorized policy action

### Requirement: Desktop updater publication is Qiniu-only
The first Qiniu-enabled release and every subsequent desktop updater release SHALL publish updater artifacts and manifests only through Qiniu.

#### Scenario: Stable 1.2.15 release
- **WHEN** `1.2.15` passes Qiniu version-feed canary validation and stable promotion gates
- **THEN** its updater artifacts and manifests are available from Qiniu
- **AND** no GitHub desktop updater assets or manifest are published

#### Scenario: Future stable or Alpha release
- **WHEN** a later stable or Alpha desktop release is published
- **THEN** its update discovery and payload delivery use Qiniu only

### Requirement: Release tooling is safe to operate repeatedly
The publication workflow SHALL support dry-run, resume, and verification-only modes without making secrets or partial promotion implicit.

#### Scenario: Dry run
- **WHEN** an operator requests dry-run
- **THEN** the workflow validates inputs and prints planned keys/actions without uploading, promoting, or updating Den

#### Scenario: Resume after partial immutable upload
- **WHEN** a prior attempt uploaded some matching immutable objects but did not promote a channel
- **THEN** verification-only/resume can confirm exact matches and continue safely
- **AND** any mismatch fails instead of overwriting the object

### Requirement: A Windows release contains both signed architectures
A rollout-eligible Windows version SHALL publish Authenticode-signed x64 and arm64 NSIS EXEs, post-signing blockmaps, and one shared immutable `latest.yml`. The two installer pairs SHALL use architecture-specific immutable paths under `jugglework/releases/v<version>/windows/<arch>/`, while the manifest SHALL use `jugglework/releases/v<version>/windows/latest.yml`.

#### Scenario: Complete Windows release is assembled
- **WHEN** a Windows version is prepared for publication
- **THEN** it contains exactly one signed x64 EXE and its post-signing blockmap
- **AND** it contains exactly one signed arm64 EXE and its post-signing blockmap
- **AND** its shared manifest declares the same version and lists both architectures using absolute HTTPS URLs under the immutable version directory
- **AND** every manifest size and SHA-512 value matches the final signed EXE

#### Scenario: One architecture is absent or invalid
- **WHEN** either architecture is missing, unsigned, signed by a different publisher, or fails local verification
- **THEN** the shared Windows manifest is not published
- **AND** the stable Windows channel is not promoted

#### Scenario: ARM64 NSIS can silently skip incompatible compressed files
- **WHEN** preparing a Windows ARM64 NSIS artifact from 1.2.45 onward
- **THEN** the build SHALL select a compression filter supported by the bundled NSIS decoder and reject an installer whose actual embedded payload uses incompatible methods or lacks critical files
- **AND** verification SHALL inspect the embedded application's PE machine (`0xAA64`), not the installer bootstrapper, and bind the result to the SHA-256 of the final signed EXE before publication
- **AND** a successful installer exit code, registration entry, or extraction by a newer 7-Zip MUST NOT substitute for the native ARM64 installation and launch checks in release acceptance

### Requirement: Promotion continuation provides read-only staged diagnostics
The historical macOS continuation SHALL provide read-only `--verify-only` CLI and default-false `verification_only` workflow modes requiring `promote=false`. It SHALL preserve candidate, package trust and immutable/CDN gates and return before promotion without lock access, remote writes or CDN refresh. It SHALL reject attempts to promote through the legacy route. Historical exception and promotion evidence remains valid only within its recorded scope.

#### Scenario: Exact macOS ARM64 1.2.33 continuation
- **WHEN** a trusted dev promotion-only dispatch selects version 1.2.33
- **THEN** only the committed apps/desktop/release-records/1.2.33-candidate.json is accepted, bound to its exact source ancestry, receipts, runtime versions and immutable bytes
- **AND** independent audited stable-1.2.33-only reasons may omit the real-client upgrade canary and mutable Cache-Control metadata change/verification, without omitting signatures, notarization, immutable full-byte verification, lock ownership, predecessor digest, CDN refresh or exact public read-back
- **AND** a supplied failed/mismatched canary, alpha, Intel and future 1.2.34 do not inherit these exceptions

#### Scenario: Hosted verification-only dispatch
- **WHEN** a trusted dev dispatch supplies promotion-only, verification_only=true and promote=false for an approved exact candidate
- **THEN** all five immutable objects are downloaded and verified, the manifest is validated, ZIP and DMG package gates run, and fresh Qiniu metadata/public CDN checks pass before verification succeeds
- **AND** exact candidate/version/source ancestry/committed-content checks remain required; verification returns before calling promotion and MUST NOT inspect, acquire, recover or delete a promotion lock, write remote objects or metadata, or refresh CDN
- **AND** a held promotion lock or changed mutable predecessor is neither accessed nor changed
- **AND** build jobs cannot run with verification_only=true, and mismatched CLI/input boolean pairs fail closed

#### Scenario: A continuation verification gate fails
- **WHEN** a download, manifest, package helper or fresh CDN gate fails
- **THEN** local evidence retains bounded before/after checkpoints identifying each download and each container's metadata, signature, architecture, Toon/media, updater, Apple trust and runtime-version checks plus outer DMG trust
- **AND** it persists failed status and the first exact safe stage/category even if subsequent container cleanup runs
- **AND** failure diagnostics contain only fixed allowlisted stages/categories, error names/codes, bounded numeric HTTP status or subprocess exit code and fixed binary/flag descriptors when available
- **AND** a fresh-CDN failure identifies only a fixed object type (`zip`, `dmg`, either blockmap or `manifest`), operation phase (`stat`, `head`, `metadata_get`, `range` or `full`) and producer-owned fixed check identifier, retaining transport cause codes without copying raw error properties
- **AND** no raw exception message, cause, stack, output, path, credentials or dynamic argv is emitted or stored as failure diagnostics; subprocess capture and execution are bounded

### Requirement: Windows blockmaps and manifests describe post-signing bytes
The publication workflow MUST Authenticode-sign each Windows EXE before generating the publishable blockmap and SHALL generate the shared manifest only after both signatures and post-signing blockmaps pass verification. Pre-signing blockmaps, checksums, sizes, and manifests MUST NOT be published.

#### Scenario: Signing changes an installer
- **WHEN** Authenticode signing completes for an x64 or arm64 EXE
- **THEN** the workflow discards any blockmap and metadata derived from the unsigned EXE
- **AND** it rebuilds the architecture's blockmap from the signed EXE
- **AND** it computes the manifest size and SHA-512 from that same signed EXE

#### Scenario: Pre-signing metadata is supplied for upload
- **WHEN** an installer hash, size, blockmap, or manifest was produced before the final signature
- **THEN** publication fails before any immutable upload or channel promotion

### Requirement: Windows signatures have an approved publisher and timestamp
Every rollout-eligible Windows EXE SHALL carry a valid SHA-256 Authenticode signature whose certificate subject matches the release-configured `publisherName` allowlist and the installed application's expected publisher. Its certificate chain SHALL validate under Windows trust policy, and the signature SHALL carry a valid trusted RFC 3161 timestamp made while the signing certificate was valid. The x64 and arm64 EXEs SHALL resolve to the same approved publisher identity.

#### Scenario: Authenticode trust passes
- **WHEN** both signed EXEs are verified before immutable upload
- **THEN** their publisher subjects match the configured allowlist and each other
- **AND** their signature digests, certificate chains, and RFC 3161 timestamps validate
- **AND** evidence records subject, issuer, serial number, SHA-256 thumbprint, certificate validity, digest algorithm, timestamp authority, and timestamp time without recording credentials

#### Scenario: Signature or timestamp trust fails
- **WHEN** either EXE is unsigned, has an unapproved publisher, has an invalid chain or digest, lacks a trusted timestamp, or was timestamped outside the certificate validity period
- **THEN** the version remains an unpromotable candidate
- **AND** no Windows immutable manifest, stable pointer, or Den metadata is changed

### Requirement: Windows uses one shared immutable and channel manifest
The Windows x64 and arm64 inventory SHALL be merged deterministically into one immutable `v<version>/windows/latest.yml`. Its `files` array SHALL be authoritative. Stable promotion SHALL publish those exact verified bytes as `stable/windows/latest.yml`.

#### Scenario: Shared manifest is finalized
- **WHEN** both final signed installers and blockmaps have passed verification
- **THEN** one deterministic manifest lists exactly one immutable x64 installer URL and one immutable arm64 installer URL
- **AND** each `files` entry carries the matching final signed EXE size and SHA-512
- **AND** the manifest contains no top-level `path` or `sha512`
- **AND** it MUST NOT contain architecture-selector fields that bias the shared bytes toward one architecture
- **AND** duplicate architecture entries, mutable artifact URLs, cross-version URLs, relative URLs, and inconsistent versions are rejected

#### Scenario: Stable pointer is promoted
- **WHEN** all Windows promotion gates pass
- **THEN** `stable/windows/latest.yml` is replaced with bytes whose digest exactly matches the verified immutable version manifest
- **AND** promotion MUST NOT independently regenerate, filter, or partially update the channel manifest
- **AND** the mutable manifest receives revalidation-required caching, CDN refresh, and public digest read-back

### Requirement: Promotion locks are independent by platform and channel
Each mutable desktop channel manifest SHALL have its own cooperative non-overwrite promotion lock. A participating publisher SHALL verify its uploaded lock and optimistically recheck ownership and the expected previous channel digest immediately before replacement. This protocol MUST NOT be represented as a Qiniu/provider atomic compare-and-swap guarantee.

#### Scenario: Windows and macOS promotions overlap
- **WHEN** a publisher holds the `stable/windows` lock and another publisher promotes `stable/mac`
- **THEN** the independent macOS promotion may proceed
- **AND** `stable/windows`, `stable/mac`, and `alpha/mac` SHALL use independent lock keys
- **AND** no second publisher may modify `stable/windows/latest.yml` until the Windows lock is released or explicitly recovered

#### Scenario: Competing Windows promotion
- **WHEN** another cooperating publisher owns the `stable/windows` lock
- **THEN** the contender fails before changing cache metadata or channel bytes
- **AND** one `stable/windows` lock SHALL serialize the complete shared x64/arm64 pointer update through CDN read-back
- **AND** the lock evidence identifies the expected prior digest, candidate digest, owner, and acquisition time

#### Scenario: Lock ownership or channel digest changes
- **WHEN** the lock size/ETag no longer identifies the publisher's lock or the current channel digest differs from the digest observed at acquisition
- **THEN** promotion fails before channel replacement
- **AND** the workflow does not claim that the provider supplied atomic CAS

### Requirement: Windows stable promotion requires native dual-architecture canaries by default
Stable Windows promotion SHALL require successful targeted-feed canaries on one physical x64 Windows machine and one physical arm64 Windows machine, except for the explicit absent-canary exception below. Both canaries SHALL install from the exact shared immutable manifest proposed for stable; CI checks, virtual machines, emulation, and cross-architecture execution SHALL NOT substitute for either native canary.

#### Scenario: Both physical canaries pass
- **WHEN** supported lower signed versions on physical x64 and arm64 machines check the immutable target feed
- **THEN** each client selects only its native signed EXE, downloads it, explicitly installs and restarts, and reports the intended higher version
- **AND** each result verifies Authenticode publisher identity, manifest digest, user data, workspace authorization, and required application behavior
- **AND** the release may proceed to stable Windows promotion

#### Scenario: Canary evidence is absent without a waiver, or present but invalid
- **WHEN** the aggregate is absent without an applicable exception, or a supplied aggregate is incomplete, failed or mismatched
- **THEN** `stable/windows/latest.yml` and Den metadata remain unchanged

#### Scenario: Operator explicitly waives an absent Windows Stable canary
- **WHEN** the operator invokes local `promote-channel` for Windows Stable `1.2.46` or later with both architectures, an entirely absent aggregate canary, and `--pre-canary-exception-reason` of at least 20 trimmed characters
- **THEN** the CLI SHALL waive only the canary gate and persist `workflow.promotion.preCanaryException` with version-specific scope `stable-windows-<version>-only` and the trimmed reason, validating the record again after reading it from disk before unlocking
- **AND** a supplied passing canary SHALL be validated and no waiver recorded; failed, incomplete or mismatched evidence SHALL NOT be bypassed
- **AND** signed local verification, immutable verification, approved predecessor verification or exact `1.2.46` bootstrap with all absence and insert-only safeguards, lock ownership, mutable cache metadata, CDN refresh and exact public read-back SHALL remain mandatory

### Requirement: Windows rollout orders stable promotion before Den announcement
Windows rollout SHALL complete immutable publication, CDN verification, the applicable canary gate, stable promotion, cache refresh, and public stable-manifest digest read-back before Den advertises the version. Den updates SHALL be applied and read back in China first and overseas second. Organization allowlists SHALL remain separate explicitly authorized policy actions.

#### Scenario: Stable promotion and Den announcement succeed
- **WHEN** both canaries pass or the explicit absent-canary exception applies, and the `stable/windows` lock is acquired with the applicable predecessor or bootstrap checks
- **THEN** the workflow promotes and publicly verifies `stable/windows/latest.yml` before changing Den
- **AND** it updates and verifies China Den before overseas Den
- **AND** the evidence records each completed boundary in order

#### Scenario: Den update fails after stable promotion
- **WHEN** the stable manifest is publicly verified but a Den update or read-back fails
- **THEN** the stable pointer is not moved backwards
- **AND** rollout pauses until Den metadata is safely repaired or a higher patch is released

### Requirement: The unsigned Windows 1.2.17 candidate remains immutable history
The existing unsigned Windows ARM64 `1.2.17` EXE, blockmap, and immutable version manifest SHALL remain historical candidate evidence. They MUST NOT be overwritten, re-signed in place, completed under the same version, or promoted to `stable/windows/latest.yml`. The first formal signed dual-architecture Windows rollout SHALL use a version greater than `1.2.17`.

#### Scenario: Operator attempts to repair 1.2.17 in place
- **WHEN** publication targets any existing Windows `v1.2.17` key with replacement signed bytes or a merged manifest
- **THEN** immutable preflight rejects the operation without overwrite
- **AND** stable and Den metadata remain unchanged

#### Scenario: Formal Windows rollout is prepared
- **WHEN** a production Windows release is selected for the dual-architecture workflow
- **THEN** its version is greater than `1.2.17`
- **AND** the `1.2.17` unsigned candidate remains recorded as unpromoted evidence
