import { randomUUID } from "node:crypto";
import { readWorkshopModule } from "./juggle3DPlugin.mjs";
import { isWorkshopId, isWorkshopVersion, workshopModules } from "./juggle3DDeclaration.mjs";

const scheme = "jw-workshop";
const registrations = new WeakSet();
export function registerWorkshopScheme(protocol, { browserPreviewScheme = undefined, canaryScheme = undefined } = {}) {
  if (registrations.has(protocol)) return;
  /** @type {Array<{scheme: string, privileges: Record<string, boolean>}>} */
  const schemes = [{ scheme, privileges: {
    standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
  } }];
  if (canaryScheme) schemes.push({ scheme: canaryScheme, privileges: { standard: true, stream: true } });

  // Electron permits one pre-ready call across all schemes.
  if (browserPreviewScheme) schemes.push(browserPreviewScheme);
  protocol.registerSchemesAsPrivileged(schemes);
  registrations.add(protocol);
}

const lifetime = 15_000;
const denied = () => Error("DESKTOP_PLUGIN_POLICY_DENIED");

// No directory mapping. Each main-frame request grants a short-lived, one-use
// URL for exactly one verified module. Never evaluate downloaded JS in Node.
export function serveWorkshopModules({ ipcMain, protocol, authorize, options, isBlocked = () => false,
  getOwner = undefined, isTrustedAppUrl = undefined, readModule = readWorkshopModule, now = () => performance.now() }) {
  const pending = new Map();
  const active = new Set();

  function revoke(ticket) {
    active.delete(ticket);
    pending.delete(ticket.url);
    clearTimeout(ticket.timer);
  }

  function assertCurrent(ticket) {
    const { event, sender, frame } = ticket;
    const owner = getOwner?.();
    if (!active.has(ticket) || isBlocked() || !sender || sender.isDestroyed() || !frame ||
        (getOwner && (!owner || owner.isDestroyed() || owner.webContents !== sender)) ||
        frame.isDestroyed() || frame.detached || sender !== event.sender || frame !== event.senderFrame ||
        frame !== sender.mainFrame || (isTrustedAppUrl && !isTrustedAppUrl(frame.url)) ||
        now() >= ticket.expires) throw denied();
  }

  async function installation({ id, version }, registry = undefined) {
    let entry;
    try {
      entry = await (registry ?? options(id).registry).resolve("jugglework", id);
    } catch {
      // IPC errors must not disclose local paths from options or the registry.
      throw Error("DESKTOP_PLUGIN_NOT_INSTALLED");
    }
    if (entry?.publisher !== "jugglework" || entry.id !== id || entry.target !== "universal" ||
        entry.runtimeReady !== true || entry.enabled !== true || entry.version !== version) {
      throw Error("DESKTOP_PLUGIN_NOT_INSTALLED");
    }
    return entry;
  }

  ipcMain.handle("jugglework:desktop-plugin:workshop-module", async (event, id, version, name) => {
    if (!isWorkshopId(id) || !isWorkshopVersion(version) || !workshopModules.includes(name)) throw Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
    if (active.size >= 32) throw Error("DESKTOP_PLUGIN_BUSY");
    const ticket = { event, sender: event.sender, frame: event.senderFrame, id, version, name, expires: Infinity };
    active.add(ticket);
    try {
      assertCurrent(ticket);
      if (await authorize(event) === false) throw denied();
      assertCurrent(ticket);
      const { directory, sha256 } = await installation(ticket);
      assertCurrent(ticket);
      const url = `${scheme}://${id}/${randomUUID()}/${name}`;
      const timer = setTimeout(() => revoke(ticket), lifetime);
      timer.unref();
      Object.assign(ticket, { url, directory, sha256, timer, expires: now() + lifetime });
      pending.set(url, ticket);
      return url;
    } catch (error) {
      revoke(ticket);
      throw error;
    }
  });
  protocol.handle(scheme, async request => {
    const ticket = pending.get(request.url);
    if (!ticket || request.method !== "GET") return new Response(null, { status: 404 });
    pending.delete(request.url);
    clearTimeout(ticket.timer);
    try {
      assertCurrent(ticket);
      const origin = request.headers.get("Origin");
      const app = new URL(ticket.frame.url);
      const expected = ticket.frame.origin || app.origin;
      // Chromium can serialize a local file origin as either file:// or null.
      if (origin !== null && origin !== expected &&
          !(app.protocol === "file:" && (origin === "null" || origin === "file://"))) throw denied();
      if (await authorize(ticket.event) === false) throw denied();
      assertCurrent(ticket);
      const installed = options(ticket.id);
      const bytes = await readModule(installed, ticket.id, ticket.version, ticket.name);
      assertCurrent(ticket);
      if (await authorize(ticket.event) === false) throw denied();
      assertCurrent(ticket);
      const current = await installation(ticket, installed.registry);
      assertCurrent(ticket);
      if (ticket.directory !== current.directory || ticket.sha256 !== current.sha256) throw denied();
      return new Response(new Uint8Array(bytes), { headers: {
        "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": origin ?? expected,
      } });
    } catch { return new Response(null, { status: 403 }); }
    finally { revoke(ticket); }
  });
  return (id = undefined) => {
    // Also revoke requests paused in authorization or verification, even if the
    // same version has already been enabled again by the time they resume.
    for (const ticket of active) if (id === undefined || ticket.id === id) revoke(ticket);
  };
}
