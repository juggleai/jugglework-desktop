import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerNativeActionRoutes } from '../../server/src/routes/native-actions';
import { matchRoute, type RequestContext, type Route } from '../../server/src/routes/registry';
import { NativeActionsService } from '../../server/src/native-actions/service';
import { NativeActionTurns } from '../../server/src/native-actions/turns';
import { groupRef, prepareIm } from '../../app/src/react-app/domains/native-actions/native-writes';
import { runNativeProposalCard } from './native-proposal-card-harness';

/** Expose just the product proposal routes of an existing probe-owned service. No app bootstrap. */
export function serveProbeProposals(service: NativeActionsService, workspaceId: string) {
  const routes: Route[] = [], token = randomUUID(), hostToken = randomUUID();
  registerNativeActionRoutes({ routes, service, config: {} as RequestContext['config'],
    jsonResponse: (data, status) => Response.json(data, { status }), readJsonBody: req => req.json(),
    resolveWorkspace: async (_config, id) => { assert.equal(id, workspaceId); return { id, workspaceType: 'local', path: '/synthetic', name: 'Probe', preset: 'probe' }; },
    resolveTurn: async () => null, // prepare already ran in the probe
  });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request, srv) {
    const url = new URL(request.url), route = matchRoute(routes, request.method, url.pathname);
    if (url.origin !== srv.url.origin || !route || !url.pathname.includes('/native-actions/proposals')) return new Response(null, { status: 404 });
    const authorized = route.auth === 'client' ? request.headers.get('authorization') === `Bearer ${token}`
      : route.auth === 'host-token' && request.headers.get('X-JuggleWork-Host-Token') === hostToken;
    if (!authorized) return new Response(null, { status: 401 });
    try { return await route.handler({ request, url, params: route.params } as RequestContext); }
    catch (err) {
      const e = err as { status?: number; code?: string };
      return Response.json({ code: e.code ?? 'fixture_failure' }, { status: e.status ?? 500 });
    }
  } });
  return { baseUrl: server.url.origin, token, hostToken, close: () => server.stop(true) };
}

if (import.meta.main) {
  const workspaceId = randomUUID(), sessionId = randomUUID();
  const frozenScope = { baseUrl: 'https://probe.invalid', userId: 'fixture-user', organizationId: 'fixture-org' };
  const groups = [{ id: 'fixture-group', name: 'Synthetic review group', groupType: 'normal' }];
  const turns = new NativeActionTurns();
  const service = new NativeActionsService(turns, async ({ op, scope, params }) => {
    assert.equal(op, 'im.prepare'); assert.deepEqual(scope, frozenScope);
    return prepareIm({ to: String(params.to), text: String(params.text) }, { scope, groups, selfUserId: scope.userId, members: [] });
  });
  const api = serveProbeProposals(service, workspaceId);
  try {
    for (const changedOrganizationId of [undefined, 'other-org']) {
      const messageId = randomUUID();
      turns.register(workspaceId, sessionId, messageId, frozenScope);
      const proposal = await service.prepare({ workspaceId, sessionId, messageId }, 'im.send', {
        to: groupRef(frozenScope, groups[0]!.id), text: 'Synthetic acceptance message',
      });
      console.log(JSON.stringify(await runNativeProposalCard({ ...api, workspaceId, sessionId, proposal, frozenScope, changedOrganizationId })));
    }
  } finally { api.close(); }
}
