import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { automationSqliteAdapter } from "../src/automation/sqlite.js";
import { ApiError, formatError } from "../src/errors.js";
import { createMediaServiceRegistry } from "../src/media-generation/service-registry.js";
import { ThreeDJobs } from "../src/media-generation/three-d-jobs.js";
import { ThreeDRuntime, type ThreeDHost } from "../src/media-generation/three-d-runtime.js";
import { matchRoute, type RequestContext, type Route } from "../src/routes/registry.js";
import { registerWorkshopMediaRoutes, type WorkshopAllowed } from "../src/routes/workshop-media.js";
import { serve } from "../src/serve-node.js";
import type { WorkspaceInfo } from "../src/types.js";

type FixtureOptions = {
  root: string;
  glb: Buffer;
  decode: NonNullable<ThreeDHost["decode"]>;
  allowed: WorkshopAllowed;
  state: { approve: boolean; hold: boolean; submits: number; queries: number; images: number; approvals: number };
};

const baseURL = "https://tokenhub.tencentmaas.com/v1";
const downloadURL = "https://fixture.cos.ap-guangzhou.myqcloud.com/model.glb";
const model = { threeDGeneration: { protocol: "tencent-tokenhub-3d", textTo3D: true, imageTo3D: true } };
const provider = { fixture: {
  npm: "@ai-sdk/openai-compatible", env: ["FIXTURE_3D_ONLY"], options: { baseURL },
  models: { "hy-3d-3.6-flash": model, "hy-3d-3.6": model },
} };

// ThreeDRuntime constructs the real TokenHub3DAdapter. Only its transport is fake.
function offlineFetch(glb: Buffer, state: FixtureOptions["state"]): typeof fetch {
  return (async (url, init) => {
    init?.signal?.throwIfAborted();
    if (init?.method === "POST" && url === `${baseURL}/api/3d/submit`) {
      const payload = JSON.parse(String(init.body));
      if (payload.image_base64) state.images++;
      return Response.json({ id: `fixture-${++state.submits}` });
    }
    if (init?.method === "POST" && url === `${baseURL}/api/3d/query`) {
      state.queries++;
      return Response.json(state.hold ? { status: "in_progress" } : {
        status: "completed", data: [{ type: "glb", url: downloadURL }], result_credit_consumed: 1,
      });
    }
    if (init?.method === "GET" && url === downloadURL) return new Response(new Uint8Array(glb));
    throw new Error("Unexpected offline 3D request");
  }) as typeof fetch;
}

// Shorten only the normal pending-query interval, preserving real timestamps and retry backoff.
class FixtureJobs extends ThreeDJobs {
  override schedule(id: string, status: "queued" | "running" | "downloading", next: number, failures = 0) {
    super.schedule(id, status, status === "running" && !failures ? Date.now() + 200 : next, failures);
  }
}

export async function startFixture({ root, glb, decode, allowed, state }: FixtureOptions) {
  const workspace: WorkspaceInfo = {
    id: "ws", name: "Fixture", path: await realpath(root), preset: "starter", workspaceType: "local",
  };
  const resolveWorkspace = async (id: unknown) => {
    if (id !== workspace.id) throw new ApiError(404, "workspace_not_found", "Unknown workspace");
    return workspace;
  };
  const token = randomUUID();
  const sqlite = new DatabaseSync(join(workspace.path, ".three-d-workshop.sqlite"));
  const db = automationSqliteAdapter({ kind: "node", sqlite, close: () => sqlite.close() });
  try {
    const jobs = new FixtureJobs(db);
    const runtime = new ThreeDRuntime({
      jobs, workspace: ctx => resolveWorkspace(ctx.workspaceId), config: async () => ({ provider }),
      host: { decode, confirm: async () => { state.approvals++; return state.approve; } },
      credentials: {
        // The job binding includes this synthetic credential; it must survive client token rotation.
        resolve: async () => "offline-3d-fixture", organizationProviderProvenance: async () => null,
        beforeDispatch: () => undefined,
      },
      bind: async () => {}, fetchImpl: offlineFetch(glb, state),
    });
    const routes: Route[] = [];
    registerWorkshopMediaRoutes(routes, {
      services: createMediaServiceRegistry(runtime, jobs),
      resolveWorkspaceWithoutBootstrap: (_, id) => resolveWorkspace(id),
      workshopAllowed: allowed,
      authorizeWrite: () => {}, // The sole bearer below has write access.
      async readJsonBody(request) {
        try { return await request.json() as Record<string, unknown>; }
        catch { throw new ApiError(400, "invalid_json", "Invalid JSON body"); }
      },
    });

    async function dispatch(request: Request) {
      try {
        if (request.headers.get("authorization") !== `Bearer ${token}`) {
          throw new ApiError(401, "unauthorized", "Invalid fixture token");
        }
        const url = new URL(request.url);
        const route = matchRoute(routes, request.method, url.pathname);
        if (!route) throw new ApiError(404, "not_found", "Unknown route");
        // No application stores or config: these routes use only the injected workspace resolver.
        return await route.handler({ request, url, params: route.params, config: {} } as RequestContext);
      } catch (error) {
        const api = error instanceof ApiError ? error : new ApiError(500, "internal_error", "Fixture request failed");
        return Response.json(formatError(api), { status: api.status });
      }
    }

    const active = new Set<Promise<Response>>();
    const server = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const response = new Response(null, { status: 204 });
      let result = response;
      if (request.method !== "OPTIONS") {
        const pending = dispatch(request);
        active.add(pending);
        try { result = await pending; } finally { active.delete(pending); }
      }
      result.headers.set("Access-Control-Allow-Origin", "*");
      result.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      result.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-JuggleWork-Host-Token");
      return result;
    } });
    const timer = setInterval(() => void runtime.tick(), 50);
    timer.unref();
    let closing: Promise<void> | undefined;
    async function shutdown() {
      clearInterval(timer);
      try {
        await Promise.all([server.stop(), runtime.dispose(), Promise.allSettled(active)]);
      } finally { db.close(); }
    }
    return { baseUrl: `http://127.0.0.1:${server.port}`, token, close: () => closing ??= shutdown() };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Explicit opt-in only: importing this module in Electron starts nothing.
export async function selfTest(parent = tmpdir()) {
  const glb = Buffer.alloc(48, 32);
  glb.write("glTF"); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(48, 8); glb.writeUInt32LE(28, 12);
  glb.write('JSON{"asset":{"version":"2.0"}}', 16);
  const state = { approve: true, hold: true, submits: 0, queries: 0, images: 0, approvals: 0 };
  const root = await mkdtemp(join(parent, "three-d-fixture-"));
  const start = () => startFixture({ root, glb, state,
    allowed: async (id, version, capability) => id === "juggle3d" && version === "2.0.0" && capability === "media:model3d",
    decode: async () => { throw new Error("Text generation must not decode images"); } });
  let server: Awaited<ReturnType<typeof startFixture>> | undefined;
  async function request(path: string, body?: object) {
    assert(server);
    const res = await fetch(`${server.baseUrl}/workspace/ws/workshops/juggle3d/2.0.0/media/model3d/${path}`, {
      headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    assert.equal(res.status, 200, path);
    return res;
  }
  async function waitFor(status: string) {
    for (let i = 0; i < 100; i++) {
      const { items } = await (await request("jobs?sessionId=test")).json();
      if (items[0]?.status === status) return items[0];
      await delay(30);
    }
    throw new Error(`Timed out waiting for ${status}`);
  }
  try {
    server = await start();
    for (const mode of ["image-to-3d", "text-to-3d"]) {
      const { models } = await (await request(`models?mode=${mode}`)).json();
      assert.equal(models.length, 2);
    }
    const body = { sessionId: "test", clientRequestId: "once", mode: "text-to-3d", prompt: "cube",
      model: { providerID: "fixture", modelID: "hy-3d-3.6-flash" } };
    const { job } = await (await request("generate", body)).json();
    assert.equal((await waitFor("running")).id, job.id);
    await server.close();
    state.hold = false;
    server = await start();
    const done = await waitFor("completed");
    assert.equal(done.id, job.id);
    await request("generate", body);
    assert.equal(state.submits, 1);
    assert.equal(state.approvals, 1);
    assert(state.queries >= 2);
    const { items } = await (await request("assets")).json();
    assert.equal(items[0].path, done.artifact.path);
    const preview = await request(`preview?path=${encodeURIComponent(done.artifact.path)}`);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), glb);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
