import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { zipSync } from "fflate";

import { installBundledJuggleChatSkills, installBundledSkillCollection } from "./bundled-jugglechat-skills.mjs";
import { createWebCloneInstallation, prepareWebCloneInstallation, readInstalledWebClone } from "./web-clone-install.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "./desktopPluginCatalog.mjs";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";

test("Website Clone IPC reconciles under the mutation lock without using the guarded runtime accessor", async () => {
  const main = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
  for (const action of ["install", "uninstall"]) {
    const start = main.indexOf(`ipcMain.handle("jugglework:desktop-plugin:${action}"`);
    assert.notEqual(start, -1);
    const handler = main.slice(start, main.indexOf("\nipcMain.handle", start + 1));
    assert.match(handler, /mutateDownloadedPlugin\(id, async \(\) =>/);
    assert.match(handler, /await syncWebCloneSkill\(pluginRegistryOptions\(\)\)/);
  }
  assert.match(main, /async function syncWebCloneSkill\(options\) \{\s*let skill;\s*try \{ skill = await readInstalledWebClone\(options\); \}/);
  assert.match(main, /function installedPluginOptions\(\) \{\s*if \(pluginMutation\) throw new Error\("DESKTOP_PLUGIN_BUSY"\)/);
});

test("Website Clone is opt-in, migrates legacy copies and preserves user edits", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "web-clone-skill-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const collection = path.join(root, "legacy");
  const skills = path.join(root, "skills");
  const plugin = createWebCloneInstallation(skills);
  const source = await readFile(new URL("../plugins/web-clone/SKILL.md", import.meta.url));
  const { privateKey: key, publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
  const target = "darwin-arm64";
  const expected = { publisher: "jugglework", id: "web-clone", version: "1.0.0", target };
  const release = createSignedDesktopPluginRelease({ archive: Buffer.from(zipSync({ "SKILL.md": source })), expected, key, trustedPublicKey });
  const registry = createDesktopPluginRegistry(path.join(root, "registry"), { prepareInstallation: prepareWebCloneInstallation });
  const options = { registry, target, trustedPublicKey };
  const base = `${OFFICIAL_DESKTOP_PLUGIN_CDN}/desktop-plugins/v1/jugglework/web-clone/1.0.0/${target}`;
  const entry = { id: "web-clone", version: "1.0.0", target, name: "Website Clone", archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` };
  const catalogUrl = "https://catalog.example.test/plugins";
  const objects = new Map([[entry.archive, release.archive], [entry.manifest, release.manifestBytes], [entry.signature, release.signature]]);
  const catalog = createDesktopPluginCatalog({ ...options, registry: { ...registry, collectPreviewOrphans: async () => { throw new Error("cleanup unavailable"); } }, catalogUrl, downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN, requiresRuntimeProof: () => true,
    fetcher: async url => url.href === catalogUrl ? Response.json({ schemaVersion: 1, entries: [entry] }) : new Response(objects.get(url.href), { status: objects.has(url.href) ? 200 : 404 }) });
  const authorize = async () => {};
  const startup = async () => {
    await plugin.removeLegacy();
    const skill = await readInstalledWebClone(options);
    if (skill) await plugin.install(skill);
    else await plugin.uninstall();
  };
  await startup();
  assert.equal((await catalog.list()).entries[0].installedVersion, null);
  const installedPath = path.join(skills, "web-clone", "SKILL.md");
  await assert.rejects(stat(installedPath), { code: "ENOENT" });
  await mkdir(path.join(collection, "web-clone"), { recursive: true });
  await writeFile(path.join(collection, "web-clone", "SKILL.md"), source);
  await installBundledSkillCollection(collection, skills, { ownershipMode: "managed" });
  await startup();
  await assert.rejects(stat(installedPath), { code: "ENOENT" });
  // A legacy managed copy can reappear after startup, e.g. an older instance
  // is still running. Keep it until the replacement package is verified.
  await installBundledSkillCollection(collection, skills, { ownershipMode: "managed" });
  await plugin.assertInstallable();
  assert.equal(await plugin.isInstalled(), false);
  assert.deepEqual(await readFile(installedPath), source);
  await catalog.install("web-clone", "1.0.0", authorize);
  await plugin.install(await readInstalledWebClone(options));
  assert.equal((await catalog.list()).entries[0].installedVersion, "1.0.0");
  assert.equal(await plugin.isInstalled(), true);
  const skill = await readFile(installedPath, "utf8");
  assert.match(skill, /^name: web-clone$/m);
  assert.match(skill, /jugglework:web-clone-collect/);
  const installed = await registry.resolve("jugglework", "web-clone");
  await writeFile(path.join(installed.directory, "SKILL.md"), "tampered");
  await assert.rejects(readInstalledWebClone(options), /WEB_CLONE_ASSET_MISMATCH/);
  await catalog.uninstall("web-clone", authorize);
  await startup();
  await assert.rejects(stat(installedPath), { code: "ENOENT" });
  await registry.install(release);
  await startup();
  await writeFile(installedPath, "user edit");
  await assert.rejects(plugin.assertInstallable(), /DESKTOP_PLUGIN_SKILL_CONFLICT/);
  await assert.rejects(plugin.install(source), /DESKTOP_PLUGIN_SKILL_CONFLICT/);
  await registry.unregister("jugglework", "web-clone");
  await startup();
  assert.equal(await readFile(installedPath, "utf8"), "user edit");
});

test("bundled JuggleChat skills install as flat global OpenCode skills", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jugglechat-skills-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "collection");
  const destination = path.join(root, "global-skills");
  await mkdir(path.join(source, "jugglechat-im-sdk", "modules"), { recursive: true });
  await writeFile(path.join(source, "jugglechat-im-sdk", "SKILL.md"), "# IM skill\n", "utf8");

  const result = await installBundledJuggleChatSkills(source, destination);
  assert.deepEqual(result, {
    installed: ["jugglechat-im-sdk"],
    updated: [],
    unchanged: [],
    conflicts: [],
    skipped: false,
  });
  assert.equal(
    await readFile(path.join(destination, "jugglechat-im-sdk", "SKILL.md"), "utf8"),
    "# IM skill\n",
  );
});

test("bundled public skills install into the global OpenCode skill directory", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  await mkdir(path.join(source, "skill-creator"), { recursive: true });
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Skill Creator\n", "utf8");

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result, {
    installed: ["skill-creator"],
    updated: [],
    unchanged: [],
    conflicts: [],
    skipped: false,
  });
  assert.equal(
    await readFile(path.join(destination, "skill-creator", "SKILL.md"), "utf8"),
    "# Skill Creator\n",
  );
  const marker = JSON.parse(await readFile(path.join(destination, "skill-creator", ".jugglework-managed-skill.json"), "utf8"));
  assert.equal(marker.owner, "jugglework-desktop:public-skill");
  assert.match(marker.digest, /^sha256:[a-f0-9]{64}$/);
});

test("managed bundled skills never overwrite an existing user-owned collision", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-collision-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  await mkdir(path.join(source, "skill-creator"), { recursive: true });
  await mkdir(path.join(destination, "skill-creator"), { recursive: true });
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Bundled\n", "utf8");
  await writeFile(path.join(destination, "skill-creator", "SKILL.md"), "# User owned\n", "utf8");

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result.conflicts, ["skill-creator"]);
  assert.equal(await readFile(path.join(destination, "skill-creator", "SKILL.md"), "utf8"), "# User owned\n");
});

test("excluded bundled skills are not copied and existing user skills are left alone", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-excluded-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "collection");
  const destination = path.join(root, "global-skills");
  for (const name of ["jugglegame-authoring", "skill-creator"]) {
    await mkdir(path.join(source, name), { recursive: true });
    await writeFile(path.join(source, name, "SKILL.md"), "# Bundled\n");
  }
  const install = () => installBundledSkillCollection(source, destination, {
    ownershipMode: "managed", exclude: ["jugglegame-authoring"],
  });
  assert.deepEqual((await install()).installed, ["skill-creator"]);
  const excludedPath = path.join(destination, "jugglegame-authoring", "SKILL.md");
  await assert.rejects(stat(excludedPath), { code: "ENOENT" });
  await mkdir(path.dirname(excludedPath));
  await writeFile(excludedPath, "# User-owned\n");
  assert.deepEqual((await install()).conflicts, []);
  assert.equal(await readFile(excludedPath, "utf8"), "# User-owned\n");
});

test("managed bundled skills update only an unmodified prior install", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-update-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  const sourceSkill = path.join(source, "skill-creator");
  const installedSkill = path.join(destination, "skill-creator");
  await mkdir(sourceSkill, { recursive: true });
  await writeFile(path.join(sourceSkill, "SKILL.md"), "# Version one\n", "utf8");
  await writeFile(path.join(sourceSkill, "obsolete.md"), "old\n", "utf8");
  await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });
  await writeFile(path.join(sourceSkill, "SKILL.md"), "# Version two\n", "utf8");
  await rm(path.join(sourceSkill, "obsolete.md"));

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result.updated, ["skill-creator"]);
  assert.equal(await readFile(path.join(installedSkill, "SKILL.md"), "utf8"), "# Version two\n");
  await assert.rejects(stat(path.join(installedSkill, "obsolete.md")), { code: "ENOENT" });
});

test("managed bundled skills leave an unmodified install untouched", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-unchanged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  await mkdir(path.join(source, "skill-creator"), { recursive: true });
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Unchanged\n", "utf8");
  await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });
  const markerPath = path.join(destination, "skill-creator", ".jugglework-managed-skill.json");
  const before = await stat(markerPath);

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result.unchanged, ["skill-creator"]);
  assert.equal((await stat(markerPath)).mtimeMs, before.mtimeMs);
});

test("managed bundled skills preserve edits to a prior managed install", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-edited-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  await mkdir(path.join(source, "skill-creator"), { recursive: true });
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Version one\n", "utf8");
  await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });
  await writeFile(path.join(destination, "skill-creator", "SKILL.md"), "# User edit\n", "utf8");
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Version two\n", "utf8");

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result.conflicts, ["skill-creator"]);
  assert.equal(await readFile(path.join(destination, "skill-creator", "SKILL.md"), "utf8"), "# User edit\n");
});

test("managed bundled skills reject a symlinked ownership marker", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-skills-marker-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "public-skills");
  const destination = path.join(root, "global-skills");
  const installedSkill = path.join(destination, "skill-creator");
  await mkdir(path.join(source, "skill-creator"), { recursive: true });
  await mkdir(installedSkill, { recursive: true });
  await writeFile(path.join(source, "skill-creator", "SKILL.md"), "# Bundled\n", "utf8");
  await writeFile(path.join(installedSkill, "SKILL.md"), "# User owned\n", "utf8");
  const externalMarker = path.join(root, "marker.json");
  await writeFile(externalMarker, JSON.stringify({
    schemaVersion: 1,
    owner: "jugglework-desktop:public-skill",
    digest: `sha256:${"a".repeat(64)}`,
  }), "utf8");
  await symlink(externalMarker, path.join(installedSkill, ".jugglework-managed-skill.json"));

  const result = await installBundledSkillCollection(source, destination, { ownershipMode: "managed" });

  assert.deepEqual(result.conflicts, ["skill-creator"]);
  assert.equal(await readFile(path.join(installedSkill, "SKILL.md"), "utf8"), "# User owned\n");
});
