import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { useMusicDevCatalog, useSoundDevCatalog } from "../electron/desktopPluginDevCatalog.mjs";
import { musicVersion as version, workshopDeclaration } from "../electron/juggle3DDeclaration.mjs";
import { createWorkshopSetEnabledHandler, readWorkshopModule, workshopCapabilityAllowed } from "../electron/juggle3DPlugin.mjs";
import { buildMusicPluginArchive } from "./buildMusicPlugin.mjs";
import { buildWorkshopArchive } from "./buildWorkshopPlugin.mjs";
import { createWorkshopDevCatalog } from "./workshopDevCatalog.mjs";
import { compileWorkshopStudio } from "./compileWorkshopStudio.mjs";
import { createMusicDevCatalog } from "./musicDevCatalog.mjs";

const id = "workshop-music", allow = () => true;

test("Music requires an explicit, isolated loopback development launch", () => {
  const launch = { isDevMode: true, isPackaged: false, argv: ["--music-dev-catalog"], startUrl: "http://localhost:5173" };
  assert.equal(useMusicDevCatalog(launch), true);
  assert.equal(useSoundDevCatalog(launch), false);
  for (const override of [{ isPackaged: true }, { isDevMode: false }, { argv: [] }, { argv: ["--sound-dev-catalog"] },
    { argv: [...launch.argv, "--sound-dev-catalog"] }, { startUrl: "http://localhost.example.org" },
    { startUrl: "http://user@localhost" }, { remoteDebugging: true }, { nodeEnv: "production" }]) {
    assert.equal(useMusicDevCatalog({ ...launch, ...override }), false);
  }
});

test("Music rejects other build versions and every grant, even with forged runtime capabilities", async () => {
  await assert.rejects(buildMusicPluginArchive("2.0.0"), /Unsupported Music/);
  for (const grant of ["directory:list", "game:assets", "media:model3d", "media:audio", "voice:enroll"]) {
    assert.throws(() => workshopDeclaration(id, version, [grant]), /INVALID_DECLARATION/);
    const status = { id, installedVersion: version, verifiedInstalled: true, enabled: true, capabilities: [grant] };
    assert.equal(await workshopCapabilityAllowed(async () => ({}), async () => status, id, version, grant), false);
  }
});

test("signed Music fixture upgrades offline, rejects downgrade, reopens and fails closed on tampering", async t => {
  const root = await mkdtemp(join(tmpdir(), "music-dev-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "src/react-app/domains/music");
  await mkdir(source, { recursive: true });
  await mkdir(join(root, "src/app"));
  await writeFile(join(root, "src/app/index.css"), "@theme inline { --color-test: red; }\n@custom-variant dark (&:where(.dark *));");
  await writeFile(join(source, "plugin-entry.ts"), 'import { createElement } from "react"; export const Studio = () => createElement("div", { className: "flex" });');
  const compile = options => compileWorkshopStudio({ ...options, root: source });
  const secrets = new Map();
  const storage = { isEncryptionAvailable: () => true,
    encryptString(value) { const ref = randomUUID(); secrets.set(ref, value); return Buffer.from(ref); },
    decryptString: ref => secrets.get(ref.toString()) };
  const start = (store = storage) => createMusicDevCatalog(root, "win32-x64", store, compile);
  await assert.rejects(start({ isEncryptionAvailable: () => false }), /安全存储/);
  const previous = "2.2.0";
  const old = await createWorkshopDevCatalog(root, "win32-x64", storage, {
    id, version: previous, name: "JuggleMusic", label: "音乐工坊", grants: [],
    archive: buildWorkshopArchive(id, previous, `export const version = "${previous}";`),
  });
  const oldCatalog = old.overlay({ list: async () => ({ entries: [] }) });
  let dev = await start();
  const offline = { list: async () => { throw Error("offline"); } };
  const catalog = dev.overlay(offline);
  const empty = await catalog.list();
  assert.equal(empty.entries[0].installedVersion, null);
  await oldCatalog.install(id, previous, allow);
  const sound = "workshop-sound";
  const routed = dev.overlay({ list: async () => ({ entries: [{ id }, { id: sound }] }), install: plugin => plugin });
  assert.deepEqual((await routed.list()).entries.map(item => item.id), [id, sound]);
  assert.equal(await routed.install(sound, version, allow), sound);
  const initial = await catalog.list();
  assert.match(initial.entries[0].name, /音乐工坊.*本地开发版/);
  assert.equal(initial.entries[0].installedVersion, previous);
  assert.equal(initial.entries[0].version, version);
  await assert.rejects(catalog.install(id, version, () => false), /DENIED/);
  assert.equal((await catalog.list()).entries[0].installedVersion, previous);
  await catalog.install(id, version, allow);
  assert.equal((await catalog.list()).entries[0].installedVersion, version);
  await assert.rejects(oldCatalog.install(id, previous, allow), /DOWNGRADE/);
  const installed = await dev.options.registry.resolve("jugglework", id);
  assert.deepEqual(JSON.parse(await readFile(join(installed.directory, "workshop.json"), "utf8")), {
    id, version, schemaVersion: 2, abi: 1, modules: ["studio.mjs", "parser.mjs"], capabilities: [],
  });
  const toggle = createWorkshopSetEnabledHandler({ authorize: allow, getOptions: () => dev.options });
  const studio = () => readWorkshopModule(dev.options, id, version, "studio.mjs");
  await toggle({}, id, false);
  dev = await start();
  assert.equal(secrets.size, 1);
  await assert.rejects(studio(), /NOT_INSTALLED/);
  await toggle({}, id, true);
  const reopened = dev.overlay(offline);
  const [entry] = (await reopened.list()).entries;
  assert.equal(entry.verifiedInstalled && entry.enabled, true);
  assert.deepEqual(entry.capabilities ?? [], []);
  const module = await import(`data:text/javascript;base64,${(await studio()).toString("base64")}`);
  assert.equal(module.abi, 1);
  assert.equal(module.version, version);
  assert.match(module.styles, /\.flex/);
  assert.equal(module.activate({ react: { createElement: tag => tag } }).Studio(), "div");
  await writeFile(join(installed.directory, ".runtime-proof/release.sig"), Buffer.alloc(64));
  await assert.rejects(studio(), /NOT_INSTALLED/);
  await reopened.uninstall(id, allow);
  assert.deepEqual(await reopened.list(), empty);
});

test("signed Music package loads the real studio and creates a session project without grants", async t => {
  const root = await mkdtemp(join(tmpdir(), "music-package-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const secrets = new Map();
  // Use the default compiler and entry point; only the key store and user data are temporary.
  const dev = await createMusicDevCatalog(root, "win32-x64", {
    isEncryptionAvailable: () => true,
    encryptString(value) { const ref = randomUUID(); secrets.set(ref, value); return Buffer.from(ref); },
    decryptString: ref => secrets.get(ref.toString()),
  });
  const catalog = dev.overlay({ list: async () => ({ entries: [] }) });
  const initial = await catalog.list();
  await catalog.install(id, version, allow);
  const [entry] = (await catalog.list()).entries;
  assert.equal(entry.installedVersion, version);
  assert.equal(entry.verifiedInstalled, true);
  assert.equal(entry.enabled, true);
  assert.deepEqual(entry.capabilities ?? [], []);

  const studio = () => readWorkshopModule(dev.options, id, version, "studio.mjs");
  const module = await import(`data:text/javascript;base64,${(await studio()).toString("base64")}`);
  assert.equal(module.abi, 1);
  assert.equal(module.version, version);
  assert.match(module.styles, /\S/);

  const index = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => index.get(key) ?? null,
    setItem(key, value) { index.set(key, String(value)); },
    removeItem(key) { index.delete(key); },
  } });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  });
  const app = createRequire(new URL("../../app/package.json", import.meta.url));
  const stub = () => null;
  const api = module.activate({
    react: app("react"), "react/jsx-runtime": app("react/jsx-runtime"),
    "@/i18n": { t: key => key, currentLocale: () => "zh" },
    "@/components/ui/button": { Button: stub },
    "@/components/ui/dialog": { Dialog: stub, DialogContent: stub, DialogDescription: stub, DialogTitle: stub },
    "@/components/ui/popover": { Popover: stub, PopoverContent: stub, PopoverTrigger: stub },
  });
  try {
    assert.equal(api.title(), "音乐工坊");
    assert.match(api.description(), /\S/);
    assert.equal(typeof api.Studio, "function");
    assert.equal(typeof api.ProjectPicker, "function");
    assert.match(api.chatProject.instruction, /\S/);
    assert.equal(typeof api.chatProject.prepare, "function");
    const skills = new Set();
    for (const text of ["写一首钢琴伴奏的毕业歌曲 92 BPM", "写一段游戏配乐", "改写副歌", "点评这段歌词", "写一段音乐提示词"]) {
      const plan = api.chatProject.creationInstruction(text);
      for (const [, name] of plan.matchAll(/【([a-z-]+)】/g)) skills.add(name);
    }
    assert.equal(skills.size, 11);
    const song = api.chatProject.prepareSong("写一首毕业季歌曲");
    assert.match(song.instruction, /十三辙/);
    assert.match(song.instruction, /writeSong/);
    assert.equal(api.chatProject.prepareSong("只写副歌"), undefined);
    assert.equal(api.chatProject.advice("点评这首歌"), true);
    assert.equal(api.chatProject.advice("查天气"), false);

    const workspace = "music-test", session = "session-1";
    const library = () => api.projects(api.snapshot(workspace));
    assert.deepEqual(library(), { projects: [], sessions: {} });
    const notify = t.mock.fn();
    const unsubscribe = api.subscribe(notify);
    const card = api.chatProject.create(workspace, session, "轻快的钢琴曲");
    unsubscribe();
    assert.ok(notify.mock.callCount() > 0);
    assert.match(card.id, /\S/);
    assert.match(card.title, /\S/);
    assert.deepEqual(library().projects, [card]);
    assert.equal(library().sessions[session], card.id);
    const signal = new AbortController().signal;
    const plain = song.start(workspace, "session-text");
    const [candidate] = plain.fromText("《小站》\n[主歌1]\n车站的钟慢了两秒\n行李箱滚过拐角\nChorus\n我把车票收好\n把脚步还给街道", signal);
    assert.equal(candidate.automatic, true);
    assert.equal(candidate.importLyrics(signal), 2);
    assert.throws(() => candidate.importLyrics(signal), /stale_song/);
    assert.doesNotMatch(api.snapshot(workspace), /小站|行李箱/);
  } finally {
    api.dispose();
  }
  await catalog.uninstall(id, allow);
  await assert.rejects(studio(), /NOT_INSTALLED/);
  assert.deepEqual(await catalog.list(), initial);
});
