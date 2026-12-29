import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHyperframesStudio } from './hyperframesStudio.mjs';

const projectId = '11111111-1111-4111-8111-111111111111';
const scope = { workspaceId: 'ws', sessionId: 'ses' };
const current = { turnId: 'later', projectId, revision: 5 };
const input = { action: 'export', workspaceId: 'ws', sessionId: 'ses', turnId: 'msg', projectId, revision: 3 };
const video = { kind: 'hyperframes-video', turnId: 'msg', projectId, revision: 3,
  path: `artifacts/hyperframes-${projectId}-r3-${projectId}.mp4`, sha256: 'a'.repeat(64) };
const denied = /HYPERFRAMES_STUDIO_UNAVAILABLE/;
function fixture() {
  const frame = { url: 'http://localhost:5173/#/workspace/ws/session/ses', isDestroyed: () => false };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, getURL: () => frame.url,
    isDestroyed: () => false, isDevToolsOpened: () => false, debugger: { isAttached: () => false } });
  const owner = { webContents: contents, isDestroyed: () => false };
  const event = { sender: contents, senderFrame: frame };
  const state = { selectedId: 'ws', workspaces: [{ id: 'ws', workspaceType: 'local' }] };
  const f = { event, contents, state, calls: [], dialogs: [], permitted: true,
    access: { server: {}, baseUrl: 'http://127.0.0.1:12345', hostToken: 'mock-only' },
    answer: () => ({ response: 1 }), respond: () => Response.json(video) };
  const bridge = registerHyperframesStudio({
    ipcMain: { handle(channel, handler) {
      if (channel === 'jugglework:hyperframes:sync-history') f.sync = patch => handler(event, { ...scope, ...patch });
      else {
        assert.equal(channel, 'jugglework:hyperframes:studio');
        f.raw = request => handler(event, request);
        f.run = patch => handler(event, { ...input, ...patch });
      }
    } },
    getOwner: () => owner, allowed: () => true, isTrustedAppUrl: url => url.startsWith('http://localhost:5173/#'),
    authorize: () => { if (!f.permitted) throw Error('private'); }, readWorkspaceState: () => state,
    access: () => f.access, dialog: { showMessageBox(parent, options) {
      assert.equal(parent, owner); f.dialogs.push(options); return f.answer();
    } },
    async fetchImpl(url, options) { f.calls.push({ url: url.href, ...options }); return f.respond(); },
  });
  return Object.assign(f, bridge);
}

test('HTML linking never encodes and repeated film exports each require native confirmation', async () => {
  const f = fixture();
  const sha256 = 'b'.repeat(64);
  f.respond = () => Response.json({ sha256 });
  assert.deepEqual(await f.run({ action: 'pin' }), { sha256 });
  assert.equal(f.dialogs.length, 0);
  const film = { ...scope, action: 'film-export', projectId, revision: 4, scoped: true };
  await assert.rejects(f.raw({ ...film, directory: '/tmp' }), denied);
  await assert.rejects(f.raw({ ...film, sessionId: 'other' }), denied);
  f.answer = () => ({ response: 0 });
  assert.deepEqual(await f.raw(film), { cancelled: true });
  assert.equal(f.calls.length, 1);
  f.answer = () => ({ response: 1 });
  f.respond = () => Response.json({ started: true });
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.raw(film), { started: true });
  assert.equal(f.dialogs.length, 3);
  assert.equal(f.calls.length, 3);
});

test('explicit export failure allows retry after fresh confirmation', async () => {
  const f = fixture();
  f.respond = () => Response.json({}, { status: 503 });
  await assert.rejects(f.run(), denied);
  f.respond = () => Response.json(video);
  assert.deepEqual(await f.run(), video);
  assert.equal(f.dialogs.length, 2);
});

test('native cancel is safe; confirmed version submits once without browser headers', async () => {
  const f = fixture();
  f.answer = () => ({ response: 0 });
  assert.deepEqual(await f.run(), { cancelled: true });
  assert.equal(f.calls.length, 0);
  assert.equal(f.dialogs[0].message, '将当前宣传视频导出为 MP4？');
  assert.doesNotMatch(f.dialogs[0].detail, /版本|revision/i);
  assert.ok(f.dialogs[0].detail.includes(projectId));
  assert.equal(f.dialogs[0].defaultId, f.dialogs[0].cancelId);
  f.answer = () => ({ response: 1 });
  const first = f.run();
  await assert.rejects(f.run(), denied);
  assert.deepEqual(await first, video);
  await assert.rejects(f.run(), denied);
  assert.equal(f.calls.length, 1);
  const request = f.calls[0];
  assert.equal(request.url, 'http://127.0.0.1:12345/hyperframes/studio');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.deepEqual(JSON.parse(request.body), input);
  assert.deepEqual(request.headers, { 'Content-Type': 'application/json', 'X-JuggleWork-Host-Token': 'mock-only' });
});

test('reject forged caller, remote scope, debugger and injected input before confirmation', async () => {
  for (const mutate of [f => f.event.sender = {}, f => f.event.senderFrame = { ...f.event.senderFrame },
    f => f.event.senderFrame.url = 'https://other.invalid/#/workspace/ws/session/ses',
    f => f.contents.debugger.isAttached = () => true, f => f.contents.isDevToolsOpened = () => true,
    f => f.access = null, f => f.access.baseUrl = 'http://127.0.0.1:12345@other.invalid',
    f => f.state.workspaces[0].workspaceType = 'remote', f => f.permitted = false]) {
    const f = fixture(); mutate(f);
    await assert.rejects(f.run(), denied);
    await assert.rejects(f.sync(), denied);
    assert.equal(f.dialogs.length + f.calls.length, 0);
  }
  const f = fixture();
  for (const patch of [{ path: '/bad' }, { sessionId: 'other' }, { projectId: '../file' }, { revision: 0 }, { action: 'get' }]) {
    await assert.rejects(f.run(patch), denied);
  }
  assert.equal(f.dialogs.length + f.calls.length, 0);
});

test('history sync sends only scope to the host and projects the current reference', async () => {
  const f = fixture();
  f.respond = () => Response.json({ changed: true, current: { ...current, secret: 'mock-only' }, extra: 1 });
  assert.deepEqual(await f.sync(), { changed: true, current });
  const [request] = f.calls;
  assert.equal(request.url, 'http://127.0.0.1:12345/hyperframes/sync-history');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.headers['X-JuggleWork-Host-Token'], 'mock-only');
  assert.deepEqual(JSON.parse(request.body), scope);
  f.respond = () => Response.json({ changed: false, current: null });
  assert.deepEqual(await f.sync(), { changed: false, current: null });
  assert.equal(f.dialogs.length, 0);
});

test('history sync rejects target selection, invalid results and revoked access', async () => {
  const f = fixture();
  for (const patch of [{ projectId }, { turnId: 'later' }, { revision: 5 }, { action: 'export' }, { url: '/other' },
    { workspaceId: 'other' }, { sessionId: 'other' }]) await assert.rejects(f.sync(patch), denied);
  assert.equal(f.calls.length, 0);
  for (const patch of [{ changed: 1 }, { current: undefined }, { current: { ...current, projectId: 'bad' } },
    { current: { ...current, turnId: 'mock-only' } }, { current: { ...current, revision: 0 } }, { extra: 'x'.repeat(4096) }]) {
    f.respond = () => Response.json({ changed: true, current, ...patch });
    await assert.rejects(f.sync(), denied);
  }
  f.respond = () => { f.permitted = false; return Response.json({ changed: true, current }); };
  await assert.rejects(f.sync(), denied);
});

test('scope and policy changes while confirming invalidate even a positive answer', async () => {
  for (const mutate of [f => f.invalidate(), f => f.contents.emit('did-start-navigation', { isMainFrame: true }),
    f => f.permitted = false, f => f.state.selectedId = 'other', f => f.access = { ...f.access, server: {} }]) {
    const f = fixture();
    f.answer = () => { mutate(f); return { response: 1 }; };
    await assert.rejects(f.run(), denied);
    assert.equal(f.calls.length, 0);
    assert.equal(f.contents.listenerCount('did-start-navigation'), 0);
  }
});

test('source and preview project only validated fields; reject oversized streamed JSON', async () => {
  const f = fixture();
  const preview = { ...current, width: 1, height: 1, duration: 1, fps: 1, frames: ['/9j/'] };
  f.respond = () => Response.json({ ...preview, private: 'mock-only' });
  assert.deepEqual(await f.run({ action: 'preview' }), preview);
  for (const patch of [{ projectId: projectId.replace(/^1/, '2') }, { turnId: '../bad' }, { turnId: undefined }, { revision: 1.5 }]) {
    f.respond = () => Response.json({ ...preview, ...patch });
    await assert.rejects(f.run({ action: 'preview' }), denied);
  }
  f.respond = () => Response.json({ html: '<div/>', path: '/bad' });
  assert.deepEqual(await f.run({ action: 'source' }), { html: '<div/>' });
  f.respond = () => new Response(JSON.stringify(preview).padEnd(16 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(f.run({ action: 'preview' }), denied);
  f.respond = () => Response.json({ html: 'mock-only' });
  await assert.rejects(f.run({ action: 'source' }), denied);
  assert.equal(f.dialogs.length, 0);
});

test('reject mismatched video, arbitrary path and private transport errors without replay', async () => {
  for (const respond of [() => Response.json({ ...video, revision: 4 }), () => Response.json({ ...video, path: 'artifacts/../bad.mp4' }),
    () => { throw Error('mock-only /private'); }]) {
    const f = fixture(); f.respond = respond;
    await assert.rejects(f.run(), { message: 'HYPERFRAMES_STUDIO_UNAVAILABLE' });
    await assert.rejects(f.run(), denied);
    assert.equal(f.calls.length, 1);
  }
});
