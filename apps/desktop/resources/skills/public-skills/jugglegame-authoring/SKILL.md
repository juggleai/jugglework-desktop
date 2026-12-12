---
name: jugglegame-authoring
description: Change a game in this workspace's game workshop through the jugglegame_* tools, keeping it playable offline and letting the workshop own metadata.
---

# Game authoring in the workshop

The workshop owns a game project; you own its playable files. Work on the project bound to this
conversation and nothing else.

## The loop

0. `jugglegame_list_games` if you do not already know the project id; the card from
   `jugglegame_get_game` is the only source of the current revision.
1. `jugglegame_get_game` for the current revision and the last conclusions.
2. `jugglegame_read_file` for the files you intend to change.
3. `jugglegame_write_files` with `expectedRevision` set to that revision.
4. `jugglegame_validate` and fix every blocking issue.
5. `jugglegame_set_status` to `ready` only after validation passes for the current revision.

A stale revision returns `GAME_REVISION_CONFLICT`: re-read the card and reapply the change. Never
retry with a guessed revision.

## Rules the tools enforce

- `index.html` is the entry. Assets are referenced relatively and must exist in the project.
- Everything must run offline from the ZIP export: no CDN, no remote fonts, no analytics, no
  network requests.
- One file is at most 16 MiB, one write at most 8 MiB and 200 paths. Split large assets.
- `game.json`, `design/` and Markdown are workshop metadata. Change the title or brief through
  `jugglegame_update_meta`, never by writing those files.
- Paths are project-relative. Absolute paths, `..`, symlinks and metadata writes are rejected with
  `GAME_FILE_REJECTED`.

## Game shapes

- A plain browser game: canvases, sprites and your own `requestAnimationFrame` loop. This is the
  default and always works.
- A rules-driven game: when the project ships a `logic.js`, keep its exported entry signature and
  treat it as the single source of truth for outcomes. The workshop can simulate it without
  rendering, so logic and presentation must not disagree.

## Proving it works

Expose `window.__omGame.runSelfTests()`. It returns a named map of assertions, each a boolean or
`{ pass, detail }`, covering startup readiness, core input, one rule transition, win and restart,
and finite state (no `NaN`, no console errors). Automatic playtest runs it on the freshly loaded
page: a missing hook, a malformed result or a failing assertion fails that run by assertion name,
so an unnamed "looks fine" is not evidence. `getState()` and `sendAction()` keep their existing
shape.

## Reporting back

State what changed, which files, and the revision you ended on. If the project has edits made
outside the workshop, say so instead of exporting over them.
