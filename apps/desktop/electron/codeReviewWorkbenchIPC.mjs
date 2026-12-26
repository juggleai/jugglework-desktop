import { randomUUID } from "node:crypto";

const prefix = "jugglework:code-review-workbench-host:";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const denied = () => new Error("DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED");
function reviewLayout(value) {
  if (typeof value?.sidebarOpen !== "boolean" || !Number.isSafeInteger(value.sidebarWidth) || value.sidebarWidth < 0 || value.sidebarWidth > 2000) {
    throw new Error("DESKTOP_PLUGIN_INVALID_LAYOUT");
  }
  return { sidebarOpen: value.sidebarOpen, sidebarWidth: value.sidebarWidth };
}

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
    const { mountId, workspaceId, reviewId, bounds, layout } = input ?? {};
    const url = frame.url;
    const route = new URL(url).hash.match(/^#\/workspace\/([^/?]+)\/reviews(?:\/([^/?]+))?\/?(?:\?.*)?$/);
    if (typeof mountId !== "string" || !uuid.test(mountId) || !route || decodeURIComponent(route[1]) !== workspaceId ||
        (route[2] ? decodeURIComponent(route[2]) : null) !== reviewId) throw denied();
    if (isBlocked()) throw denied();
    const initialLayout = reviewLayout(layout);
    invalidate();
    const contents = owner.webContents;
    const onNavigation = (details, _url, _inPlace, main) => { if (details.isMainFrame ?? main) invalidate(); };
    const state = { mountId, layout: initialLayout, pending: new Map(), cleanup() {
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
        if (request?.method === "bootstrap" && Object.keys(request).length === 1) return { workspaceId, reviewId, layout: state.layout };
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
  ipcMain.handle(`${prefix}bounds`, (event, mountId, bounds, layout) => {
    assertSender(event);
    if (active?.mountId !== mountId) throw denied();
    active.assertScope();
    const next = reviewLayout(layout);
    active.mount?.setBounds(bounds);
    if (active.layout.sidebarOpen !== next.sidebarOpen || active.layout.sidebarWidth !== next.sidebarWidth) {
      active.layout = next;
      active.mount?.contents.send(`${prefix}layout`, next);
    }
  });
  ipcMain.handle(`${prefix}rail-hint`, (event, mountId, hint) => {
    assertSender(event);
    if (!active || active.mountId !== mountId) throw denied();
    active.assertScope();
    if (hint !== null && (typeof hint?.label !== "string" || !hint.label || hint.label.length > 256 ||
      !Number.isSafeInteger(hint.centerY) || typeof hint.dark !== "boolean")) return;
    active.mount?.contents.send(`${prefix}rail-hint`, hint === null ? null : {
      label: hint.label, centerY: hint.centerY, dark: hint.dark,
    });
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
