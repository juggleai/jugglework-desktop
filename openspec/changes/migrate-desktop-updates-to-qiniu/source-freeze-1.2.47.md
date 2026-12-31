# Stable 1.2.47 local source freeze (macOS arm64)

- Source: `origin/dev` at `0be60170d84778b9def61d7ec7219ced27fd1902`.
- Expected `origin/main`: `580dc0bdcd11203e14a1610c87202f9689368001`, an ancestor of the source. The local candidate can be a fast-forward target; this record does not update `main`.
- Synchronize the App, Desktop and embedded Server package versions to `1.2.47`. Build from the resulting commit in an isolated worktree.
- The standing Stable macOS arm64 policy covers only real upgrade canaries and mutable Qiniu manifest Cache-Control mutation/required-value validation. No version-specific trust exception is assumed.
- Build evidence must record the candidate commit, signed/notarized packages and both final blockmaps. Distribution and scheduler gates are audited separately. This source record does not claim any verification, publication, or Den changes.

## Source-only follow-up

- The continuation preflight test now exercises verification-only and write modes separately, including refusal to promote `1.2.47`. The workflow and its exact `1.2.46` write restriction are unchanged.
- Repair baseline source checks and JuggleGame tests without changing distribution scope. Reject drive-qualified project paths on every host and preserve the initializer's non-destructive legacy-directory check.
- Existing signed artifacts belong to the earlier source commit. Rebuild and rerun the package trust and acceptance gates from the follow-up commit before using any candidate artifacts.

## Default game template scope

- Exclude only `arkanoid-blocks` from the built-in cloud library, including aggregate results, its pinned CDN fallback, restored catalogs, and direct pack and cover resolution. Keep the remaining templates, original signed envelopes, custom endpoints and existing projects unchanged. The desktop resource bundle still includes no preinstalled templates.
