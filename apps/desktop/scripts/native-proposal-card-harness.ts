import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import type { NativeActionScope } from "../../app/src/react-app/domains/native-actions/types";

type Options = {
  /** Dedicated disposable backend holding the SAME proposal as the prepare call. */
  baseUrl: string; token: string; hostToken: string; workspaceId: string; sessionId: string;
  proposal: { id: string; turnId: string; action: string; state: string; preview: Record<string, unknown> };
  frozenScope: NativeActionScope;
  /** Negative control: supply a different organization as the renderer's current identity. */
  changedOrganizationId?: string;
};

async function bundle() {
  const app = resolve(import.meta.dir, "../../app");
  const out = await build({ entryPoints: [join(app, "tests/fixtures/native-proposal-card.tsx")],
    tsconfig: join(app, "tsconfig.json"), bundle: true, write: false, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
    // Compile-time tripwires: a missing injection fails rather than loading the SDK/identity reader.
    plugins: [{ name: "no-live-adapters", setup(b) {
      b.onResolve({ filter: /^\.\/native-(execute-deps|actions-responder)$/ }, a => ({ path: a.path, namespace: "forbidden" }));
      b.onLoad({ filter: /.*/, namespace: "forbidden" }, () => ({ contents:
        `export function defaultExecuteDeps(){throw Error('Live adapter forbidden')} export const liveNativeActionScope = defaultExecuteDeps;` }));
    } }],
  });
  return out.outputFiles[0]!.text;
}

/** Bun API. Consumes exactly one synthetic pending IM. Throws on any evidence mismatch. */
export async function runNativeProposalCard(o: Options) {
  const backend = new URL(o.baseUrl);
  assert.ok(backend.protocol === 'http:' && backend.hostname === '127.0.0.1' && backend.port &&
    !backend.username && !backend.password && !backend.search && !backend.hash, 'Dedicated loopback HTTP backend required');
  const { proposal, workspaceId, sessionId, frozenScope } = o;
  const { id, preview } = proposal;
  assert.equal(proposal.state, 'pending'); assert.equal(proposal.action, 'im.send');
  const to = preview.to as { kind: string; name: string };
  assert.ok(to?.name && ['group', 'direct'].includes(to.kind) && typeof preview.text === 'string' && preview.text.length, 'Expected product prepareIm preview');
  assert.ok(o.token && o.hostToken && o.hostToken !== o.token);
  const liveScope = { ...frozenScope };
  if (o.changedOrganizationId !== undefined) {
    assert.notEqual(o.changedOrganizationId, frozenScope.organizationId);
    liveScope.organizationId = o.changedOrganizationId;
  }
  const expectedState = o.changedOrganizationId === undefined ? 'succeeded' : 'failed';
  const root = `/workspace/${encodeURIComponent(workspaceId)}/native-actions/proposals`;
  const list = `${root}?sessionId=${encodeURIComponent(sessionId)}`;
  const path = (verb: string) => `${root}/${encodeURIComponent(id)}/${verb}`;
  const upstream = (route: string, body?: unknown) => fetch(o.baseUrl.replace(/\/+$/, '') + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: body === undefined ? { authorization: `Bearer ${o.token}` } : { 'content-type': 'application/json', 'X-JuggleWork-Host-Token': o.hostToken },
    body: JSON.stringify(body),
  });
  const script = await bundle();
  const prefix = `/${randomUUID()}/`, trace: string[] = [];
  let readyToClick = false;
  let claimed: { target: { name: string; kind: string; conversationId: string }; tid: string; text: string } | undefined;
  let gatewayError: unknown;
  // Same-origin, capability-path relay: only this session/list and this proposal's two
  // transitions. No CORS, generic fetch IPC, redirects or backend credentials in Chromium.
  const ui = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req, srv) {
    const u = new URL(req.url);
    if (u.origin !== srv.url.origin || !u.pathname.startsWith(prefix)) return new Response(null, { status: 404 });
    const route = '/' + u.pathname.slice(prefix.length) + u.search;
    try {
      if (req.method === 'GET' && route === '/') return new Response('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="card.js"></script>', {
        headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" },
      });
      if (req.method === 'GET' && route === '/card.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
      if (req.method === 'GET' && route === list) {
        trace.push('list');
        const response = await upstream(list); assert.equal(response.status, 200);
        const data = await response.json();
        const found = data.items.find((p: { id: string }) => p.id === id);
        for (const key of ['id', 'turnId', 'action', 'state', 'preview'] as const) assert.deepEqual(found?.[key], proposal[key]);
        return Response.json(data);
      }
      if (route === '/ready-to-click' && req.method === 'POST' && req.headers.get('origin') === u.origin) {
        assert.deepEqual(trace, ['list']); readyToClick = true;
        return new Response(null, { status: 204 });
      }
      if (req.method !== 'POST' || req.headers.get('origin') !== u.origin || ![path('claim'), path('complete')].includes(route)) return new Response(null, { status: 403 });
      assert.ok(readyToClick, 'Card attempted settlement before confirmation');
      const body = await req.json(); assert.equal(body.sessionId, sessionId);
      trace.push(route === path('claim') ? 'claim' : 'complete');
      const response = await upstream(route, body); assert.equal(response.status, 200);
      const data = await response.json();
      if (route === path('claim')) {
        assert.equal(data.proposal.id, id); assert.equal(data.proposal.state, 'running');
        assert.deepEqual(data.scope, frozenScope);
        claimed = data.execution;
      }
      return Response.json(data);
    } catch (error) { gatewayError ??= error; return new Response('Fixture relay failed', { status: 502 }); }
  } });
  let dir: string | undefined, child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'native-proposal-card-'));
    const config = { workspaceId, sessionId, proposalId: id, liveScope };
    await writeFile(join(dir, 'input.json'), JSON.stringify({ url: ui.url.origin + prefix, config, expectedState, preview }));
    const electron: string = createRequire(import.meta.url)('electron');
    child = Bun.spawn([electron, `--user-data-dir=${dir}`, '--disable-background-networking', '--use-mock-keychain',
      join(import.meta.dir, 'native-proposal-card-electron.cjs')], { cwd: dir, env: {
      HOME: dir, CFFIXED_USER_HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir,
      PATH: '/usr/bin:/bin', ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
    }, stdout: 'ignore', stderr: 'inherit', timeout: 30000, killSignal: 'SIGKILL' });
    const code = await child.exited;
    if (gatewayError) throw gatewayError;
    assert.equal(code, 0, `Electron UI acceptance failed; observed HTTP: ${trace.join(', ')}`);
    const evidence = await Bun.file(join(dir, 'result.json')).json();
    assert.deepEqual(trace, ['list', 'claim', 'complete']); assert.ok(claimed);
    assert.ok(claimed.tid && claimed.target.conversationId);
    assert.deepEqual([claimed.target.kind, claimed.target.name, claimed.text], [to.kind, to.name, preview.text]);
    assert.deepEqual(evidence.writes, expectedState === 'failed' ? [] : [[claimed.target, { name: 'jg:text', content: { content: claimed.text }, tid: claimed.tid }]]);
    const after = await upstream(list); assert.equal(after.status, 200);
    const final = (await after.json()).items.find((p: { id: string }) => p.id === id);
    assert.equal(final.state, expectedState); assert.equal(final.steps.length, 1);
    assert.equal(final.steps[0].name, 'im.send'); assert.equal(final.steps[0].status, expectedState);
    if (expectedState === 'succeeded') assert.deepEqual(final.steps[0].result, { to: to.name, messageId: 'fixture-receipt' });
    else assert.match(final.steps[0].error, /账号或组织已切换/);
    const replay = await upstream(path('claim'), { sessionId });
    assert.equal(replay.status, 409); assert.equal((await replay.json()).code, 'native_action_proposal_used');
    return { proposalId: id, electron: evidence.electron, state: final.state, trace, receipt: evidence.receipt,
      writesBeforeClick: evidence.writesBeforeClick, sinkWrites: evidence.writes.length, duplicateClaimStatus: replay.status };
  } finally {
    ui.stop(true);
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await child.exited; }
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
