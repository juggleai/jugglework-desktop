import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, existsSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/**
 * Export smoke: the artifact a person hands to someone else. What matters is that the bytes are
 * the artifact asked for, that the summary says what they are, and that a failure or a cancel
 * leaves neither a partial file nor a changed project.
 */

/** Names inside a zip, read from the local file headers. */
function zipNames(archive) {
  const bytes = Buffer.from(archive);
  const names = [];
  for (let offset = 0; offset + 30 <= bytes.length; offset++) {
    if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x03 || bytes[offset + 3] !== 0x04) continue;
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    names.push(bytes.slice(offset + 30, offset + 30 + length).toString());
    offset += 29 + length + extra;
  }
  return names;
}

async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL export smoke timed out"); app.exit(1); }, 240_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-export-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame export</title>");
  const runtime = createJuggleGameRuntime({
    getWindow: () => win,
    resolveWorkspace: async id => {
      if (id === "local") return dir;
      throw new Error("游戏工坊需要本地工作区");
    },
    moduleRoot: fileURLToPath(new URL("../resources/juggleGame/", import.meta.url)),
  });
  const out = path.join(dir, "out");
  mkdirSync(out, { recursive: true });
  const original = dialog.showSaveDialog;
  const saveTo = filePath => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); };
  try {
    const lease = randomUUID();
    await runtime.open("local", lease);
    const { project } = await runtime.act(lease, await legacyProject(dir, "tidebreaker"));
    const leftOverTemps = () => readdirSync(out).filter(name => name.startsWith(".jugglegame-"));

    // 1. A runtime package is a complete artifact with a summary that matches its bytes.
    const zipPath = path.join(out, "game.zip");
    saveTo(zipPath);
    const zipped = await runtime.act(lease, { kind: "export", id: project.id, revision: project.revision });
    assert.equal(zipped.exported, true);
    assert.equal(zipped.artifact, "runtime");
    assert.equal(zipped.format, "zip");
    assert.equal(zipped.revision, project.revision);
    assert.equal(zipped.path, zipPath);
    assert.ok(existsSync(zipPath), "the artifact must exist at the chosen path");
    assert.equal(statSync(zipPath).size, zipped.bytes, "the summary must report the real size");
    const names = zipNames(readFileSync(zipPath));
    assert.ok(names.includes("index.html"));
    assert.ok(names.includes("NOTICE.txt"), "provenance must travel with the package");
    assert.ok(!names.includes("game.json"), "a card is not a runtime file");
    assert.equal(zipped.revisionChanged, false);
    assert.ok(Array.isArray(zipped.issues));
    console.log("PASS a runtime package is written whole, with a summary that matches its bytes");

    // 2. A playable is one document, and it is the size the summary claims.
    const written = await runtime.act(lease, {
      kind: "write", id: project.id, revision: zipped.revision,
      files: [
        { name: "index.html", content: '<!doctype html><link rel="stylesheet" href="style.css"><canvas id="game"></canvas><script src="game.js"></script>' },
        { name: "style.css", content: "body{margin:0;background:#101820}" },
        { name: "game.js", content: "window.__omGame = { runSelfTests: () => ({ ready: true }) };" },
      ],
    });
    const playablePath = path.join(out, "game.html");
    saveTo(playablePath);
    const playable = await runtime.act(lease, { kind: "export", id: project.id, revision: written.project.revision, format: "playable" });
    assert.equal(playable.format, "playable");
    const single = readFileSync(playablePath, "utf8");
    assert.match(single, /<canvas id="game">/);
    assert.ok(!/src="game\.js"/.test(single), "the script must be inlined, not referenced");
    assert.ok(!/href="style\.css"/.test(single));
    assert.match(single, /<script>window\.__omGame/);
    assert.equal(Buffer.byteLength(single, "utf8"), playable.bytes);
    console.log("PASS a playable export is a single document with nothing left to fetch");

    // 3. A backup is a different artifact: it carries the card and says it is not a release.
    const backupPath = path.join(out, "project.zip");
    saveTo(backupPath);
    const backup = await runtime.act(lease, { kind: "export", id: project.id, revision: written.project.revision, artifact: "backup" });
    assert.equal(backup.artifact, "backup");
    const backupNames = zipNames(readFileSync(backupPath));
    assert.ok(backupNames.includes("game.json"));
    assert.ok(backupNames.includes("PROJECT-BACKUP.txt"));
    assert.ok(!backupNames.includes("NOTICE.txt"), "the two artifacts must not imply each other");
    console.log("PASS a backup carries the card and declares itself as one");

    // 4. Over the limit: no file, no temp, no change to the project.
    const big = await runtime.act(lease, {
      kind: "write", id: project.id, revision: written.project.revision,
      files: [
        { name: "index.html", content: '<canvas id="game"></canvas><img src="big.png">' },
        { name: "big.png", base64: Buffer.alloc(4 * 1024 * 1024, 7).toString("base64") },
      ],
    });
    const tooBigPath = path.join(out, "too-big.html");
    saveTo(tooBigPath);
    await assert.rejects(
      () => runtime.act(lease, { kind: "export", id: project.id, revision: big.project.revision, format: "playable" }),
      error => error.code === "GAME_EXPORT_BLOCKED" && /GAME_PLAYABLE_TOO_LARGE|上限/.test(String(error.message) + JSON.stringify(error.issues ?? "")),
    );
    assert.ok(!existsSync(tooBigPath), "a failed export must not leave the target behind");
    assert.deepEqual(leftOverTemps(), [], "a failed export must not leave a temporary file");
    const unchanged = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(unchanged.revision, big.project.revision, "exporting never modifies the project");
    console.log("PASS an oversized playable fails with no target, no temp file and no project change");

    // 7. An agent export never opens a dialog and lands inside the workspace.
    dialog.showSaveDialog = async () => { throw new Error("an agent export must not ask a person to pick a path"); };
    const automatic = await runtime.runIn("local", "export", { projectId: project.id, save: "workspace" });
    assert.equal(automatic.exported, true);
    assert.equal(automatic.artifact, "runtime");
    assert.ok(automatic.path.startsWith(path.join(dir, "JuggleGame", "exports", project.id)), automatic.path);
    assert.ok(existsSync(automatic.path), "the agent export must land where the summary says");
    assert.equal(statSync(automatic.path).size, automatic.bytes);
    console.log("PASS an agent export writes into the workspace and never asks for a path");

    // 5. Cancelling the dialog writes nothing at all.
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
    const cancelled = await runtime.act(lease, { kind: "export", id: project.id, revision: big.project.revision });
    assert.equal(cancelled.exported, false);
    assert.equal(cancelled.canceled, true);
    assert.deepEqual(readdirSync(out).filter(name => name.endsWith(".zip") || name.endsWith(".html")).sort(), ["game.html", "game.zip", "project.zip"]);
    console.log("PASS cancelling the save dialog writes nothing");

    // 6. An unwritable target fails without a stray temp file next to it.
    const blocked = await runtime.act(lease, {
      kind: "write", id: project.id, revision: big.project.revision,
      files: [{ name: "index.html", content: '<canvas id="game"></canvas><script src="missing.js"></script>' }],
    });
    const missingPath = path.join(out, "broken.zip");
    saveTo(missingPath);
    await assert.rejects(
      () => runtime.act(lease, { kind: "export", id: project.id, revision: blocked.project.revision }),
      error => error.code === "GAME_EXPORT_BLOCKED",
    );
    assert.ok(!existsSync(missingPath));
    const noDirectory = path.join(out, "nope", "game.zip");
    const fixed = await runtime.act(lease, {
      kind: "write", id: project.id, revision: blocked.project.revision,
      files: [{ name: "missing.js", content: "1" }],
    });
    saveTo(noDirectory);
    await assert.rejects(() => runtime.act(lease, { kind: "export", id: project.id, revision: fixed.project.revision }), /ENOENT|no such file/i);
    assert.ok(!existsSync(noDirectory));
    assert.deepEqual(leftOverTemps(), []);
    console.log("PASS a blocked or unwritable export leaves neither a target nor a temporary file");
  } finally {
    dialog.showSaveDialog = original;
    runtime.close();
    if (!win.isDestroyed()) win.destroy();
  }
}

run().then(() => app.exit(0), error => { console.error("FAIL", (error && error.stack) || error); app.exit(1); });
