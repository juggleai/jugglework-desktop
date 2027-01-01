import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { buildDevCatalog, workshopReleases } from "../scripts/hyperframesDevCatalog.mjs";
import { createSignedDesktopPluginRelease } from "../scripts/signDesktopPlugin.mjs";
import { buildWorkshopArchive } from "../scripts/buildWorkshopPlugin.mjs";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG as catalogUrl } from "./codeReviewAcceptanceCatalog.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN as downloadOrigin } from "./desktopPluginCatalog.mjs";
import { devCatalogOptions, devReleaseEntry } from "./desktopPluginDevCatalog.mjs";
import { verifyDesktopPluginPackage } from "./desktopPluginPackage.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { workshopDeclaration, workshopDeclarationFile } from "./juggle3DDeclaration.mjs";
import { createWorkshopSetEnabledHandler, workshopCapabilityAllowed, prepareWorkshopInstallation,
  readJuggle3DVerifiedState, readWorkshopModule, readWorkshopVerifiedState } from "./juggle3DPlugin.mjs";
import { serveWorkshopModules } from "./juggle3DProtocol.mjs";

const notes = "workshop-notes", legacy = "juggle3d", version = "2.0.0", target = "universal", publisher = "jugglework";
const { privateKey: key, publicKey: trustedPublicKey } = generateKeyPairSync("ed25519");
const allow = async () => {};
const files = (id, v) => ({ [workshopDeclarationFile(id)]: workshopDeclaration(id, v),
  "studio.mjs": Buffer.from(`// studio ${id}@${v}`), "parser.mjs": Buffer.from(`// parser ${id}@${v}`) });
const release = (id, v = version, contents = files(id, v)) => {
  const grants = id === legacy ? ["media:model3d"] : [];
  if (id === legacy) contents[workshopDeclarationFile(id)] = workshopDeclaration(id, v, grants);
  return createSignedDesktopPluginRelease({ expected: { publisher, id, version: v, target },
    archive: Buffer.from(zipSync(contents)), key, trustedPublicKey, grants });
};
const registryFor = root => createDesktopPluginRegistry(root, { prepareInstallation: prepareWorkshopInstallation });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "workshops-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { registry: registryFor(root), trustedPublicKey, target: "win32-x64" };
  const entries = [], assets = new Map(), downloads = [];
  function add(input) {
    const { id, version } = input.expected;
    const entry = devReleaseEntry(id, version, target, "Notes");
    entries.push({ ...entry, enabled: true, verifiedInstalled: true, installedVersion: "2.9.0", workshop: false,
      capabilities: ["game:assets", "media:model3d", "directory:list"] });
    assets.set(entry.manifest, input.manifestBytes);
    assets.set(entry.signature, input.signature);
    assets.set(entry.archive, input.archive);
    return entry;
  }
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl, downloadOrigin, fetcher: async url => {
    if (url.href === catalogUrl) return Response.json({ schemaVersion: 1, entries });
    downloads.push(url.href);
    assert.ok(assets.has(url.href));
    return new Response(assets.get(url.href));
  } });
  const toggle = createWorkshopSetEnabledHandler({ authorize: allow, getOptions: () => options });
  const threeD = () => workshopCapabilityAllowed(async () => ({}), id => readWorkshopVerifiedState(options, id), legacy, version, "media:model3d");
  return { root, options, catalog, toggle, add, entries, assets, downloads, threeD };
}

test("workshop signer, verifier, catalog and toggle share a closed ID and ABI boundary", async t => {
  const { catalog, toggle, entries, add, downloads } = await fixture(t);
  const valid = release(notes);
  const entry = add(valid);
  const contents = files(notes, version);
  assert.deepEqual(contents["workshop.json"], Buffer.from(JSON.stringify({ id: notes, version, schemaVersion: 2,
    abi: 1, modules: ["studio.mjs", "parser.mjs"], capabilities: [] })));
  assert.deepEqual(JSON.parse(valid.manifestBytes.toString()).files.map(f => f.path), ["parser.mjs", "studio.mjs", "workshop.json"]);
  for (const id of ["unknown", "workshop-", "workshop-1", "workshop-_", "workshop-Notes", "workshop-a/../b",
    "workshop-a\n", "workshop-" + "a".repeat(49), [notes], null]) {
    assert.throws(() => release(id, version, contents));
    assert.throws(() => devReleaseEntry(id, version, target));
    assert.throws(() => verifyDesktopPluginPackage({ ...valid, expected: { ...valid.expected, id } }));
    await assert.rejects(toggle({}, id, true), /INVALID_ARGUMENT/);
    await assert.rejects(catalog.install(id, version, allow), /Unknown/);
    await assert.rejects(catalog.uninstall(id, allow), /Unknown/);
    entries.push({ ...entry, id, workshop: true });
  }
  for (const override of [{ publisher: "other" }, { version: "2.01.0" }, { version: "1.0.0" }, { target: "win32-x64" }]) {
    entries.push({ ...entry, ...override });
    assert.throws(() => createSignedDesktopPluginRelease({ ...valid, key, expected: { ...valid.expected, ...override } }));
  }
  const declaration = JSON.parse(contents["workshop.json"].toString());
  for (const change of [{ id: legacy }, { capabilities: ["text-to-3d"] }, { abi: 2 }, { modules: ["studio.mjs"] }]) {
    assert.throws(() => release(notes, version, { ...contents, "workshop.json": Buffer.from(JSON.stringify({ ...declaration, ...change })) }), /INVALID_DECLARATION/);
  }
  assert.throws(() => release(notes, version, files(legacy, version)), /ZIP/);
  assert.throws(() => release(notes, version, { ...contents, "extra.mjs": Buffer.of(1) }), /ZIP/);
  assert.throws(() => release(notes, version, { ...contents, "parser.mjs": Buffer.of(0) }), /INVALID_MODULE/);
  assert.deepEqual((await catalog.list()).entries, [{ id: notes, name: "Notes", version, installedVersion: null,
    workshop: true, verifiedInstalled: false, enabled: false }]);
  assert.deepEqual(downloads, []);
});

test("signed grant is reviewed independently, scoped to one version, and revoked by upgrade", async t => {
  const { options, add, catalog, toggle } = await fixture(t);
  const id = "workshop-icons";
  const grants = ["game:assets"];
  const expected = { publisher, id, version, target };
  const archive = buildWorkshopArchive(id, version, "export const abi=1", undefined, grants);
  const input = { expected, archive, key, trustedPublicKey };
  for (const invalid of [[], ["media:model3d"], ["game:assets", "game:assets"], ["write:any"]]) {
    assert.throws(() => createSignedDesktopPluginRelease({ ...input, grants: invalid }), /INVALID_DECLARATION/);
  }
  add(createSignedDesktopPluginRelease({ ...input, grants }));
  await catalog.install(id, version, allow);
  const can = (v, grant) => workshopCapabilityAllowed(async () => ({}), key => readWorkshopVerifiedState(options, key), id, v, grant);
  assert.deepEqual((await catalog.list()).entries[0].capabilities, grants);
  assert.equal(await can(version, "game:assets"), true);
  assert.equal(await can(version, "media:model3d"), false);
  assert.equal(await can(version, "directory:list"), false);
  await toggle({}, id, false);
  assert.equal(await can(version, "game:assets"), false);
  await toggle({}, id, true);
  add(release(id, "2.1.0"));
  await catalog.install(id, "2.1.0", allow);
  assert.equal(await can(version, "game:assets"), false);
  assert.equal(await can("2.1.0", "game:assets"), false);
  assert.equal((await catalog.list()).entries[0].capabilities, undefined);
});

test("notes refuses bad signatures, swapped identities and even signed inventory changes before ZIP download", async t => {
  const { catalog, add, downloads, assets, options } = await fixture(t);
  const input = release(notes);
  const entry = add(input);
  const manifest = JSON.parse(input.manifestBytes.toString());
  manifest.files[2].path = "juggle3d.json";
  const changed = Buffer.from(JSON.stringify(manifest));
  for (const bad of [{ ...input, signature: Buffer.alloc(64) }, release(legacy), release("workshop-other"),
    { manifestBytes: changed, signature: sign(null, changed, key) }]) {
    assets.set(entry.manifest, bad.manifestBytes);
    assets.set(entry.signature, bad.signature);
    await assert.rejects(catalog.install(notes, version, allow), /signature|identity|INVALID_DECLARATION/);
  }
  assert.ok(!downloads.includes(entry.archive));
  assert.deepEqual(await options.registry.list(), []);
});

test("notes and 3D update independently; disabled state, verified discovery and offline removal survive restart", async t => {
  const { catalog, options, root, add, toggle, entries, threeD } = await fixture(t);
  add(release(notes));
  add(release(legacy));
  await catalog.install(notes, version, allow);
  assert.equal(await threeD(), false);
  assert.equal(await workshopCapabilityAllowed(async () => ({}), () => readWorkshopVerifiedState(options, notes), legacy, version, "media:model3d"), false);
  await catalog.install(legacy, version, allow);
  assert.equal(await threeD(), true);
  const original = await options.registry.resolve(publisher, legacy);
  await toggle({}, notes, false);
  await assert.rejects(readWorkshopModule(options, notes, version, "studio.mjs"), /NOT_INSTALLED/);
  assert.equal(await threeD(), true);
  const next = "2.10.0";
  add(release(notes, next));
  add(release(notes, "2.9.9"));
  let checks = 0;
  await assert.rejects(catalog.install(notes, next, () => ++checks < 2), /DENIED/);
  assert.equal((await readWorkshopVerifiedState(options, notes)).installedVersion, version);
  await catalog.install(notes, next, allow);
  const updated = { id: notes, name: "Notes", version: next, installedVersion: next, workshop: true, verifiedInstalled: true, enabled: false };
  assert.deepEqual((await catalog.list()).entries.find(e => e.id === notes), updated);
  assert.deepEqual(await options.registry.resolve(publisher, legacy), original);
  entries.splice(2);
  await assert.rejects(catalog.install(notes, version, allow), /DOWNGRADE/);
  entries.splice(0, 1);
  assert.deepEqual((await catalog.list()).entries.find(e => e.id === notes), updated);
  options.registry = registryFor(root);
  const offline = createDesktopPluginCatalog({ ...options, catalogUrl, fetcher: async () => { throw Error("offline"); } });
  const local = await offline.list();
  assert.equal(local.configured, false);
  assert.deepEqual(local.entries.find(e => e.id === notes), updated);
  await toggle({}, legacy, false);
  await toggle({}, notes, true);
  assert.equal(await threeD(), false);
  assert.deepEqual(await readWorkshopModule(options, notes, next, "parser.mjs"), files(notes, next)["parser.mjs"]);
  await assert.rejects(readWorkshopModule(options, notes, version, "parser.mjs"), /NOT_INSTALLED/);
  await assert.rejects(offline.uninstall(notes, () => false), /DENIED/);
  await offline.uninstall(notes, allow);
  assert.deepEqual((await offline.list()).entries.map(e => e.id), [legacy]);
  await assert.rejects(toggle({}, notes, true), /NOT_INSTALLED/);
  await toggle({}, legacy, true);
  assert.equal(await threeD(), true);
  await offline.uninstall(legacy, allow);
  assert.deepEqual(await readdir(join(root, "packages")), []);
});

test("one-use workshop URLs bind the host and reverify the exact installed bytes, even for a second ID", async t => {
  const { options, toggle, threeD } = await fixture(t);
  for (const id of [notes, legacy]) await options.registry.install(release(id));
  const frame = { url: "file:///app/index.html", isDestroyed: () => false };
  const event = { senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false } };
  const handlers = new Map();
  const issue = id => handlers.get("jugglework:desktop-plugin:workshop-module")(event, id, version, "studio.mjs");
  const get = url => handlers.get("jw-workshop")(new Request(url));
  const invalidate = serveWorkshopModules({ options: () => options, authorize: allow,
    getOwner: () => ({ webContents: event.sender, isDestroyed: () => false }), isTrustedAppUrl: url => url === frame.url,
    ipcMain: { handle: handlers.set.bind(handlers) }, protocol: { handle: handlers.set.bind(handlers) } });
  t.after(() => invalidate());
  const url = await issue(notes);
  assert.match(url, /^jw-workshop:\/\/workshop-notes\/[a-f0-9-]{36}\/studio\.mjs$/);
  assert.equal((await get(url.replace(notes, legacy))).status, 404);
  assert.equal(await (await get(url)).text(), `// studio ${notes}@${version}`);
  assert.equal((await get(url)).status, 404);
  const old = await issue(notes), other = await issue(legacy);
  invalidate(notes);
  assert.equal((await get(old)).status, 404);
  assert.equal((await get(other)).status, 200);
  const ticket = await issue(notes);
  const installed = await options.registry.resolve(publisher, notes);
  const wrongRegistry = { ...options, registry: { resolve: async () => installed } };
  assert.equal((await readJuggle3DVerifiedState(wrongRegistry)).verifiedInstalled, false);
  await assert.rejects(readWorkshopModule(wrongRegistry, legacy, version, "studio.mjs"), /NOT_INSTALLED/);
  await writeFile(join(installed.directory, "parser.mjs"), "// tampered");
  assert.equal((await get(ticket)).status, 403);
  await assert.rejects(toggle({}, notes, true), /NOT_INSTALLED/);
  assert.equal(await threeD(), true);
});

test("development and publication coordinate parsing selects only verified universal workshops", async t => {
  const { root, options } = await fixture(t);
  for (const spec of ["jugglegame@2.0.0", "workshop-X@2.0.0", `${notes}@1.0.0`, `${notes}@2.0.0@`]) {
    assert.throws(() => workshopReleases({ workshop: [spec] }), /unique/);
  }
  assert.throws(() => workshopReleases({ juggle3d: version, workshop: [`${legacy}@${version}`] }), /unique/);
  for (const id of [notes, legacy]) {
    const input = release(id);
    const dir = join(root, target, id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.zip"), input.archive);
    await writeFile(join(dir, "release.sig"), input.signature);
    await writeFile(join(dir, "release.json"), input.manifestBytes);
  }
  const args = { releases: root, juggle3d: version, workshop: [`${notes}@${version}`] };
  const feed = await buildDevCatalog(args, trustedPublicKey);
  assert.deepEqual(feed.entries.map(e => e.id), [legacy, notes]);
  const file = join(root, "catalog.json");
  await writeFile(file, JSON.stringify(feed));
  const catalog = createDesktopPluginCatalog({ ...options, catalogUrl, downloadOrigin,
    ...devCatalogOptions({ isDevMode: true, isPackaged: false, target: options.target,
      env: { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: file }, fetcher: async url => {
        assert.equal(url.href, catalogUrl);
        return Response.json({ schemaVersion: 1, entries: [] });
      } }) });
  assert.deepEqual((await catalog.list()).entries.map(e => e.id), [legacy, notes]);
  await writeFile(join(root, target, notes, "release.sig"), Buffer.alloc(64));
  await assert.rejects(buildDevCatalog(args, trustedPublicKey), /signature/);
});
