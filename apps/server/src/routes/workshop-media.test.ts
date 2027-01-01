import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, open, readdir, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeWorkspaceConfigForTests } from "../jugglework-workspace-config-store.js";
import { ThreeDRuntime, type ThreeDHost } from "../media-generation/three-d-runtime.js";
import { TokenHub3DAdapter } from "../media-generation/tokenhub-3d-adapter.js";
import { closeRuntimeOpencodeConfigForTests } from "../runtime-opencode-config-store.js";
import * as transport from "../serve-node.js";
import { startServer, type JuggleWorkServerHandle } from "../server.js";
import type { ServerConfig } from "../types.js";
import { hashToken } from "../utils.js";
import type { WorkshopAllowed } from "./workshop-media.js";

const glb = Buffer.alloc(48, 32);
glb.write("glTF"); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(48, 8); glb.writeUInt32LE(28, 12);
glb.write('JSON{"asset":{"version":"2.0"}}', 16);
const token = "owt_fixture_3d_only";
const modelID = "hy-3d-3.6";
let sandbox: string, root: string, other: string, dbPath: string;
let db: Database | undefined, server: JuggleWorkServerHandle | undefined;
let dispatch: transport.ServeOptions["fetch"];
let config: ServerConfig, host: ThreeDHost;
let policy: WorkshopAllowed | undefined;
const installed: WorkshopAllowed = async (id, version, capability) =>
  id === "juggle3d" && version === "2.0.0" && capability === "media:model3d";
const previous = new Map<string, string | undefined>();

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), "jw-three-d-routes-")));
  root = join(sandbox, "a");
  other = join(sandbox, "b");
  dbPath = join(sandbox, "runtime.sqlite");
  for (const name of ["a", "b", "global", "unauthorized"]) await mkdir(join(sandbox, name));
  for (const [key, value] of Object.entries({
    JUGGLEWORK_RUNTIME_DB: dbPath, JUGGLEWORK_ENV_STORE: join(sandbox, "env.json"),
    JUGGLEWORK_TOKEN_STORE: join(sandbox, "tokens.json"), OPENCODE_CONFIG_DIR: join(sandbox, "global"),
  })) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  config = {
    host: "127.0.0.1", port: 0, token, hostToken: "owt_fixture_host_only", configPath: join(sandbox, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], readOnly: true,
    workspaces: ["a", "b", "unauthorized", "remote"].map(id => ({
      id, name: id, path: id === "remote" ? root : join(sandbox, id), preset: "starter",
      workspaceType: id === "remote" ? "remote" : "local",
    })),
    authorizedRoots: [root, other], startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated",
    logFormat: "pretty", logRequests: false,
  };
  // Exercise the real router, auth and repository without a listening socket or background polling.
  const listener = spyOn(transport, "serve").mockImplementation(async options => {
    dispatch = options.fetch;
    return { port: 0, stop() {} };
  });
  host = { confirm: async () => false };
  policy = installed;
  const polling = spyOn(ThreeDRuntime.prototype, "start").mockImplementation(() => {});
  try {
    server = await startServer(config, { fileAssistantRoot: join(sandbox, "assistant"), referenceMediaTools: null,
      threeDHost: host, workshopAllowed: async (...args) => await policy?.(...args) === true });
  } finally { listener.mockRestore(); polling.mockRestore(); }
  db = new Database(dbPath);
});

afterEach(async () => {
  try {
    db?.close(); db = undefined;
    await server?.stop(); server = undefined;
    await closeRuntimeOpencodeConfigForTests(dbPath);
    await closeWorkspaceConfigForTests(dbPath);
    if (process.platform === "win32") Bun.gc(true);
    await rm(sandbox, { recursive: true, force: true });
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous.clear();
  }
});

async function request(endpoint: string, workspace = "a", auth = true, method = "GET") {
  return dispatch(new Request(`http://fixture.invalid/workspace/${workspace}/${endpoint}`, {
    method, headers: auth ? { authorization: `Bearer ${token}` } : {},
  }));
}
const base = "workshops/juggle3d/2.0.0/media/model3d";
const assets = `${base}/assets`;
const preview = (path: string) => `${base}/preview?path=${encodeURIComponent(path)}`;

function job(time: number, path: string, options: {
  workspace?: string; session?: string; status?: string; image?: boolean; credits?: number; bytes?: number; model?: string;
} = {}) {
  const id = `job-${time}`;
  const artifact = JSON.stringify({ path, bytes: options.bytes ?? glb.length, mimeType: "model/gltf-binary",
    url: "https://fixture.invalid/private", apiKey: "private-fixture-key" });
  db!.run(`INSERT INTO three_d_jobs (id,workspace_id,session_id,request_id,request_hash,binding,provider_id,
    model_id,mode,upstream_id,status,created_at,artifact,credits) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, options.workspace ?? "a", options.session ?? `private-session-${time}`, id, "hash", "private-binding", "private-provider",
      options.model ?? modelID, options.image ? "image-to-3d" : "text-to-3d", "private-remote-id",
      options.status ?? "completed", time, artifact, options.credits ?? null]);
}

const generation = { mode: "text-to-3d", prompt: "fixture penguin", model: { providerID: "fixture", modelID },
  clientRequestId: "request", sessionId: "chat" };
const imageGeneration = { mode: "image-to-3d", model: generation.model, sessionId: "chat", clientRequestId: "reference" };
const sourceImage = { mime: "image/webp", base64: "UklGRiIAAABXRUJQVlA4TBUAAAAvf8AfAAcQEf0PA5AQ/v9XIvqf+gcA" };
const reference = { ...imageGeneration, sourceImage };
function workshop(endpoint: string, workspace = "a", bearer = token, body: unknown = generation, prefix = base) {
  return dispatch(new Request(`http://fixture.invalid/workspace/${workspace}/${prefix}/${endpoint}`, {
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    ...(endpoint.split("?")[0] === "generate" ? { method: "POST", body: JSON.stringify(body) } : {}),
  }));
}

async function configureModel(imageTo3D = false) {
  const envKey = "JW_THREE_D_WORKSHOP_TEST_FIXTURE";
  previous.set(envKey, process.env[envKey]);
  process.env[envKey] = "synthetic-fixture-only";
  await writeFile(join(sandbox, "global", "opencode.json"), JSON.stringify({ provider: { fixture: {
    npm: "@ai-sdk/openai-compatible", env: [envKey], options: { baseURL: "https://tokenhub.tencentmaas.com/v1" },
    models: { [modelID]: { threeDGeneration: { protocol: "tencent-tokenhub-3d", textTo3D: true, imageTo3D } } },
  } } }));
}

const endpoints = ["models?mode=text-to-3d", "jobs?sessionId=chat", "generate", "assets", "preview?path=local.glb"];

test("all media routes require client auth, a trusted local workspace and affirmative desktop policy", async () => {
  config.readOnly = false;
  await writeFile(join(root, "local.glb"), glb);
  for (const route of endpoints) {
    policy = installed;
    expect((await workshop(route, "a", "")).status).toBe(401);
    expect((await workshop(route, "unknown")).status).toBe(404);
    for (const workspace of ["remote", "unauthorized"]) expect((await workshop(route, workspace)).status).toBe(403);
    for (const check of [undefined, async () => false, async () => { throw new Error("private"); }]) {
      policy = check;
      const response = await workshop(route);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "media_access_denied" });
    }
  }
  expect(db!.query("SELECT id FROM three_d_jobs").all()).toEqual([]);
});

test("old endpoints are gone; plugin, version and service cannot be substituted", async () => {
  config.readOnly = false;
  for (const route of endpoints) {
    const call = (prefix: string) => workshop(route, "a", token, generation, prefix);
    const old = route === "assets" || route.startsWith("preview") ? "three-d" : "three-d/workshop";
    expect((await call(old)).status).toBe(404);
    expect((await call(base.replace("juggle3d", "workshop-other"))).status).toBe(403);
    expect((await call(base.replace("2.0.0", "2.0.1"))).status).toBe(403);
    for (const service of ["video", "model3D", "constructor", "__proto__", "model3d%2Fvideo"]) {
      expect((await call(base.replace("model3d", service))).status).toBe(404);
    }
  }
  expect(db!.query("SELECT id FROM three_d_jobs").all()).toEqual([]);
});

test("workshop lists models in read-only mode but requires writable collaborator access to submit", async () => {
  await configureModel();
  expect(await (await workshop("models?mode=text-to-3d")).json()).toEqual({ ok: true,
    models: [{ ref: generation.model, mode: generation.mode, estimatedCny: 6 }] });
  expect(await (await workshop("models?mode=image-to-3d")).json()).toMatchObject({ error: "no_3d_model_available" });
  expect((await workshop("generate")).status).toBe(403);
  config.readOnly = false;
  const viewer = "fixture-viewer";
  await writeFile(join(sandbox, "tokens.json"), JSON.stringify({ tokens: [
    { id: "viewer", hash: hashToken(viewer), scope: "viewer", createdAt: 1 },
  ] }));
  expect((await workshop("generate", "a", viewer)).status).toBe(403);
  expect(db!.query("SELECT id FROM three_d_jobs").all()).toEqual([]);
  const confirm = spyOn(host, "confirm");
  const result = await (await workshop("generate")).json();
  expect(result).toMatchObject({ ok: true, job: { status: "failed", error: { code: "3d_not_approved" } } });
  expect(await (await workshop("generate")).json()).toEqual(result);
  expect(confirm).toHaveBeenCalledTimes(1);
});

test("workshop accepts only a single inline image and never treats it as a path or an extension argument", async () => {
  await configureModel(true);
  const call = (body: unknown) => workshop("generate", "a", token, body);
  expect((await call(reference)).status).toBe(403);
  config.readOnly = false;
  const confirm = spyOn(host, "confirm");
  let decodes = 0;
  host.decode = async () => { decodes++; return { format: "webp", width: 128, height: 128 }; };
  policy = async () => false;
  expect((await call(reference)).status).toBe(403);
  policy = installed;
  const { sessionId, ...args } = reference;
  const extension = await dispatch(new Request("http://fixture.invalid/experimental/extensions/call", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ extensionId: "media-generation", action: "three_d_generate", args,
      context: { workspaceId: "a", sessionId } }),
  }));
  expect(extension.status).toBe(400);
  expect(await extension.json()).toMatchObject({ code: "invalid_3d_payload" });
  for (const body of [imageGeneration, { ...generation, sourceImage }, { ...reference, prompt: "" },
    { ...reference, sourceImagePath: "ref.webp" }, { ...reference, sourceImagePath: null },
    { ...reference, sourceImage: [sourceImage] }, { ...reference, sourceImage: { ...sourceImage, path: "../b/ref.webp" } },
    { ...reference, sourceImage: { ...sourceImage, mime: "image/gif" } }, { ...reference, sourceImage: { mime: "image/png" } },
    { ...reference, model: { ...generation.model, url: "override" } }, { ...reference, clientRequestId: " " }]) {
    expect((await call(body)).status).toBe(400);
  }
  await writeFile(join(other, "ref.webp"), Buffer.from(sourceImage.base64, "base64"));
  for (const sourceImagePath of ["../b/ref.webp", join(other, "ref.webp"), `data:image/webp;base64,${sourceImage.base64}`]) {
    expect((await call({ ...imageGeneration, sourceImagePath })).status).toBe(400);
  }
  for (const invalid of [{ ...sourceImage, mime: "image/png" }, { ...sourceImage, base64: "../b/ref.webp" },
    { ...sourceImage, base64: `${sourceImage.base64}    ` }, { ...sourceImage, base64: "YWJjZA==" }]) {
    const response = await call({ ...reference, sourceImage: invalid });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_3d_image" });
  }
  expect(decodes).toBe(0);
  host.decode = async () => { throw new Error(sourceImage.base64); };
  const broken = await call(reference);
  expect(broken.status).toBe(400);
  expect(await broken.text()).not.toContain(sourceImage.base64);
  expect(confirm).not.toHaveBeenCalled();
  expect(db!.query("SELECT id FROM three_d_jobs").all()).toEqual([]);
});

test("workshop confirms only a short image label, replays declined and accepted jobs and binds the exact upload", async () => {
  config.readOnly = false;
  await configureModel(true);
  const original = Buffer.from(sourceImage.base64, "base64");
  const digest = createHash("sha256").update(original).digest("hex");
  host.decode = async bytes => { bytes.fill(0); return { format: "webp", width: 128, height: 128 }; };
  const confirm = spyOn(host, "confirm");
  const submit = spyOn(TokenHub3DAdapter.prototype, "submit").mockResolvedValue("offline-image");
  const call = (body: unknown) => workshop("generate", "a", token, body);
  try {
    const declined = await (await call(reference)).json();
    expect(declined).toMatchObject({ job: { status: "failed", error: { code: "3d_not_approved" } } });
    expect(await (await call(reference)).json()).toEqual(declined);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toEqual({ root, mode: "image-to-3d", model: generation.model,
      estimatedCny: 5.4, source: `会话参考图（WEBP · ${digest.slice(0, 12)}）` });
    expect(submit).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    const accepted = { ...reference, clientRequestId: "accepted" };
    const response = await call(accepted);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ ok: true, job: { status: "queued", mode: "image-to-3d" } });
    expect(await (await call(accepted)).json()).toEqual(result);
    const changed = { ...sourceImage, base64: "UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJAAT22IvEFRz2xF4gqOe2IvEFRz2xF4gqOe2IvEE2AA/v+VgAAAAAAA" };
    expect((await call({ ...accepted, sourceImage: changed })).status).toBe(409);
    expect((await call({ ...imageGeneration, clientRequestId: "accepted", sourceImagePath: "ref.webp" })).status).toBe(409);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0]).toEqual({ image: original });
    const history = await (await workshop("jobs?sessionId=chat")).json();
    const rows = db!.query("SELECT * FROM three_d_jobs").all();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify([history, rows, declined, result])).not.toContain(sourceImage.base64);
    expect(await readdir(root)).toEqual([]);

    // Older packages still submit a workspace-relative path.
    await writeFile(join(root, "ref.webp"), original);
    const legacy = { ...imageGeneration, clientRequestId: "legacy", sourceImagePath: "ref.webp" };
    expect(await (await call(legacy)).json()).toMatchObject({ job: { status: "queued" } });
    expect(confirm.mock.calls[2][0].source).toBe("ref.webp");
    expect(Buffer.compare(submit.mock.calls[1][0].image!, original)).toBe(0);
  } finally { submit.mockRestore(); confirm.mockRestore(); }
});

test("workshop refuses revoked policy after native confirmation, before any paid dispatch", async () => {
  config.readOnly = false;
  await configureModel(true);
  host.decode = async () => ({ format: "webp", width: 128, height: 128 });
  const checks: string[][] = [];
  let confirmed = false;
  policy = async (...args) => {
    checks.push(args);
    if (confirmed && checks.length === 4) throw new Error("private host error");
    return !confirmed && installed(...args);
  };
  host.confirm = async () => { confirmed = true; return true; };
  const submit = spyOn(TokenHub3DAdapter.prototype, "submit").mockRejectedValue(new Error("unexpected dispatch"));
  try {
    for (const body of [generation, reference]) {
      confirmed = false;
      const response = await workshop("generate", "a", token, body);
      expect(confirmed).toBe(true);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "media_access_denied" });
    }
    expect(checks).toEqual(Array(4).fill(["juggle3d", "2.0.0", "media:model3d"]));
    expect(submit).not.toHaveBeenCalled();
    policy = installed;
    expect(await (await workshop("jobs?sessionId=chat")).json()).toMatchObject({ items: [
      { status: "failed", error: { code: "media_access_denied" } },
      { status: "failed", error: { code: "media_access_denied" } },
    ] });
  } finally { submit.mockRestore(); }
});

test("without an installed plugin, chat can submit but workshop generation, assets and preview are denied", async () => {
  config.readOnly = false;
  await configureModel();
  let checks = 0;
  policy = async () => { checks++; return false; };
  await writeFile(join(root, "local.glb"), glb);
  expect((await workshop("generate")).status).toBe(403);
  expect((await request(assets)).status).toBe(403);
  expect((await request(preview("local.glb"))).status).toBe(403);
  const { sessionId, ...args } = generation;
  host.confirm = async () => true;
  const submit = spyOn(TokenHub3DAdapter.prototype, "submit").mockResolvedValue("offline-chat");
  try {
    const response = await dispatch(new Request("http://fixture.invalid/experimental/extensions/call", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ extensionId: "media-generation", action: "three_d_generate", args,
        context: { workspaceId: "a", sessionId } }),
    }));
    expect(await response.json()).toMatchObject({ result: { job: { status: "queued" } } });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(checks).toBe(3);
  } finally { submit.mockRestore(); }
});

test("media requests reject extra or duplicate parameters, context overrides and malformed input", async () => {
  config.readOnly = false;
  for (const endpoint of ["models", "models?mode=bad", "jobs", "jobs?sessionId=%20", `jobs?sessionId=${"x".repeat(201)}`,
    "models?mode=text-to-3d&mode=image-to-3d", "jobs?sessionId=x&sessionId=y", "generate?service=video",
    "assets?workspaceId=b", "preview?path=x.glb&path=y.glb", "preview?path=x.glb&capability=media:model3d"]) {
    expect((await workshop(endpoint)).status).toBe(400);
  }
  for (const body of [null, [], { ...generation, sessionId: 42 }, { ...generation, sessionId: " " },
    { ...generation, service: "video" }, { ...generation, plugin: "juggle3d" }, { ...generation, capability: "media:model3d" },
    { ...generation, model: { ...generation.model, endpoint: "https://fixture.invalid" } },
    { ...generation, workspaceId: "b" }, { ...generation, messageId: "chat" }, { ...generation, prompt: "x".repeat(1025) },
    { ...generation, sourceImagePath: "both.png" }, { ...generation, mode: "image-to-3d" }]) {
    expect((await workshop("generate", "a", token, body)).status).toBe(400);
  }
});

test("workshop history returns only the latest 50 for this workspace and session, with nested fields allowlisted", async () => {
  const session = "chat";
  for (let i = 1; i <= 51; i++) job(i, `${i}.glb`, { session, image: true, credits: 0 });
  job(52, "private.glb", { session, status: "failed" });
  db!.run("UPDATE three_d_jobs SET artifact=NULL,error_code='declined',error_message='not approved' WHERE created_at=52");
  job(53, "other-workspace.glb", { session, workspace: "b" });
  job(54, "other-session.glb");
  const response = await workshop("jobs?sessionId=chat");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const model = { providerID: "private-provider", modelID };
  expect(await response.json()).toEqual({ items: [
    { id: "job-52", status: "failed", mode: "text-to-3d", model, createdAt: 52, error: { code: "declined", message: "not approved" } },
    ...Array.from({ length: 49 }, (_, index) => {
      const createdAt = 51 - index;
      return { id: `job-${createdAt}`, status: "completed", mode: "image-to-3d", model, createdAt, credits: 0,
        artifact: { path: `${createdAt}.glb`, bytes: glb.length } };
    }),
  ] });
  expect(await (await workshop("jobs?sessionId=empty")).json()).toEqual({ items: [] });
});

test("both GET routes require a client and an authorized local, canonical workspace", async () => {
  await writeFile(join(root, "ok.glb"), glb);
  for (const route of [assets, preview("ok.glb")]) {
    expect((await request(route, "a", false)).status).toBe(401);
    expect((await request(route, "unknown")).status).toBe(404);
    expect((await request(route, "remote")).status).toBe(403);
    expect((await request(route, "unauthorized")).status).toBe(403);
    expect((await request(route, "a", true, "POST")).status).toBe(404);
    expect((await request(route)).status).toBe(200);
  }
  expect(await readdir(root)).toEqual(["ok.glb"]);
  await rm(root, { recursive: true });
  await symlink(other, root, "junction");
  for (const route of [assets, preview("ok.glb")]) expect((await request(route)).status).toBe(403);
});

test("lists only this workspace's completed, present artifacts across sessions, without opening models or exposing private fields", async () => {
  await mkdir(join(root, "artifacts"));
  const path = "artifacts/first.glb";
  await writeFile(join(root, path), glb);
  await writeFile(join(root, "second.glb"), glb);
  await writeFile(join(other, "second.glb"), glb);
  job(2, "second.glb", { image: true, credits: 0 });
  job(1, path);
  job(3, "second.glb", { workspace: "b", credits: 1.5 });
  job(4, path, { status: "failed" });
  job(5, path, { status: "running" });
  job(6, "gone.glb");
  job(7, path, { bytes: 1 });
  job(8, path, { model: "https://fixture.invalid/private" });
  job(9, "https://fixture.invalid/private.glb");
  job(10, path);
  db!.run("UPDATE three_d_jobs SET artifact='{' WHERE created_at=10");
  const handle = await open(join(root, path), "r");
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const read = spyOn(prototype, "read"), readFile = spyOn(prototype, "readFile");
  try {
    expect(await (await request(assets)).json()).toEqual({ items: [
      { path: "second.glb", bytes: glb.length, createdAt: 2, modelID, mode: "image-to-3d", credits: 0 },
      { path, bytes: glb.length, createdAt: 1, modelID, mode: "text-to-3d" },
    ], truncated: false });
    expect(await (await request(assets, "b")).json()).toEqual({ items: [
      { path: "second.glb", bytes: glb.length, createdAt: 3, modelID, mode: "text-to-3d", credits: 1.5 },
    ], truncated: false });
    expect(read).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  } finally { read.mockRestore(); readFile.mockRestore(); }
});

test("counts only valid files towards 100 and truncated, paging past missing entries", async () => {
  for (let i = 0; i < 103; i++) {
    job(i, `${i}.glb`);
    if (i > 0 && i <= 100) await writeFile(join(root, `${i}.glb`), glb);
  }
  for (const truncated of [false, true]) {
    if (truncated) await writeFile(join(root, "0.glb"), glb);
    const result = await (await request(assets)).json() as { items: { createdAt: number }[]; truncated: boolean };
    expect(result.items.map(item => item.createdAt)).toEqual(Array.from({ length: 100 }, (_, i) => 100 - i));
    expect(result.truncated).toBe(truncated);
  }
});

test("previews arbitrary nested GLBs verbatim, independently of jobs and ordinary downloads", async () => {
  const path = "手工/样本 1.GLB";
  await mkdir(join(root, "手工"));
  await writeFile(join(root, path), glb);
  const response = await request(preview(path));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("model/gltf-binary");
  expect(response.headers.get("content-length")).toBe(String(glb.length));
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(glb);
  expect((await request(preview(path), "b")).status).toBe(404);
  expect(await (await request(assets)).json()).toEqual({ items: [], truncated: false });
  await writeFile(join(root, "ordinary.txt"), "fixture");
  expect(await (await request("files/raw?path=ordinary.txt")).text()).toBe("fixture");
});

test("rejects hidden, absolute, traversal, alternate stream and non-GLB paths", async () => {
  await mkdir(join(root, ".hidden"));
  for (const name of [".hidden/a.glb", ".private.glb", "a.glb", "a.gltf"]) await writeFile(join(root, name), glb);
  await writeFile(join(other, "a.glb"), glb);
  expect((await request(`${base}/preview`)).status).toBe(400);
  const invalid = ["../b/a.glb", "..\\b\\a.glb", "inside/../a.glb", ".hidden/a.glb", ".private.glb", "a.gltf",
    "/a.glb", join(root, "a.glb"), "C:a.glb", "\\\\host\\folder\\a.glb", "a:stream.glb", "a\0.glb", "NUL.glb"];
  for (const [i, path] of invalid.entries()) {
    job(i, path);
    expect((await request(preview(path))).status).toBe(400);
  }
  expect(await (await request(assets)).json()).toEqual({ items: [], truncated: false });
});

test("filters hard links and redirected directories, including aliases to hidden and external files", async () => {
  await mkdir(join(root, ".private"));
  await writeFile(join(root, ".private", "a.glb"), glb);
  await writeFile(join(other, "a.glb"), glb);
  await writeFile(join(other, "original.glb"), glb);
  await link(join(other, "original.glb"), join(root, "hard.glb"));
  await symlink(other, join(root, "outside"), "junction");
  await symlink(join(root, ".private"), join(root, "inside"), "junction");
  await symlink(other, join(root, "alias.glb"), "junction");
  const paths = ["hard.glb", "outside/a.glb", "inside/a.glb", "alias.glb"];
  if (process.platform !== "win32") {
    await symlink(join(other, "a.glb"), join(root, "soft.glb"), "file");
    paths.push("soft.glb");
  }
  for (const [i, path] of paths.entries()) {
    job(i, path);
    expect((await request(preview(path))).status).toBe(404);
  }
  expect(await (await request(assets)).json()).toEqual({ items: [], truncated: false });
});

test("does not send bytes if a second link appears while the preview handle is open", async () => {
  const file = join(root, "changing.glb");
  await writeFile(file, glb);
  const handle = await open(file, "r");
  const prototype = Object.getPrototypeOf(handle) as { read: (...args: unknown[]) => Promise<unknown> };
  await handle.close();
  const original = prototype.read;
  const read = spyOn(prototype, "read").mockImplementationOnce(async function (this: unknown, ...args) {
    const result = await original.apply(this, args);
    await link(file, join(other, "copy.glb"));
    return result;
  });
  try {
    const response = await request(preview("changing.glb"));
    expect(await readdir(other)).toEqual(["copy.glb"]);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "3d_file_not_found" });
  } finally { read.mockRestore(); }
});

test("preview accepts exactly 64 MiB and rejects one extra byte", async () => {
  const file = join(root, "large.glb");
  const max = 64 * 1024 * 1024;
  await writeFile(file, glb);
  await truncate(file, max);
  const response = await request(preview("large.glb"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-length")).toBe(String(max));
  await response.body?.cancel();
  await truncate(file, max + 1);
  expect((await request(preview("large.glb"))).status).toBe(413);
});
