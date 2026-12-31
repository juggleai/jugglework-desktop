# 1.2.46 macOS ARM64 Stable: local source preparation

- Source baseline: `origin/dev` at `95216755bab6c4a705edeab6fbd9fb382e00c193`; observed `origin/main` at `d293593f9133edf2b022b245506f162e4e27e576`. Synchronize App, Desktop and embedded Server to `1.2.46`.
- This version increment changes no release contract. Leave existing acceptance and publication tasks open. Record machine results separately from source preparation; a source commit does not establish package verification, distribution approval or publication.
- Use a clean detached commit on native macOS ARM64 and follow the local package, Toon Factory, media and final-manifest gates. The Stable ARM64 standing policy applies only to the lower-version client canary and mutable Cache-Control mutation/required-value validation. Bind that policy to the actual final manifest digest when available; installation, relaunch and cache convergence are not established by the skips.
