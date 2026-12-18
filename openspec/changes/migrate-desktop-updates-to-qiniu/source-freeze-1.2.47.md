# Stable 1.2.47 local source freeze (macOS arm64)

- Source: `origin/dev` at `0be60170d84778b9def61d7ec7219ced27fd1902`.
- Expected `origin/main`: `580dc0bdcd11203e14a1610c87202f9689368001`, an ancestor of the source. The local candidate can be a fast-forward target; this record does not update `main`.
- Synchronize the App, Desktop and embedded Server package versions to `1.2.47`. Build from the resulting commit in an isolated worktree.
- The standing Stable macOS arm64 policy covers only real upgrade canaries and mutable Qiniu manifest Cache-Control mutation/required-value validation. No version-specific trust exception is assumed.
- Build evidence must record the candidate commit, signed/notarized packages and both final blockmaps. Distribution and scheduler gates are audited separately. This source record does not claim any verification, publication, or Den changes.
