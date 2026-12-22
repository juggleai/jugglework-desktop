import { randomUUID } from "node:crypto";

const prefix = "jugglework:code-review-workbench-host:";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const denied = () => new Error("DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED");

export function registerCodeReviewWorkbenchIPC({ ipcMain, workbench, getOwner, isTrustedAppUrl,
  readWorkspaceState, readPolicy, isBlocked }) {
  let active;
  function invalidate() {
    const state = active;
    active = undefined;
    workbench.invalidate();
    state?.cleanup();
    for (const pending of state?.pending.values() ?? []) pending.reject(denied());
  }

  function assertSender(event) {
    const owner = getOwner();
    const frame = event.senderFrame;
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || !frame || frame.isDestroyed() ||
        frame !== owner.webContents.mainFrame || !isTrustedAppUrl(frame.url)) throw denied();
    return { owner, frame };
  }

  ipcMain.handle(`${prefix}mount`, async (event, input) => {
    const { owner, frame } = assertSender(event);
    const { mountId, workspaceId, reviewId, bounds } = input ?? {};
    const url = frame.url;
    const route = new URL(url).hash.match(/^#\/workspace\/([^/?]+)\/reviews(?:\/([^/?]+))?\/?(?:\?.*)?$/);
    if (typeof mountId !== "string" || !uuid.test(mountId) || !route || decodeURIComponent(route[1]) !== workspaceId ||
        (route[2] ? decodeURIComponent(route[2]) : null) !== reviewId) throw denied();
    if (isBlocked()) throw denied();
    invalidate();
    const contents = owner.webContents;
    const onNavigation = (details, _url, _inPlace, main) => { if (details.isMainFrame ?? main) invalidate(); };
    const state = { mountId, pending: new Map(), cleanup() {
      contents.removeListener("did-start-navigation", onNavigation);
      contents.removeListener("render-process-gone", invalidate);
      contents.removeListener("destroyed", invalidate);
    } };
    active = state;
    contents.on("did-start-navigation", onNavigation);
    contents.once("render-process-gone", invalidate);
    contents.once("destroyed", invalidate);
    function assertScope() {
      if (active !== state || isBlocked() || owner !== getOwner() || contents.isDestroyed() || frame.isDestroyed() ||
          contents.mainFrame !== frame || frame.url !== url) throw denied();
    }
    async function authorize() {
      assertScope();
      const [workspace, policy] = await Promise.all([readWorkspaceState(), readPolicy(owner)]);
      assertScope();
      if (!policy || policy.allowBuiltInExtensions === false || workspace.selectedId !== workspaceId ||
          !workspace.workspaces.some(entry => entry.id === workspaceId && entry.workspaceType === "local" &&
            !entry.hidden && !entry.fileAssistantManaged)) throw new Error("DESKTOP_PLUGIN_WORKSPACE_DENIED");
    }
    state.assertScope = assertScope;
    try {
      await authorize();
      state.mount = await workbench.mount({ owner, bounds, assertScope, async dispatch(request, context) {
        await authorize();
        context.assertCurrent();
        if (request?.method === "bootstrap" && Object.keys(request).length === 1) return { workspaceId, reviewId };
        const requestId = randomUUID();
        const result = await new Promise((resolve, reject) => {
          const abort = () => reject(denied());
          const timer = setTimeout(() => reject(new Error("DESKTOP_PLUGIN_REVIEW_TIMEOUT")), 90_000);
          state.pending.set(requestId, { resolve, reject, cleanup() {
            clearTimeout(timer);
            context.signal.removeEventListener("abort", abort);
          } });
          context.signal.addEventListener("abort", abort, { once: true });
          frame.send(`${prefix}request`, { mountId, requestId, input: request });
        }).finally(() => {
          state.pending.get(requestId)?.cleanup();
          state.pending.delete(requestId);
        });
        await authorize();
        return result;
      } });
      assertScope();
    } catch (error) {
      if (active === state) invalidate();
      throw error;
    }
  });

  ipcMain.handle(`${prefix}close`, (event, mountId) => {
    assertSender(event);
    if (active?.mountId === mountId) invalidate();
  });
  ipcMain.handle(`${prefix}bounds`, (event, mountId, bounds) => {
    assertSender(event);
    if (active?.mountId !== mountId) throw denied();
    active.assertScope();
    active.mount?.setBounds(bounds);
  });
  ipcMain.handle(`${prefix}reply`, (event, input) => {
    assertSender(event);
    const { mountId, requestId, result, error } = input ?? {};
    if (!active || typeof mountId !== "string" || active.mountId !== mountId || typeof requestId !== "string") throw denied();
    active.assertScope();
    const pending = active.pending.get(requestId);
    if (!pending) return;
    if (typeof error === "string") pending.reject(new Error(error.slice(0, 512)));
    else pending.resolve(result);
  });
  return { invalidate };
}
