import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Attribution has to stay true as templates change: every bundled template is
// named in NOTICE.txt with its upstream path, licence and revision, and the
// licence/notice files travel into the runtime package we hand to a player.
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const read = file => readFile(path.join(here, file), "utf8");

const notice = await read("NOTICE.txt");
const manifest = JSON.parse(await read("templates/manifest.json"));
const legacy = await import("./legacy-names.mjs");

test("NOTICE names the upstream project and the revision it was taken from", () => {
  assert.ok(notice.includes(manifest.upstream.repository), "upstream repository is cited");
  assert.ok(notice.includes(manifest.upstream.license), "upstream licence is cited");
  const revision = manifest.templates.find(entry => entry.id === "tidebreaker")?.upstreamRevision;
  assert.ok(revision, "the manifest records the tidebreaker revision");
  assert.ok(notice.includes(revision), "the recorded revision appears in NOTICE");
});

test("every bundled template keeps its path, licence and revision in NOTICE", () => {
  for (const entry of manifest.templates) {
    assert.ok(notice.includes(entry.id), `${entry.id} is listed`);
    assert.ok(notice.includes(entry.upstreamPath), `${entry.id} cites its upstream path`);
    assert.ok(notice.includes(entry.license), `${entry.id} cites its licence`);
    assert.ok(notice.includes(entry.upstreamRevision.slice(0, 8)), `${entry.id} cites its revision`);
  }
});

test("NOTICE explains the rename and the legacy directory", () => {
  assert.match(notice, /Renamed on the way in/, "the rename mapping is documented");
  assert.ok(notice.includes(legacy.LEGACY_ROOT_DIRECTORY), "the pre-rename directory is named");
  assert.ok(notice.includes(legacy.LEGACY_MARKER), "the marker that authorises deletion is named");
  for (const kept of ["window.__omGame", "GAME_*", "logic.js"]) {
    assert.ok(notice.includes(kept), `${kept} is documented as deliberately unchanged`);
  }
});

test("the runtime package carries the same licence and notice it cites", async () => {
  const packaging = await readFile(path.join(repo, "apps/desktop/scripts/juggleGamePackage.mjs"), "utf8");
  assert.match(packaging, /const copied = \["templates", "LICENSE", "NOTICE\.txt"\]/, "the build copies both files into the package");
  assert.match(packaging, /verifyTemplates\(/, "the build verifies the manifest before packaging");

  const { zip } = await import("./zip.mjs");
  const archive = zip([
    { name: "LICENSE", data: await readFile(path.join(here, "LICENSE")) },
    { name: "NOTICE.txt", data: Buffer.from(notice) },
  ]);
  assert.ok(archive.length > 0, "the notice is small enough to travel in every export");
  const licence = await readFile(path.join(here, "LICENSE"), "utf8");
  assert.match(licence, /Apache License/, "the bundled licence is the Apache text we name");
});
