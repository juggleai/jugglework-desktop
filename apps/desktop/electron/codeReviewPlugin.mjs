import { createHash } from "node:crypto";
import { lstat, mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

export const codeReviewPluginId = "code-review";
const publisher = "jugglework";
const proofDirectory = ".runtime-proof";
const maxAsset = 4 * 1024 * 1024;
const snapshotBlock = /<script id="review-snapshot" type="application\/json">[^<]*<\/script>/g;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

const fullDescriptorPath = "review-plugin.json";
const fullAssetTypes = { ...types, ".woff2": "font/woff2" };
const fullAssetBudget = 32 * 1024 * 1024;

function fullInventory(manifest) {
  const { files } = manifest;
  const seen = new Set();
  let bytes = 0;
  if (!Array.isArray(files) || files.length > 512) throw new Error("DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BUNDLE");
  for (const file of files) {
    if (!file || typeof file.path !== "string" || file.path.length > 180 || !/^(?:index\.html|review-plugin\.json|assets\/[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.(?:js|css|woff2))$/i.test(file.path) ||
      seen.has(file.path.toLowerCase()) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > maxAsset ||
      typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256) ||
      (file.path === fullDescriptorPath && file.bytes > 1024)) throw new Error("DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BUNDLE");
    seen.add(file.path.toLowerCase());
    bytes += file.bytes;
  }
  if (!files.some(file => file.path === "index.html") || !files.some(file => file.path === fullDescriptorPath) ||
    bytes > fullAssetBudget || bytes !== manifest.unpackedBytes) throw new Error("DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BUNDLE");
  return files;
}

function inventory(manifest) {
  const { files } = manifest;
  if (!Array.isArray(files) || files.length > 32 || !files.some(file => file.path === "index.html") ||
    files.some(file => !/^(?:index\.html|[a-z0-9_-]+\.(?:css|js))$/i.test(file.path) || file.bytes > maxAsset) ||
    manifest.unpackedBytes > maxAsset) throw new Error("DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BUNDLE");
  return files;
}

function withSnapshot(html, snapshot) {
  if (Array.from(html.matchAll(snapshotBlock)).length !== 1) throw new Error("DESKTOP_PLUGIN_REVIEW_ENTRY_INVALID");
  const json = JSON.stringify(snapshot).replace(/</g, "\\u003c");
  return html.replace(snapshotBlock, () => `<script id="review-snapshot" type="application/json">${json}</script>`);
}

async function writeReviewRuntimeProof(directory, manifestBytes, signature) {
  const proof = path.join(directory, proofDirectory);
  await mkdir(proof, { mode: 0o700 });
  await writeFile(path.join(proof, "release.json"), manifestBytes, { mode: 0o600, flag: "wx" });
  await writeFile(path.join(proof, "release.sig"), signature, { mode: 0o600, flag: "wx" });
  return true;
}

async function validatePreviewReviewBundle(directory, manifest) {
  const files = inventory(manifest);
  const index = await readVerifiedReviewAsset(directory, files.find(file => file.path === "index.html"));
  withSnapshot(index.toString("utf8"), { version: 1, items: [] });
}

/** Preview installer. It must not activate a full package before its bridge is available. */
export async function prepareCodeReviewInstallation(directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  if (expected.publisher !== publisher || expected.id !== codeReviewPluginId) return false;
  await validatePreviewReviewBundle(directory, verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey }));
  return writeReviewRuntimeProof(directory, manifestBytes, signature);
}

async function readBounded(file, max) {
  if (!(await lstat(file)).isFile()) throw new Error("DESKTOP_PLUGIN_INVALID_FILE");
  const fd = await open(file, "r");
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > max) throw new Error("DESKTOP_PLUGIN_INVALID_FILE");
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await fd.read({ buffer, length: buffer.length });
    if (bytesRead !== stat.size) throw new Error("DESKTOP_PLUGIN_INVALID_FILE");
    return buffer.subarray(0, bytesRead);
  } finally { await fd.close(); }
}

async function readVerifiedReviewManifest(entry, trustedPublicKey, target) {
  if (!entry?.runtimeReady) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  if (entry.publisher !== publisher || entry.id !== codeReviewPluginId || ![target, "universal"].includes(entry.target)) {
    throw new Error("DESKTOP_PLUGIN_RELEASE_MISMATCH");
  }
  const proof = path.join(entry.directory, proofDirectory);
  if (!(await lstat(proof)).isDirectory()) throw new Error("DESKTOP_PLUGIN_INVALID_PROOF");
  const [manifestBytes, signature] = await Promise.all([
    readBounded(path.join(proof, "release.json"), 2 * 1024 * 1024), readBounded(path.join(proof, "release.sig"), 64),
  ]);
  const manifest = verifyDesktopPluginManifest({ expected: entry, manifestBytes, signature, trustedPublicKey });
  if (manifest.sha256 !== entry.sha256) throw new Error("DESKTOP_PLUGIN_RELEASE_MISMATCH");
  return manifest;
}

async function readVerifiedReviewAsset(directory, file) {
  const data = await readBounded(path.join(directory, file.path), file.bytes);
  if (data.length !== file.bytes || createHash("sha256").update(data).digest("hex") !== file.sha256) {
    throw new Error("DESKTOP_PLUGIN_ASSET_MISMATCH");
  }
  return data;
}

export async function readCodeReviewAssets(entry, trustedPublicKey, target, snapshot) {
  const manifest = await readVerifiedReviewManifest(entry, trustedPublicKey, target);
  const assets = new Map();
  for (const file of inventory(manifest)) {
    const data = await readVerifiedReviewAsset(entry.directory, file);
    assets.set(`/${file.path}`, { contentType: types[path.extname(file.path).toLowerCase()], body: file.path === "index.html"
      ? withSnapshot(data.toString("utf8"), snapshot) : new Uint8Array(data) });
  }
  return assets;
}

async function readFullReviewBundle(directory, manifest) {
  const files = fullInventory(manifest);
  if (!(await lstat(path.join(directory, "assets"))).isDirectory()) throw new Error("DESKTOP_PLUGIN_INVALID_FILE");
  const descriptor = JSON.parse((await readVerifiedReviewAsset(directory, files.find(file => file.path === fullDescriptorPath))).toString("utf8"));
  if (descriptor?.kind !== "code-review-workbench" || descriptor.bridgeVersion !== 2 || descriptor.entry !== "index.html") {
    throw new Error("DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BRIDGE");
  }
  const assets = new Map();
  for (const file of files) {
    if (file.path === fullDescriptorPath) continue;
    const body = await readVerifiedReviewAsset(directory, file);
    assets.set(`/${file.path}`, { contentType: fullAssetTypes[path.extname(file.path).toLowerCase()], body: new Uint8Array(body) });
  }
  return assets;
}

/** Separate installer for a host that implements the full-review bridge. */
export async function prepareFullCodeReviewInstallation(directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  if (expected.publisher !== publisher || expected.id !== codeReviewPluginId) return false;
  const manifest = verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey });
  await readFullReviewBundle(directory, manifest);
  return writeReviewRuntimeProof(directory, manifestBytes, signature);
}

/** Determine the format from the signed inventory, never from the catalog or renderer. */
export async function prepareCompatibleCodeReviewInstallation(directory, input) {
  const { expected, manifestBytes, signature, trustedPublicKey } = input;
  if (expected.publisher !== publisher || expected.id !== codeReviewPluginId) return false;
  const manifest = verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey });
  if (manifest.files.some(file => file.path === fullDescriptorPath)) {
    await readFullReviewBundle(directory, manifest);
  } else {
    await validatePreviewReviewBundle(directory, manifest);
  }
  return writeReviewRuntimeProof(directory, manifestBytes, signature);
}

/** Load and reverify a distinct full-review format; preview IPC does not call this. */
export async function readFullCodeReviewAssets(entry, trustedPublicKey, target) {
  const manifest = await readVerifiedReviewManifest(entry, trustedPublicKey, target);
  return readFullReviewBundle(entry.directory, manifest);
}

const state = new Set(["open", "closed", "merged"]);
const relationship = new Set(["requested", "authored", "team", "reviewed", "recently_merged"]);
function displayText(value, max) {
  if (typeof value !== "string") throw new Error("DESKTOP_PLUGIN_INVALID_SNAPSHOT");
  return value.slice(0, max);
}

// Main projects again so future host UI changes cannot accidentally add credentials/URLs/IDs.
export function sanitizeReviewSnapshot(snapshot) {
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.items) || snapshot.items.length > 100) {
    throw new Error("DESKTOP_PLUGIN_INVALID_SNAPSHOT");
  }
  return { version: 1, items: snapshot.items.map(item => {
    if (!state.has(item?.state) || !relationship.has(item.relationship) || typeof item.draft !== "boolean" ||
      !Number.isSafeInteger(item.number) || item.number < 1) throw new Error("DESKTOP_PLUGIN_INVALID_SNAPSHOT");
    return { repository: displayText(item.repository, 512), number: item.number, title: displayText(item.title, 1000),
      author: displayText(item.author, 256), state: item.state, draft: item.draft, relationship: item.relationship,
      updatedAge: displayText(item.updatedAge, 128), summary: item.summary === null ? null :
        { description: displayText(item.summary?.description, 16_000) } };
  }) };
}

export function registerCodeReviewPlugin({ ipcMain, getOwner, readWorkspaceState, readPolicy, isTrustedAppUrl,
  registry, host, getTrustKey, target }) {
  let epoch = 0;
  let contextWrites = 0;
  const watched = new WeakSet();
  function invalidate() {
    epoch++;
    host.close(codeReviewPluginId);
  }

  // Revoke immediately and reject overlapping opens until the host state update finishes.
  async function changeContext(update) {
    contextWrites++;
    invalidate();
    try { return await update(); } finally { contextWrites--; }
  }

  async function authorize(workspaceId, assertCurrent) {
    assertCurrent();
    const [workspace, policy] = await Promise.all([readWorkspaceState(), readPolicy(getOwner())]);
    assertCurrent();
    if (!policy || policy.allowBuiltInExtensions === false || workspace.selectedId !== workspaceId ||
      !workspace.workspaces.some(entry => entry.id === workspaceId && entry.workspaceType === "local" &&
        !entry.hidden && !entry.fileAssistantManaged)) throw new Error("DESKTOP_PLUGIN_WORKSPACE_DENIED");
  }

  function scope(event, workspaceId) {
    const revision = epoch;
    const owner = getOwner();
    const frame = event.senderFrame;
    const initialUrl = frame?.url;
    const assertCurrent = () => {
      if (contextWrites || revision !== epoch || !owner || owner !== getOwner() || owner.isDestroyed() ||
        event.sender !== owner.webContents || !frame || frame !== owner.webContents.mainFrame || frame.isDestroyed() ||
        frame.url !== initialUrl || !isTrustedAppUrl(initialUrl)) throw new Error("DESKTOP_PLUGIN_UNTRUSTED_CONTEXT");
      const match = new URL(initialUrl).hash.match(/^#\/workspace\/([^/]+)\/reviews(?:\/[^/?]+)?\/?(?:\?.*)?$/);
      if (typeof workspaceId !== "string" || !match || decodeURIComponent(match[1]) !== workspaceId) {
        throw new Error("DESKTOP_PLUGIN_WORKSPACE_DENIED");
      }
    };
    assertCurrent();
    if (!watched.has(event.sender)) {
      watched.add(event.sender);
      event.sender.on("did-start-navigation", (details, _url, _inPlace, isMainFrame) => {
        if (details.isMainFrame ?? isMainFrame) invalidate();
      });
      event.sender.on("did-navigate-in-page", (details, _url, isMainFrame) => {
        if (details.isMainFrame ?? isMainFrame) invalidate();
      });
      event.sender.on("render-process-gone", invalidate);
      event.sender.once("destroyed", invalidate);
    }
    return { owner, assertCurrent };
  }

  ipcMain.handle("jugglework:code-review-plugin:available", async (event, workspaceId) => {
    try {
      const { assertCurrent } = scope(event, workspaceId);
      await authorize(workspaceId, assertCurrent);
      const entry = getTrustKey() && await registry.resolve(publisher, codeReviewPluginId);
      assertCurrent();
      return Boolean(entry && entry.runtimeReady);
    } catch { return false; }
  });
  ipcMain.handle("jugglework:code-review-plugin:open", async (event, workspaceId, snapshot) => {
    const { owner, assertCurrent } = scope(event, workspaceId);
    await authorize(workspaceId, assertCurrent);
    const sanitized = sanitizeReviewSnapshot(snapshot);
    const entry = await registry.resolve(publisher, codeReviewPluginId);
    const assets = await readCodeReviewAssets(entry, getTrustKey(), target, sanitized);
    await authorize(workspaceId, assertCurrent);
    await host.open({ id: codeReviewPluginId, title: "Code Review — Read-only preview", owner, assets, assertCurrent });
  });

  return { invalidate, changeContext };
}
