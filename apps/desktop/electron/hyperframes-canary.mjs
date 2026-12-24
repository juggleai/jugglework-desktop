import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";
import { writeAtomicFile } from "./workflow-files.mjs";

export const canaryScheme = "jugglework-hyperframes-canary";
export const canaryReadinessChannel = "jugglework:hyperframes-canary:readiness";
export const canarySessionChannel = "jugglework:hyperframes-canary:session";
export const referenceSha256 = "a8dd762f395c11f7eb82f2ee43de8d3af35fb0fb05e35f25ada1c8c1f4fdb076";
const referenceSize = 7481;
const digest = data => createHash("sha256").update(data).digest("hex");
const scopeId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

export function readHyperframesCanaryConfig({ env, isPackaged, userData }) {
  const startUrl = env.JUGGLEWORK_ELECTRON_START_URL?.trim();
  let devAppUrl;
  if (isPackaged) {
    if (env.JUGGLEWORK_HYPERFRAMES_CANARY !== "1" || startUrl || env.ELECTRON_START_URL?.trim()) return null;
  } else {
    if (env.JUGGLEWORK_DEV_MODE !== "1" || env.ELECTRON_START_URL?.trim() ||
        env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT !== "0" || !startUrl) return null;
    try {
      const url = new URL(startUrl);
      if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
          !url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
      devAppUrl = url.href;
    } catch { return null; }
  }
  const workspaceId = env.JUGGLEWORK_HYPERFRAMES_CANARY_WORKSPACE_ID;
  const sessionId = env.JUGGLEWORK_HYPERFRAMES_CANARY_SESSION_ID;
  const referencePath = env.JUGGLEWORK_HYPERFRAMES_CANARY_REFERENCE_MP4;
  const savePath = env.JUGGLEWORK_HYPERFRAMES_CANARY_SAVE_PATH;
  if (!isPackaged && devAppUrl && env.JUGGLEWORK_HYPERFRAMES_DEV_REFERENCE?.length === Math.ceil(referenceSize / 3) * 4) {
    const bytes = Buffer.from(env.JUGGLEWORK_HYPERFRAMES_DEV_REFERENCE, "base64");
    if (bytes.length !== referenceSize || digest(bytes) !== referenceSha256) return null;
    return { userData: path.resolve(userData), devAppUrl, fixtureBase64: env.JUGGLEWORK_HYPERFRAMES_DEV_REFERENCE,
      workspaceId: undefined, sessionId: undefined, referencePath: undefined, savePath: undefined };
  }
  if (!isPackaged && (env.JUGGLEWORK_HYPERFRAMES_DEV_CANARY !== "1" || env.JUGGLEWORK_HYPERFRAMES_CANARY === "1")) return null;
  const profile = env.JUGGLEWORK_ELECTRON_USERDATA?.trim();
  if (!profile || !path.isAbsolute(profile) || path.resolve(profile) !== path.resolve(userData) ||
      !/^hyperframes-canary-[a-zA-Z0-9_-]+$/.test(path.basename(profile)) ||
      !scopeId(workspaceId) || !scopeId(sessionId) || !referencePath || !path.isAbsolute(referencePath) ||
      (savePath !== undefined && (!path.isAbsolute(savePath) || path.extname(savePath).toLowerCase() !== ".mp4" ||
        path.resolve(savePath) === path.resolve(referencePath)))) return null;
  return { workspaceId, sessionId, referencePath, savePath, userData: path.resolve(userData), devAppUrl, fixtureBase64: undefined };
}

async function readBoundedFile(file, maxBytes) {
  const before = await lstat(file);
  if (!before.isFile() || before.size > maxBytes) throw new Error("Not a bounded regular file");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) throw new Error("File changed");
    const data = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < data.length) {
      const { bytesRead } = await handle.read(data, used, data.length - used, used);
      if (!bytesRead) return data.subarray(0, used);
      used += bytesRead;
    }
    throw new Error("File too large");
  } finally {
    await handle.close();
  }
}

async function readReference(file) {
  const bytes = await readBoundedFile(file, referenceSize);
  if (bytes.length !== referenceSize || digest(bytes) !== referenceSha256) throw new Error("Reference mismatch");
  return bytes;
}

function isTrusted({ contents, frame }, owner, appUrl) {
  if (!owner || owner.isDestroyed() || contents !== owner.webContents || contents.isDestroyed() ||
      !frame || frame !== contents.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    url.hash = ""; // Packaged App uses hash routing.
    return url.href === appUrl;
  } catch { return false; }
}

function rangeFor(header, length) {
  if (header === null) return [0, length - 1];
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(length - 1, Number(match[2])) : length - 1;
  return start <= end ? [start, end] : null;
}

export function registerHyperframesCanary({ config, appUrl, getOwner, ipcMain, showSaveDialog }) {
  let preview;
  const pendingProjects = new Map();
  let saving = false;
  let generation = 0;
  let installed = false;
  const trusted = (contents, frame) => isTrusted({ contents, frame }, getOwner(), appUrl);
  function authorize(event, operationGeneration = generation) {
    if (!trusted(event.sender, event.senderFrame) || operationGeneration !== generation) {
      throw new Error("HYPERFRAMES_CANARY_SENDER_DENIED");
    }
  }
  const invalidate = () => { generation++; preview = undefined; };
  const currentScope = frame => {
    if (!config.fixtureBase64) return { workspaceId: config.workspaceId, sessionId: config.sessionId };
    const hash = new URL(frame.url).hash;
    const match = /^#\/workspace\/([a-zA-Z0-9_-]{1,128})\/session\/([a-zA-Z0-9_-]{1,128})(?:\?[^#]*)?$/.exec(hash);
    return match ? { workspaceId: match[1], sessionId: match[2] } : null;
  };
  const sameScope = (a, b) => !!a && !!b && a.workspaceId === b.workspaceId && a.sessionId === b.sessionId;
  const referenceBytes = () => config.fixtureBase64 ? Buffer.from(config.fixtureBase64, "base64") : readReference(config.referencePath);

  async function loadProject({ workspaceId, sessionId }, create = false) {
    const stateDir = path.join(config.userData, "hyperframes-canary");
    if (!(await lstat(config.userData)).isDirectory()) throw new Error("Invalid canary profile");
    if (create) await mkdir(stateDir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const scope = { kind: "local-hyperframes-canary", workspaceId, sessionId, sha256: referenceSha256, revision: 1 };
    const stateFile = path.join(stateDir, `${digest(JSON.stringify([workspaceId, sessionId]))}.json`);
    let record;
    try {
      if (!(await lstat(stateDir)).isDirectory()) throw new Error("Invalid canary state directory");
      record = JSON.parse((await readBoundedFile(stateFile, 4096)).toString("utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (!create) return null;
      record = { ...scope, projectId: `hyperframes-canary-${randomUUID()}` };
      await writeAtomicFile(stateFile, JSON.stringify(record));
    }
    if (!Object.entries(scope).every(([key, value]) => record?.[key] === value) ||
        typeof record.projectId !== "string" || !/^hyperframes-canary-[a-f0-9-]{36}$/.test(record.projectId)) {
      throw new Error("Invalid canary project");
    }
    return { projectId: record.projectId, revision: record.revision };
  }

  ipcMain.handle(canaryReadinessChannel, async event => {
    authorize(event);
    if (!installed) return { ready: false };
    const scope = currentScope(event.senderFrame);
    if (!scope) return { ready: false };
    const current = generation;
    let projectType;
    try {
      if (!(await lstat(config.userData)).isDirectory()) return { ready: false };
      await referenceBytes();
      if (config.fixtureBase64 && await loadProject(scope)) projectType = "hyperframes";
    } catch { return { ready: false }; }
    authorize(event, current);
    if (!sameScope(scope, currentScope(event.senderFrame))) return { ready: false };
    return { ready: true, mode: config.devAppUrl ? "local-dev-canary" : "local-packaged-canary", ...scope, sha256: referenceSha256,
      ...(config.fixtureBase64 ? { projectType: projectType ?? null } : {}) };
  });

  ipcMain.handle(canarySessionChannel, async (event, args) => {
    authorize(event);
    if (!installed) throw new Error("HYPERFRAMES_CANARY_UNAVAILABLE");
    const scope = currentScope(event.senderFrame);
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(key => !["workspaceId", "sessionId", "action", "proofId", "sha256"].includes(key)) ||
        !sameScope(args, scope)) throw new Error("HYPERFRAMES_CANARY_SCOPE_DENIED");
    const current = generation;
    const recheck = () => {
      authorize(event, current);
      if (!sameScope(scope, currentScope(event.senderFrame))) throw new Error("HYPERFRAMES_CANARY_SCOPE_DENIED");
    };
    if (args.action === "create" && config.fixtureBase64) {
      const key = JSON.stringify(scope);
      if (!pendingProjects.has(key)) pendingProjects.set(key, loadProject(scope, true).finally(() => pendingProjects.delete(key)));
      await pendingProjects.get(key);
      recheck();
      return { projectType: "hyperframes" };
    }
    if (args.action === "restore") {
      let bytes, project;
      try {
        bytes = await referenceBytes();
        const key = JSON.stringify(scope);
        if (config.fixtureBase64) project = await loadProject(scope);
        else {
          if (!pendingProjects.has(key)) pendingProjects.set(key, loadProject(scope, true).finally(() => pendingProjects.delete(key)));
          project = await pendingProjects.get(key);
        }
        if (!project) throw new Error("No HyperFrames project");
      } catch { throw new Error("HYPERFRAMES_CANARY_RESTORE_FAILED"); }
      recheck();
      const proofId = randomUUID();
      const previewUrl = `${canaryScheme}://preview/${proofId}.mp4`;
      const result = { ...project, proofId, sha256: referenceSha256, previewUrl };
      preview = { result, scope, bytes, served: new Uint8Array(bytes.length), remaining: bytes.length };
      return result;
    }
    if (args.action !== "save") throw new Error("HYPERFRAMES_CANARY_ACTION_DENIED");
    const candidate = preview;
    if (!candidate || !sameScope(candidate.scope, scope) || candidate.remaining || args.proofId !== candidate.result.proofId ||
        args.sha256 !== referenceSha256 || digest(candidate.bytes) !== args.sha256) {
      throw new Error("HYPERFRAMES_CANARY_PREVIEW_PROOF_REQUIRED");
    }
    if (saving) throw new Error("HYPERFRAMES_CANARY_SAVE_BUSY");
    saving = true;
    try {
      const target = config.savePath ?? (await showSaveDialog(getOwner()));
      recheck();
      if (preview !== candidate) throw new Error("HYPERFRAMES_CANARY_PREVIEW_EXPIRED");
      if (!target) return { saved: false };
      try {
        if (!path.isAbsolute(target) || path.extname(target).toLowerCase() !== ".mp4") throw new Error("Invalid save target");
        const destination = path.join(await realpath(path.dirname(target)), path.basename(target));
        if (config.referencePath) {
          const reference = path.join(await realpath(path.dirname(config.referencePath)), path.basename(config.referencePath));
          if (destination === reference) throw new Error("Invalid save target");
        }
        recheck();
        if (preview !== candidate) throw new Error("Expired preview");
        await writeAtomicFile(destination, candidate.bytes);
      } catch { throw new Error("HYPERFRAMES_CANARY_SAVE_FAILED"); }
      return { saved: true, sha256: referenceSha256 };
    } finally { saving = false; }
  });

  return {
    attach(window) {
      if (!config) return;
      const contents = window.webContents;
      invalidate();
      contents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) invalidate(); });
      contents.on("render-process-gone", invalidate);
      contents.on("destroyed", invalidate);
      if (installed) return;
      const { protocol, webRequest } = contents.session;
      webRequest.onBeforeRequest({ urls: [`${canaryScheme}://preview/*`] }, (details, reply) => {
        reply({ cancel: !trusted(details.webContents, details.frame) || details.resourceType !== "media" ||
          details.method !== "GET" || details.url !== preview?.result.previewUrl || !sameScope(preview?.scope, currentScope(details.frame)) });
      });
      protocol.handle(canaryScheme, request => {
        const candidate = preview;
        if (!candidate || request.url !== candidate.result.previewUrl || request.method !== "GET") return new Response(null, { status: 404 });
        const { bytes } = candidate;
        const range = request.headers.get("range");
        const bounds = rangeFor(range, bytes.length);
        if (!bounds) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${bytes.length}` } });
        const [start, end] = bounds;
        const headers = {
          "Content-Type": "video/mp4", "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes",
          "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
          ...(range !== null ? { "Content-Range": `bytes ${start}-${end}/${bytes.length}` } : {}),
        };
        // Evidence of serving the complete verified asset via media requests, not of human playback.
        for (let i = start; i <= end; i++) {
          if (!candidate.served[i]) { candidate.served[i] = 1; candidate.remaining--; }
        }
        return new Response(bytes.subarray(start, end + 1), { status: range !== null ? 206 : 200, headers });
      });
      installed = true;
    },
  };
}
