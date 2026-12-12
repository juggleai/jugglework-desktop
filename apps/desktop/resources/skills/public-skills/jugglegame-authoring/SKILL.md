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
5. `jugglegame_playtest` after any change that affects what a player sees or does; add
   `jugglegame_simulate` when the project ships `logic.js`, and `jugglegame_capture_cover` once the
   frame is worth showing.
6. `jugglegame_export` when the person wants a deliverable; report the path, file count and size it
   returns, and nothing about what happened to the file afterwards.
7. `jugglegame_set_status` to `ready` only after validation passes for the current revision and the
   playtest for that revision did not fail.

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

Three tools observe the game, and they answer three different questions:

- `jugglegame_playtest` — does the page render and respond? Give it input steps
  (`{type:"key",key:"Space"}`, `{type:"mouse",x,y}`, `{type:"wait",ms:400}`) and it reports the
  self-tests, screenshots, failures and warnings for one revision.
- `jugglegame_simulate` — do the rules terminate, and who wins by `tick`? Needs `logic.js`; a
  project without one is refused with `GAME_LOGIC_UNAVAILABLE`, so playtest that instead. A pass
  here is rules evidence only, never a claim about pixels or input.
- `jugglegame_capture_cover` — is there something worth showing? 16:9 landscape or 9:16 portrait,
  refused when the frame is a flat colour or still loading.

Report them as three results, never as one "the game works". A passing simulation plus a failing
playtest means the rules are sound and the build is not.

## Shipping it

`jugglegame_export` writes three kinds of artifact and they are not interchangeable:

- `runtime` + `zip` — the package a player can open over a local static server. Licences travel with
  it; the card and the design notes do not.
- `runtime` + `playable` — one self-contained HTML for an ad slot, capped at 5 MiB. A CDN reference,
  a media tag or a module import makes it fail rather than ship something half-working.
- `artifact` `backup` — the card and design files, for migrating or continuing later. It is not a
  release, and saying so is part of reporting it.

A blocked export names the file and the reason and leaves no file behind. Fix the cause instead of
retrying, and never describe an artifact as having reached a platform, a store or an audience.

## Reporting back

State what changed, which files, and the revision you ended on. If the project has edits made
outside the workshop, say so instead of exporting over them.
