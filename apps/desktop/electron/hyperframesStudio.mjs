const maxPreview = 16 * 1024 * 1024;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const scopeKeys = ['workspaceId', 'sessionId'];
const studioKeys = [...scopeKeys, 'action', 'turnId', 'projectId', 'revision'];
function check(ok) {
  if (!ok) throw new Error('HYPERFRAMES_STUDIO_DENIED');
}

function checkId(id) {
  check(typeof id === 'string' && /^[\w-][\w.-]{0,255}$/.test(id));
}

function projectRef({ turnId, projectId, revision }, token = '') {
  checkId(turnId);
  check(typeof projectId === 'string' && uuid.test(projectId));
  check(Number.isSafeInteger(revision) && revision > 0);
  check(!token || (!turnId.includes(token) && !projectId.includes(token)));
  return { turnId, projectId, revision };
}

function parseInput(raw, sync) {
  const keys = sync ? scopeKeys : studioKeys;
  check(raw && !Array.isArray(raw) && Object.keys(raw).length === keys.length && keys.every(k => Object.hasOwn(raw, k)));
  const { workspaceId, sessionId } = raw;
  checkId(workspaceId);
  checkId(sessionId);
  if (sync) return { workspaceId, sessionId };
  check(['preview', 'export', 'source'].includes(raw.action));
  return { action: raw.action, workspaceId, sessionId, ...projectRef(raw) };
}

async function readResult(response, input, token) {
  const limit = ['preview', 'source'].includes(input.action) ? maxPreview : 4096;
  check(response.ok && !response.redirected && /^application\/json(?:;|$)/i.test(response.headers.get('content-type')) &&
    Number(response.headers.get('content-length')) <= limit);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= limit);
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  const { action, turnId, projectId, revision } = input;
  if (!action) {
    check(typeof data.changed === 'boolean');
    return { changed: data.changed, current: data.current === null ? null : projectRef(data.current, token) };
  }
  if (action === 'source') {
    check(typeof data.html === 'string' && !data.html.includes(token));
    return { html: data.html };
  }
  if (action === 'preview') {
    const current = projectRef(data, token);
    check(current.projectId === projectId);
    const { width, height, duration, fps, frames } = data;
    check([width, height].every(n => Number.isSafeInteger(n) && n > 0) &&
      [duration, fps].every(n => Number.isFinite(n) && n > 0) && Array.isArray(frames) && frames.length &&
      frames.every(s => typeof s === 'string' && s.startsWith('/9j/') && !s.includes(token) &&
        Buffer.from(s, 'base64').toString('base64') === s));
    return { ...current, width, height, duration, fps, frames };
  }
  const { kind, path, sha256 } = data;
  const prefix = `artifacts/hyperframes-${projectId}-r${revision}-`;
  check(kind === 'hyperframes-video' && data.turnId === turnId && data.projectId === projectId && data.revision === revision &&
    typeof path === 'string' && path.startsWith(prefix) && path.endsWith('.mp4') && uuid.test(path.slice(prefix.length, -4)) &&
    typeof sha256 === 'string' && /^[a-f0-9]{64}$/i.test(sha256) &&
    !path.includes(token) && !sha256.includes(token));
  return { kind, turnId, projectId, revision, path, sha256 };
}

export function registerHyperframesStudio({ ipcMain, dialog, getOwner, isTrustedAppUrl, allowed, authorize,
  readWorkspaceState, access, fetchImpl = fetch }) {
  const pending = new Set();
  const submitted = new Set();
  let exporting = false;
  function invalidate() {
    for (const controller of pending) controller.abort();
  }

  async function invoke(event, raw, sync) {
    const input = parseInput(raw, sync);
    const { workspaceId, sessionId } = input;
    const key = JSON.stringify(input);
    const exportingNow = 'action' in input && input.action === 'export';
    const owner = getOwner();
    const contents = owner.webContents;
    const frame = event.senderFrame;
    const url = frame.url;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const navigation = (details, _url, _inPlace, main) => {
      if (details.isMainFrame ?? main) abort();
    };
    function assertCaller() {
      check(!controller.signal.aborted && owner === getOwner() && !owner.isDestroyed() && !contents.isDestroyed() &&
        event.sender === contents && frame === contents.mainFrame && !frame.isDestroyed() && frame.url === url &&
        contents.getURL() === url && isTrustedAppUrl(url) && allowed() && !contents.isDevToolsOpened() && !contents.debugger.isAttached());
    }
    assertCaller();
    const route = new URL(url).hash.match(/^#\/workspace\/([^/?]+)\/session\/([^/?]+)\/?(?:\?.*)?$/);
    check(route && decodeURIComponent(route[1]) === workspaceId && decodeURIComponent(route[2]) === sessionId);
    const initial = access(workspaceId);
    check(initial?.server && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(initial.baseUrl) && initial.hostToken);
    async function reauthorize() {
      assertCaller();
      const [state] = await Promise.all([readWorkspaceState(), authorize(event)]);
      assertCaller();
      check(state.selectedId === workspaceId && (!state.activeId || state.activeId === workspaceId) &&
        state.workspaces.some(w => w.id === workspaceId && w.workspaceType === 'local' && !w.hidden && !w.fileAssistantManaged));
      const current = access(workspaceId);
      check(current?.server === initial.server && current.baseUrl === initial.baseUrl && current.hostToken === initial.hostToken);
    }
    if (exportingNow) {
      check(!exporting && !submitted.has(key));
      exporting = true;
    }
    pending.add(controller);
    const listeners = [['did-start-navigation', navigation], ['destroyed', abort], ['render-process-gone', abort], ['devtools-opened', abort]];
    try {
      for (const [name, fn] of listeners) contents.on(name, fn);
      await reauthorize();
      if (exportingNow) {
        const { turnId, projectId } = input;
        assertCaller();
        const answer = await dialog.showMessageBox(owner, {
          type: 'question', message: '导出 HyperFrames 视频？',
          detail: `项目：${projectId}\n工作区：${workspaceId}\n会话：${sessionId}\n轮次：${turnId}`,
          buttons: ['取消', '导出'], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (answer.response !== 1) return { cancelled: true };
        await reauthorize();
      }
      assertCaller();
      // A lost response does not imply the server failed to publish the artifact.
      if (exportingNow) submitted.add(key);
      const path = sync ? '/hyperframes/sync-history' : '/hyperframes/studio';
      const response = await fetchImpl(new URL(path, initial.baseUrl), {
        method: 'POST', redirect: 'error', credentials: 'omit', body: key,
        headers: { 'Content-Type': 'application/json', 'X-JuggleWork-Host-Token': initial.hostToken },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(310_000)]),
      });
      if (exportingNow && !response.ok) submitted.delete(key);
      const result = await readResult(response, input, initial.hostToken);
      await reauthorize();
      assertCaller();
      return result;
    } finally {
      pending.delete(controller);
      if (exportingNow) exporting = false;
      abort();
      for (const [name, fn] of listeners) contents.removeListener(name, fn);
    }
  }
  for (const channel of ['studio', 'sync-history']) {
    ipcMain.handle(`jugglework:hyperframes:${channel}`, async (event, input) => {
      try { return await invoke(event, input, channel === 'sync-history'); }
      catch { throw new Error('HYPERFRAMES_STUDIO_UNAVAILABLE'); }
    });
  }
  return { invalidate };
}
