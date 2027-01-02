import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { unzipSync } from "fflate";
import { buildSoundPluginArchive } from "../scripts/buildSoundPlugin.mjs";
import { assertWorkshopManifest, juggle3DDeclaration, workshopDeclaration, workshopDeclarationFile } from "./juggle3DDeclaration.mjs";
import { workshopCapabilityAllowed } from "./juggle3DPlugin.mjs";
import { createSoundConfirmation } from "./soundConfirmation.mjs";

const id = "workshop-sound", version = "2.0.0", grants = ["media:audio", "voice:enroll"];

test("compiled Sound archive activates with ABI 1 host bindings and scoped responsive styles", async () => {
  const files = unzipSync(await buildSoundPluginArchive());
  assert.deepEqual(Object.keys(files).sort(), ["parser.mjs", "studio.mjs", "workshop.json"]);
  assert.deepEqual(Buffer.from(files["workshop.json"]), workshopDeclaration(id, version, grants));
  const entry = await import(`data:text/javascript;base64,${Buffer.from(files["studio.mjs"]).toString("base64")}`);
  assert.equal(entry.abi, 1);
  assert.equal(entry.version, version);
  for (const width of [700, 1160]) assert.ok(entry.styles.includes(`${width}px`));
  const app = createRequire(new URL("../../app/package.json", import.meta.url));
  const api = entry.activate({ react: app("react"), "react/jsx-runtime": app("react/jsx-runtime"),
    "@/components/ui/button": {}, "@/components/ui/dialog": {} });
  for (const key of ["Studio", "ProjectPicker", "snapshot", "projects", "subscribe", "dispose"]) assert.equal(typeof api[key], "function");
  assert.equal(typeof api.chatProject.prepare, "function");
  assert.ok(api.chatProject.instruction.trim());
  const project = api.chatProject.create("fixture", "session", "");
  assert.equal(api.projects(api.snapshot("fixture")).sessions.session, project.id);
  api.dispose();
});

// Exercise the declaration inventory without a signing key or an installed package.
function manifest(plugin, declaration) {
  const files = [workshopDeclarationFile(plugin), "studio.mjs", "parser.mjs"].map((path, index) => {
    const bytes = index ? Buffer.from("export {};") : declaration;
    return { path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  return { publisher: "jugglework", id: plugin, target: "universal", version, bytes: 512, files,
    unpackedBytes: files.reduce((total, file) => total + file.bytes, 0) };
}

test("Sound grants must match the pinned declaration; old declarations never inherit them", () => {
  const bytes = workshopDeclaration(id, version, [...grants].reverse());
  assert.deepEqual(JSON.parse(bytes.toString()), { id, version, schemaVersion: 2, abi: 1,
    modules: ["studio.mjs", "parser.mjs"], capabilities: grants });
  const inventory = manifest(id, bytes);
  assert.deepEqual(assertWorkshopManifest({ ...inventory, workshopGrants: grants }).grants, grants);
  assert.throws(() => assertWorkshopManifest(inventory), /INVALID_DECLARATION/);
  for (const invalid of [[grants[0]], [grants[1]], [...grants, grants[0]], [...grants, "game:assets"]]) {
    assert.throws(() => assertWorkshopManifest({ ...inventory, workshopGrants: invalid }), /INVALID_DECLARATION/);
  }
  assert.deepEqual(assertWorkshopManifest(manifest("juggle3d", juggle3DDeclaration())).grants,
    ["directory:list", "game:assets", "media:model3d"]);
  assert.deepEqual(assertWorkshopManifest(manifest(id, workshopDeclaration(id, version))).grants, []);
});

test("declaration and runtime independently restrict each audio grant to the verified Sound release", async () => {
  const valid = { id, installedVersion: version, enabled: true, verifiedInstalled: true, capabilities: grants };
  for (const grant of grants) {
    for (const [plugin, release] of [["juggle3d", version], ["workshop-notes", version], ["workshop-sound-alt", version], [id, "2.0.1"]]) {
      assert.throws(() => workshopDeclaration(plugin, release, [grant]), /INVALID_DECLARATION/);
      const forged = { ...valid, id: plugin, installedVersion: release };
      assert.equal(await workshopCapabilityAllowed(async () => ({}), async () => forged, plugin, release, grant), false);
    }
    const allowed = (status, policy = {}) => workshopCapabilityAllowed(async () => policy, async () => status, id, version, grant);
    assert.equal(await allowed(valid), true);
    assert.equal(await allowed(valid, { allowBuiltInExtensions: false }), false);
    for (const change of [{ enabled: false }, { verifiedInstalled: false }, { installedVersion: "2.0.1" },
      { id: "workshop-other" }, { capabilities: grants.filter(name => name !== grant) }]) {
      assert.equal(await allowed({ ...valid, ...change }), false);
    }
  }
});

const clone = { operation: "clone", mode: "voice-clone", model: { providerID: "custom", modelID: "voice-1" } };
const windowStub = () => ({ isDestroyed: () => false, webContents: { mainFrame: {}, isDestroyed: () => false } });

function fixture() {
  const controller = new AbortController();
  const dialogs = [], checks = [];
  const state = { owner: windowStub(), locale: "zh-CN", response: 1, blocked: "", onDialog: () => {} };
  const confirm = createSoundConfirmation({
    getOwner: () => state.owner, getLocale: () => state.locale,
    workshopAllowed: async (plugin, release, grant) => {
      checks.push([plugin, release, grant]);
      return state.blocked !== grant;
    },
    showMessageBox: async (owner, options) => {
      dialogs.push({ owner, ...options });
      state.onDialog();
      return { response: state.response };
    },
  });
  return { controller, dialogs, checks, state, run: (input = clone) => confirm(input, controller.signal) };
}

test("native confirmation names provider, model, data and consent; Cancel is the default", async () => {
  const { run, state, dialogs, checks, controller } = fixture();
  assert.equal(await run(), true);
  const dialog = dialogs[0];
  assert.equal(dialog.owner, state.owner);
  assert.equal(dialog.signal, controller.signal);
  assert.equal(dialog.defaultId, 0);
  assert.equal(dialog.cancelId, 0);
  assert.equal(dialog.buttons[0], "取消");
  assert.match(dialog.detail, /上传录音.*临时音色.*保存.*授权/s);
  assert.match(dialog.detail, /"custom" \/ "voice-1"/);
  assert.deepEqual(checks, [...grants, ...grants].map(grant => [id, version, grant]));
  assert.equal(await run({ ...clone, operation: "save" }), true);
  assert.match(dialogs[1].detail, /保留.*克隆音色.*本地.*保存/s);
  assert.equal(await run({ ...clone, operation: "save", mode: "voice-design" }), true);
  assert.match(dialogs[2].detail, /上传.*试听音频.*注册音色/s);
  state.locale = "en-US";
  assert.equal(await run({ ...clone, operation: "remove" }), true);
  assert.match(dialogs[3].detail, /provider.*delete/);
  assert.equal(dialogs[3].buttons[0], "Cancel");
});

const remoteDesign = { ...clone, operation: "design-remote", mode: "voice-design" };
const remoteSave = { ...remoteDesign, operation: "save-remote" };
const remoteClone = { ...clone, operation: "clone-remote" };

test("remote confirmation refuses an invalid count, operation or mode before opening a dialog", async () => {
  const { run, dialogs, checks } = fixture();
  assert.equal(await run(remoteDesign), false);
  for (const count of [null, false, true, "1", 0, -1, 1.5, 4, NaN, Infinity, [2]]) {
    assert.equal(await run({ ...remoteDesign, count }), false);
  }
  for (const input of [{ ...remoteDesign, count: 2 }, remoteSave, remoteClone]) {
    for (const mode of ["voice-design", "voice-clone", "text-to-speech"]) {
      if (mode !== input.mode) assert.equal(await run({ ...input, mode }), false);
    }
    assert.equal(await run({ ...input, operation: `${input.operation} ` }), false);
  }
  assert.equal(checks.length, 0);
  assert.equal(dialogs.length, 0);
});

for (const locale of ["zh-CN", "en-US"]) {
  test(`remote voice dialogs disclose provider actions and default to refusal (${locale})`, async () => {
    const { run, state, dialogs } = fixture();
    const zh = locale === "zh-CN";
    state.locale = locale;
    for (const count of [1, 2, 3]) {
      assert.equal(await run({ ...remoteDesign, count }), true);
      const { message, detail } = dialogs.at(-1);
      assert.ok(message.includes(String(count)));
      assert.match(detail, zh ? /远端音色.*费用.*自动请求清理.*服务商核查/ : /remote voice.*charges.*automatically request deletion.*check with the provider/);
    }
    assert.equal(await run(remoteSave), true);
    assert.match(dialogs.at(-1).detail, zh ? /仅保留所选.*服务端 ID.*不上传.*删除其他候选/ : /Only the selected.*server ID.*No audio or text.*delete the other candidates/);
    assert.equal(await run(remoteClone), true);
    const { detail, buttons } = dialogs.at(-1);
    assert.match(detail, zh ? /录音和试听文本.*授权.*清理失败.*留存/ : /recording and preview text.*permission.*deletion fails.*retain/);
    assert.doesNotMatch(detail, /参考文本|录音原文|transcript/i);
    assert.match(buttons[1], zh ? /已获授权/ : /I have permission/);
    state.response = 0;
    for (const input of [{ ...remoteDesign, count: 2 }, remoteSave, remoteClone]) {
      assert.equal(await run(input), false);
    }
    for (const dialog of dialogs) {
      assert.equal(dialog.defaultId, 0);
      assert.equal(dialog.cancelId, 0);
      assert.equal(dialog.buttons[0], zh ? "取消" : "Cancel");
      assert.match(dialog.detail, /"custom" \/ "voice-1"/);
    }
  });
}

test("no dialog for invalid requests, blocked grants, abort or missing host", async () => {
  const { run, dialogs, state, controller } = fixture();
  for (const change of [{ operation: "unknown" }, { mode: "voice-design" }, { model: { ...clone.model, modelID: "x\u202e" } }]) {
    assert.equal(await run({ ...clone, ...change }), false);
  }
  for (const grant of grants) {
    state.blocked = grant;
    assert.equal(await run(), false);
  }
  state.blocked = "";
  state.owner = null;
  assert.equal(await run(), false);
  state.owner = windowStub();
  controller.abort();
  assert.equal(await run(), false);
  assert.equal(dialogs.length, 0);
});

test("cancel, errors, revoked grants, abort and owner/frame changes invalidate consent", async () => {
  const { run, state } = fixture();
  for (const response of [0, -1, 2]) {
    state.response = response;
    assert.equal(await run(), false);
  }
  for (const change of [s => { s.owner = windowStub(); }, s => { s.owner.webContents.mainFrame = {}; },
    s => { s.owner.webContents.isDestroyed = () => true; }, s => { s.blocked = "voice:enroll"; },
    s => { s.blocked = "media:audio"; }, (_, controller) => controller.abort(), () => { throw Error("closed"); }]) {
    const next = fixture();
    next.state.onDialog = () => change(next.state, next.controller);
    assert.equal(await next.run(), false);
    assert.equal(next.dialogs.length, 1);
  }
});
