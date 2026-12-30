import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerTrustedOpencodeProcess, startServer } from "./server.js";
import { AutomationRepository } from "./automation/repository.js";
import { AUTOMATION_PERMISSION_PROFILE, type AutomationDefinition } from "@jugglework/types/automation";
import { opencodeAdmissionId } from "./opencode-admission.js";
import { writeRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import { runtimeDbPath } from "./runtime-db.js";
import { createSessionMutationCoordinator } from "./session-mutation-coordinator.js";
import { createSessionRunJournal } from "./session-run-journal.js";
import type { ArtifactEngineMessage } from "./artifacts/delivery.js";
import type { ServerConfig } from "./types.js";

type Served = {
  port: number;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
  hasActiveSessionRuns?: () => boolean;
  listActiveSessionRuns?: () => Array<{ workspaceId: string; sessionId: string; runId: string }>;
  reconcileActiveSessionRuns?: () => Promise<Array<{ workspaceId: string; sessionId: string; runId: string }>>;
};

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 500): Promise<void> {
  for (let attempt = 0; attempt < Math.ceil(timeoutMs / 5); attempt++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for condition");
}

function startMockOpencode(options?: { beforeDispose?: () => Promise<void> }) {
  const prompts: Array<{ sessionId: string; body: unknown; directory: string | null }> = [];
  const v2Prompts: Array<{ sessionId: string; body: { id?: string; delivery?: string; prompt?: unknown }; directory: string | null }> = [];
  const aborts: string[] = [];
  const commands: Array<{ sessionId: string; body: unknown }> = [];
  const shells: Array<{ sessionId: string; body: unknown }> = [];
  const statusRequests: string[] = [];
  const disposes: Array<{ directory: string | null }> = [];
  const statuses = new Map<string, unknown>();
  const pendingPermissions: unknown[] = [];
  const pendingQuestions: unknown[] = [];
  const connected = ["connected"];
  const catalogs = new Map<string, unknown>();
  const models: Record<string, unknown> = {
    chat: { capabilities: { output: { text: true } } },
    image: { capabilities: { output: { image: true, text: false } } },
    normalizedVideo: { modalities: { output: ["video"] } },
  };
  const messages = new Map<string, Array<Omit<ArtifactEngineMessage, "info"> & {
    info: ArtifactEngineMessage["info"] & {
      sessionID?: string;
      finish?: string;
      summary?: boolean;
      tokens?: { total: number };
      error?: unknown;
    };
  }>>();
  const sessions = new Map<string, { id: string; title: string; parentID?: string; directory?: string; time: { created: number; updated: number } }>();
  const heldPrompts = new Map<string, ReturnType<typeof deferred<void>>>();
  const heldMessageReads = new Map<string, ReturnType<typeof deferred<void>>>();
  const failedMessageReads = new Set<string>();
  const missingMessageReads = new Set<string>();
  const messageReads: string[] = [];
  const heldMessageIds = new Map<string, ReturnType<typeof deferred<void>>>();
  const heldAborts = new Map<string, ReturnType<typeof deferred<void>>>();
  const refusedAborts = new Set<string>();
  const heldCommands = new Map<string, ReturnType<typeof deferred<void>>>();
  const heldShells = new Map<string, ReturnType<typeof deferred<void>>>();
  const failedPrompts = new Set<string>();
  const failedMessageIds = new Set<string>();
  const failedV2Ids = new Set<string>();
  const v2Admissions = new Map<string, { fingerprint: string; receipt: unknown }>();
  const v2Statuses = new Map<string, number>();
  const failedShells = new Set<string>();
  const autoPersistPrompts = { value: false };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/provider") {
        const directory = decodeURIComponent(request.headers.get("x-opencode-directory") ?? "");
        const catalog = catalogs.get(directory);
        if (catalog instanceof Response) return catalog.clone();
        return Response.json(catalog ?? { all: [{ id: "connected", models }], connected });
      }
      if (request.method === "GET" && url.pathname === "/session/status") {
        statusRequests.push(request.headers.get("x-opencode-directory") ?? "");
        return Response.json(Object.fromEntries(statuses));
      }
      if (request.method === "GET" && /^\/session\/[^/]+\/todo$/.test(url.pathname)) return Response.json([]);
      if (request.method === "GET" && url.pathname === "/session") return Response.json([...sessions.values()]);
      if (request.method === "GET" && url.pathname === "/permission") return Response.json(pendingPermissions);
      if (request.method === "GET" && url.pathname === "/question") return Response.json(pendingQuestions);
      const messageMatch = url.pathname.match(/^\/session\/([^/]+)\/message$/);
      if (request.method === "GET" && messageMatch) {
        const sessionId = decodeURIComponent(messageMatch[1]!);
        if (missingMessageReads.has(sessionId)) return Response.json({ code: "not_found" }, { status: 404 });
        if (failedMessageReads.has(sessionId)) {
          messageReads.push(sessionId);
          return Response.json({ name: "MessageReadFailure" }, { status: 503 });
        }
        const snapshot = messages.get(sessionId) ?? [];
        const held = heldMessageReads.get(sessionId);
        heldMessageReads.delete(sessionId);
        messageReads.push(sessionId);
        await held?.promise;
        return Response.json(snapshot);
      }
      if (request.method === "POST" && messageMatch) {
        const sessionId = decodeURIComponent(messageMatch[1]!);
        const body = await request.json() as { messageID: string; noReply: boolean };
        if (!body.noReply) return new Response(null, { status: 400 });
        const message = { info: { id: body.messageID, role: "user", sessionID: sessionId }, parts: [] };
        await heldPrompts.get(sessionId)?.promise;
        messages.set(sessionId, [message]);
        return Response.json(message);
      }
      const directMessageMatch = url.pathname.match(/^\/session\/([^/]+)\/message\/([^/]+)$/);
      if (request.method === "GET" && directMessageMatch) {
        const sessionId = decodeURIComponent(directMessageMatch[1]!);
        const messageId = decodeURIComponent(directMessageMatch[2]!);
        const message = messages.get(sessionId)?.find((candidate) => candidate.info.id === messageId);
        return message ? Response.json(message) : Response.json({ code: "not_found" }, { status: 404 });
      }
      const sessionMatch = url.pathname.match(/^\/session\/([^/]+)$/);
      const messagesMatch = url.pathname.match(/^\/session\/([^/]+)\/message$/);
      if (request.method === "GET" && messagesMatch) {
        const id = decodeURIComponent(messagesMatch[1]!);
        return Response.json(messages.get(id) ?? [{
          info: { role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [],
        }]);
      }
      if (request.method === "GET" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const session = sessions.get(sessionId);
        return session ? Response.json(session) : Response.json({ code: "not_found" }, { status: 404 });
      }
      if (request.method === "DELETE" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        return Response.json(sessions.delete(sessionId));
      }
      if (request.method === "GET" && url.pathname === "/config") return Response.json({});
      if (request.method === "POST" && url.pathname === "/instance/dispose") {
        await options?.beforeDispose?.();
        disposes.push({ directory: url.searchParams.get("directory") });
        return Response.json({ disposed: true });
      }
      if (request.method === "POST" && url.pathname === "/global/dispose") {
        await options?.beforeDispose?.();
        disposes.push({ directory: null });
        return Response.json({ disposed: true });
      }

      const v2PromptMatch = url.pathname.match(/^\/api\/session\/([^/]+)\/prompt$/);
      if (request.method === "POST" && v2PromptMatch) {
        const sessionId = decodeURIComponent(v2PromptMatch[1]!);
        const body = await request.json() as { id?: string; delivery?: string; prompt?: unknown };
        v2Prompts.push({ sessionId, body, directory: request.headers.get("x-opencode-directory") });
        if (!body.id?.startsWith("msg_")) return Response.json({ _tag: "InvalidRequestError" }, { status: 400 });
        const forcedStatus = v2Statuses.get(sessionId);
        if (forcedStatus) return Response.json({ message: "private upstream prompt must not leak" }, { status: forcedStatus });
        if (body.id && failedV2Ids.delete(body.id)) return Response.json({ name: "PromptFailure" }, { status: 500 });
        const fingerprint = JSON.stringify([sessionId, body.prompt, body.delivery]);
        const existing = v2Admissions.get(body.id);
        if (existing) return existing.fingerprint === fingerprint
          ? Response.json(existing.receipt)
          : Response.json({ _tag: "ConflictError" }, { status: 409 });
        const receipt = {
          data: {
            admittedSeq: v2Prompts.length,
            id: body.id,
            sessionID: sessionId,
            prompt: body.prompt,
            delivery: body.delivery,
            timeCreated: Date.now(),
          },
        };
        v2Admissions.set(body.id, { fingerprint, receipt });
        return Response.json(receipt);
      }

      const promptMatch = url.pathname.match(/^\/session\/([^/]+)\/prompt_async$/);
      if (request.method === "POST" && promptMatch) {
        const sessionId = decodeURIComponent(promptMatch[1]!);
        const body = await request.json() as { messageID?: string };
        prompts.push({
          sessionId,
          body,
          directory: request.headers.get("x-opencode-directory"),
        });
        const heldPrompt = (body.messageID === undefined ? undefined : heldMessageIds.get(body.messageID)) ?? heldPrompts.get(sessionId);
        await heldPrompt?.promise;
        if (failedPrompts.delete(sessionId) || (body.messageID !== undefined && failedMessageIds.delete(body.messageID))) {
          return Response.json({ name: "PromptFailure" }, { status: 500 });
        }
        if (autoPersistPrompts.value && body.messageID) {
          const parts = Array.isArray((body as { parts?: unknown }).parts)
            ? (body as { parts: Array<Record<string, unknown>> }).parts
            : [];
          messages.set(sessionId, [
            ...(messages.get(sessionId) ?? []),
            {
              info: { id: body.messageID, role: "user" },
              parts: parts.map((part, index) => ({
                ...part,
                id: `prt_${index}`,
                messageID: body.messageID!,
                sessionID: sessionId,
              })),
            },
          ]);
        }
        return new Response(null, { status: 204 });
      }

      const abortMatch = url.pathname.match(/^\/session\/([^/]+)\/abort$/);
      if (request.method === "POST" && abortMatch) {
        const sessionId = decodeURIComponent(abortMatch[1]!);
        aborts.push(sessionId);
        await heldAborts.get(sessionId)?.promise;
        return Response.json(!refusedAborts.has(sessionId));
      }

      const commandMatch = url.pathname.match(/^\/session\/([^/]+)\/command$/);
      if (request.method === "POST" && commandMatch) {
        const sessionId = decodeURIComponent(commandMatch[1]!);
        commands.push({ sessionId, body: await request.json() });
        await heldCommands.get(sessionId)?.promise;
        return Response.json({ info: { id: "msg_command" }, parts: [] });
      }

      const shellMatch = url.pathname.match(/^\/session\/([^/]+)\/shell$/);
      if (request.method === "POST" && shellMatch) {
        const sessionId = decodeURIComponent(shellMatch[1]!);
        shells.push({ sessionId, body: await request.json() });
        await heldShells.get(sessionId)?.promise;
        if (failedShells.delete(sessionId)) {
          return Response.json({ name: "ShellFailure" }, { status: 500 });
        }
        return Response.json({ info: { id: "msg_shell" }, parts: [] });
      }

      return Response.json({ code: "not_found" }, { status: 404 });
    },
  }) as Served;
  stops.push(() => server.stop(true));
  return {
    server,
    prompts,
    v2Prompts,
    aborts,
    commands,
    shells,
    statusRequests,
    disposes,
    statuses,
    pendingPermissions,
    pendingQuestions,
    connected,
    catalogs,
    models,
    messages,
    sessions,
    heldPrompts,
    heldMessageReads,
    failedMessageReads,
    missingMessageReads,
    messageReads,
    heldMessageIds,
    heldAborts,
    refusedAborts,
    heldCommands,
    heldShells,
    failedPrompts,
    failedMessageIds,
    failedV2Ids,
    v2Admissions,
    v2Statuses,
    failedShells,
    autoPersistPrompts,
  };
}

async function startHarness(enginePort: number, logger?: { log: (level: string, message: string, attributes?: Record<string, unknown>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "jugglework-session-mutation-"));
  const secondRoot = await mkdtemp(join(tmpdir(), "jugglework-session-mutation-second-"));
  roots.push(root);
  roots.push(secondRoot);
  await mkdir(join(root, ".opencode"), { recursive: true });
  await mkdir(join(secondRoot, ".opencode"), { recursive: true });
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_collaborator",
    hostToken: "owt_host",
    configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1_000 },
    corsOrigins: ["*"],
    workspaces: [
      {
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: `http://127.0.0.1:${enginePort}`,
      },
      {
        id: "ws_2",
        name: "Second Workspace",
        path: secondRoot,
        preset: "starter",
        workspaceType: "local",
        baseUrl: `http://127.0.0.1:${enginePort}`,
      },
    ],
    authorizedRoots: [root, secondRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config, logger ? { logger: logger as never } : {}) as Served;
  stops.push(() => server.stop(true));
  const collaboratorHeaders = { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" };
  const enabled = await fetch(`http://127.0.0.1:${server.port}/remote-control/pending/enable`, {
    method: "POST",
    headers: collaboratorHeaders,
    body: JSON.stringify({ enabled: true, steer: true, enqueue: true }),
  });
  if (!enabled.ok) throw new Error("Failed to enable pending-operation test fixture");
  return {
    base: `http://127.0.0.1:${server.port}`,
    root,
    collaboratorHeaders,
    hostHeaders: { "X-JuggleWork-Host-Token": config.hostToken, "Content-Type": "application/json" },
    config,
    server,
  };
}

function runPath(base: string, sessionId: string): string {
  return `${base}/workspace/ws_1/sessions/${sessionId}/runs`;
}

describe("authoritative session mutation APIs", () => {
  test("model preferences require an existing session, resolve explicit/auto prompts, and clean up on deletion", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_preference";
    const modelPath = `${harness.base}/workspace/ws_1/sessions/${sessionId}/model-preference`;
    const startPath = `${runPath(harness.base, sessionId)}/start`;
    const requestPreference = (method: "GET" | "PUT", body?: unknown) => fetch(modelPath, {
      method,
      headers: harness.collaboratorHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    expect((await requestPreference("GET")).status).toBe(404);
    expect((await requestPreference("PUT", { mode: "auto", model: null, expectedRevision: 0 })).status).toBe(404);

    engine.sessions.set(sessionId, { id: sessionId, title: "Preference", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const explicit = { providerID: "connected", modelID: "chat" };
    const explicitResponse = await requestPreference("PUT", { mode: "explicit", model: explicit, expectedRevision: 0 });
    expect(explicitResponse.status).toBe(200);
    expect((await explicitResponse.json()).item).toMatchObject({ revision: 1, mode: "explicit", model: explicit });

    const localStart = (model: { providerID: string; modelID: string }) => fetch(startPath, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: `cmd_${engine.prompts.length}`, prompt: { parts: [{ type: "text", text: "Hello" }], model } }),
    });
    expect((await localStart({ providerID: "connected", modelID: "other-displayed-default" })).status).toBe(202);
    expect(engine.prompts.at(-1)?.body).toMatchObject({ model: explicit });
    engine.statuses.set(sessionId, { type: "idle" });
    engine.messages.set(sessionId, [{ info: { id: "msg_done", sessionID: sessionId, role: "assistant", time: { created: Date.now(), completed: Date.now() }, finish: "stop" }, parts: [] }]);

    const autoResponse = await requestPreference("PUT", { mode: "auto", model: null, expectedRevision: 1 });
    expect(autoResponse.status).toBe(200);
    const displayedDefault = { providerID: "connected", modelID: "chat" };
    expect((await localStart(displayedDefault)).status).toBe(202);
    expect(engine.prompts.at(-1)?.body).toMatchObject({ model: displayedDefault });

    const deleted = await fetch(`${harness.base}/workspace/ws_1/sessions/${sessionId}`, { method: "DELETE", headers: harness.collaboratorHeaders });
    expect(deleted.status).toBe(200);
    expect(harness.server.hasActiveSessionRuns!()).toBe(false);
    engine.sessions.set(sessionId, { id: sessionId, title: "Recreated", directory: harness.config.workspaces[0]!.path, time: { created: 2, updated: 2 } });
    expect((await (await requestPreference("GET")).json()).item).toMatchObject({ revision: 0, mode: "auto", model: null });
  });

  test("remote explicit model is validated and forwarded only for immediate starts", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const start = (model: unknown, whenBusy?: "reject" | "steer" | "enqueue") => fetch(`${runPath(harness.base, "ses_model")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_model", whenBusy,
        prompt: { parts: [{ type: "text", text: "Hello" }], model } }),
    });
    const model = { providerID: "connected", modelID: "chat" };
    for (const invalid of [
      [{ providerID: "disconnected", modelID: "chat" }, "reject"],
      [{ providerID: "connected", modelID: "missing" }, "reject"],
      [{ providerID: "connected", modelID: "image" }, "reject"],
      [{ providerID: "connected", modelID: "normalizedVideo" }, "reject"],
      [model, "steer"], [model, "enqueue"],
    ] as const) {
      expect((await start(invalid[0], invalid[1])).status).toBe(400);
    }
    expect(engine.prompts).toHaveLength(0);
    // Omitted whenBusy is the normal adapter path and defaults to reject.
    expect((await start(model)).status).toBe(202);
    expect(engine.prompts[0]?.body).toMatchObject({ model });
  });

  test("remote snapshot projects the target workspace catalog and starts revalidate variants before dispatch", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const primary = harness.config.workspaces[0]!.path;
    const secondary = harness.config.workspaces[1]!.path;
    const chat = { variants: { high: { apiKey: "private-variant-config" } } };
    const codex = { variants: Object.fromEntries(["minimal", "xhigh", "none", ...Array.from({ length: 35 }, (_, index) => `v${index}`), " invalid"].map((name) => [name, {}])) };
    const byModel = { chat, "gpt-codex": codex, plain: {}, image: { ...chat, capabilities: { output: { image: true } } },
      ["x".repeat(257)]: chat, ...Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`extra-${index}`, chat])) };
    engine.catalogs.set(primary, { connected: ["connected"], all: [{ id: "offline", models: { chat } }, { id: "connected", models: byModel, key: "private-provider-key" }] });
    engine.catalogs.set(secondary, { connected: ["different"], all: [{ id: "different", models: { chat: { variants: { low: {} } } } }] });
    for (const [id, directory] of [["ses_1", primary], ["ses_2", secondary]]) {
      engine.sessions.set(id!, { id: id!, directory, title: "Variants", time: { created: 1, updated: 1 } });
    }
    const snapshot = async (workspace: string, session: string, query = "?includeModelVariants=true") => {
      const response = await fetch(`${harness.base}/workspace/${workspace}/sessions/${session}/snapshot${query}`, { headers: harness.collaboratorHeaders });
      expect(response.status).toBe(200);
      return (await response.json()).item;
    };
    const items = (await snapshot("ws_1", "ses_1")).modelVariants;
    expect(items).toHaveLength(200);
    expect(items[0]).toEqual({ providerID: "connected", modelID: "chat", variants: ["high"] });
    expect(items[1].variants).toHaveLength(32);
    expect(items.map((entry: { modelID: string }) => entry.modelID)).not.toContain("image");
    expect(JSON.stringify(items)).not.toContain("private-");
    expect((await snapshot("ws_2", "ses_2")).modelVariants).toEqual([{ providerID: "different", modelID: "chat", variants: ["low"] }]);
    expect((await snapshot("ws_1", "ses_1", "")).modelVariants).toBeUndefined();

    const start = (id: string, prompt: object, whenBusy = "reject", workspace = "ws_1") => fetch(`${harness.base}/workspace/${workspace}/sessions/${id}/runs/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: `cmd_${id}`, whenBusy, prompt: { parts: [{ type: "text", text: "Hello" }], ...prompt } }),
    });
    const model = { providerID: "connected", modelID: "chat" };
    expect((await start("ses_1", { variant: "high" })).status).toBe(400);
    expect((await start("ses_1", { model, variant: "high" }, "enqueue")).status).toBe(400);
    expect((await start("ses_1", { model, variant: "high" }, "steer")).status).toBe(400);
    expect((await start("ses_2", { model, variant: "high" }, "reject", "ws_2")).status).toBe(400);
    engine.statuses.set("ses_1", { type: "busy" });
    expect((await start("ses_1", { model, variant: "high" })).status).toBe(409);
    engine.statuses.delete("ses_1");
    const removed = chat.variants.high;
    Reflect.deleteProperty(chat.variants, "high");
    const stale = await start("ses_1", { model, variant: "high" });
    expect(stale.status).toBe(400);
    expect((await stale.json()).code).toBe("variant_unavailable");
    expect(engine.prompts).toHaveLength(0);
    chat.variants.high = removed;
    expect((await start("ses_1", { model, variant: "high" })).status).toBe(202);
    expect(engine.prompts.at(-1)?.body).toMatchObject({ model, variant: "high" });
    expect(engine.prompts.at(-1)?.body).not.toHaveProperty("reasoning_effort");
    for (const [variant, effort] of [["minimal", "low"], ["xhigh", "high"], ["none", undefined]]) {
      const codexModel = { ...model, modelID: "gpt-codex" };
      expect((await start(`ses_codex_${variant}`, { model: codexModel, variant })).status).toBe(202);
      expect(engine.prompts.at(-1)?.body).toMatchObject({ model: codexModel, variant });
      expect((engine.prompts.at(-1)?.body as { reasoning_effort?: string }).reasoning_effort).toBe(effort);
    }
    engine.catalogs.set(secondary, { connected: [], all: [] });
    expect((await snapshot("ws_2", "ses_2")).modelVariants).toEqual([]);
    engine.catalogs.set(secondary, Response.json({}, { status: 503 }));
    expect((await snapshot("ws_2", "ses_2")).modelVariants).toBeUndefined();
  });
  for (const mode of ["local-queue", "local-steer", "remote-steer"] as const) {
    test(`${mode} 真实入口绑定文件交付，队列执行前不结束，生成工具可定位原轮次`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      const sessionId = `ses_delivery_${mode}`;
      const remote = mode.startsWith("remote-");
      engine.statuses.set(sessionId, { type: "busy" });
      const response = await fetch(mode === "local-queue"
        ? `${harness.base}/workspace/ws_1/sessions/${sessionId}/queue`
        : `${runPath(harness.base, sessionId)}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify(mode === "local-queue" ? { id: "file-queue", prompt: "生成文档" } : {
          origin: remote ? "remote-control" : "local-renderer", startCommandCorrelationId: "file-queue",
          whenBusy: "steer", prompt: { parts: [{ type: "text", text: "生成文档" }] },
        }),
      });
      expect(response.status).toBe(202);
      await response.json();
      await waitUntil(() => engine.v2Prompts.length === 1);
      const messageId = engine.v2Prompts[0]!.body.id!;
      const base = `${harness.base}/workspace/ws_1/sessions/${sessionId}/file-deliveries`;
      engine.statuses.set(sessionId, { type: "idle" });
      const sync = async () => {
        const result = await fetch(`${base}/sync`, { method: "POST", headers: harness.collaboratorHeaders });
        expect(result.status).toBe(200);
        return result.json();
      };
      expect(await sync()).toMatchObject({ turns: [{ turnId: messageId, status: "collecting", finishedRunIds: [], items: [] }] });
      engine.messages.set(sessionId, [{ info: { id: "msg_tool", role: "assistant", parentID: messageId }, parts: [] }]);
      const prepared = await fetch(`${base}/generations/prepare`, { method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ messageId: "msg_tool", outputs: [] }) });
      expect(prepared.status).toBe(200);
      const generation = await prepared.json() as { generationId: string; outputDirectory: string };
      await writeFile(join(generation.outputDirectory, "排队产物.docx"), "admitted output");
      const completed = await fetch(`${base}/generations/complete`, { method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ generationId: generation.generationId, exitCode: 0 }) });
      expect(completed.status).toBe(200);
      expect(await sync()).toMatchObject({ turns: [{ status: "collecting" }] });
      engine.messages.get(sessionId)![0]!.info.time = { completed: Date.now() };
      expect(await sync()).toMatchObject({ turns: [{ turnId: messageId, status: "ready", items: [expect.objectContaining({ snapshot: expect.objectContaining({ name: "排队产物.docx", sizeBytes: 15 }) })] }] });
      const runs = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      expect(await runs.json()).toMatchObject({ items: [] });
      expect(engine.prompts).toHaveLength(0);
    });
  }

  test("local collaborator queue uses OpenCode v2 queue delivery without remote pending policy", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const response = await fetch(`${harness.base}/workspace/ws_1/sessions/ses_cli_queue/queue`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ id: "cli_queue_1", prompt: "Continue later" }),
    });
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ disposition: "enqueued", admissionId: "cli_queue_1" });
    expect(engine.v2Prompts).toEqual([{
      sessionId: "ses_cli_queue",
      body: { id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_cli_queue", source: "local-queue", id: "cli_queue_1" }), delivery: "queue", prompt: { text: "Continue later" } },
      directory: harness.root,
    }]);
  });

  test("busy local-renderer steer is admitted through OpenCode v2 without starting a second run", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_local_steer", { type: "busy" });

    const response = await fetch(`${runPath(harness.base, "ses_local_steer")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "queued-draft-1",
        whenBusy: "steer",
        prompt: {
          parts: [
            { type: "text", text: "Change direction" },
            { type: "file", mime: "text/plain", filename: "notes.txt", url: "file:///tmp/notes.txt" },
            { type: "agent", name: "reviewer" },
          ],
        },
      }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ disposition: "steered", admissionId: "queued-draft-1" });
    expect(engine.v2Prompts).toEqual([{
      sessionId: "ses_local_steer",
      body: {
        id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_local_steer", source: "local-steer", id: "queued-draft-1" }),
        delivery: "steer",
        prompt: {
          text: "Change direction",
          files: [{ uri: "file:///tmp/notes.txt", name: "notes.txt" }],
          agents: [{ name: "reviewer" }],
        },
      },
      directory: harness.root,
    }]);
    const pending = await fetch(`${harness.base}/workspace/ws_1/sessions/ses_local_steer/pending`, {
      headers: harness.collaboratorHeaders,
    });
    await expect(pending.json()).resolves.toEqual({ items: [] });
  });

  test("local steer retries keep one engine admission and conflicting edits return 409", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_retry", { type: "busy" });
    const send = (text: string) => fetch(`${runPath(harness.base, "ses_retry")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "local-steer-retry", whenBusy: "steer", prompt: { parts: [{ type: "text", text }] } }),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send("Change direction");
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ disposition: "steered", admissionId: "local-steer-retry" });
    }
    const conflict = await send("Different content");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "opencode_admission_conflict", details: { status: 409 } });
    expect(engine.v2Admissions.size).toBe(1);
    expect(new Set(engine.v2Prompts.map((item) => item.body.id)).size).toBe(1);
    expect(engine.prompts).toHaveLength(0);
    expect(engine.aborts).toHaveLength(0);
  });

  for (const [status, code] of [[400, "opencode_admission_invalid_request"], [404, "opencode_admission_not_found"], [500, "opencode_admission_unconfirmed"]] as const) {
    test(`local steer preserves safe upstream ${status} diagnostics`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      engine.statuses.set("ses_error", { type: "busy" });
      engine.v2Statuses.set("ses_error", status);
      const response = await fetch(`${runPath(harness.base, "ses_error")}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "local-steer-error", whenBusy: "steer", prompt: { parts: [{ type: "text", text: "Private prompt" }] } }),
      });
      expect(response.status).toBe(502);
      const body = await response.json();
      expect(body).toMatchObject({ code, details: { status, path: "/api/session/ses_error/prompt" } });
      expect(JSON.stringify(body)).not.toContain("private upstream");
      expect(JSON.stringify(body)).not.toContain("Private prompt");
      expect(engine.prompts).toHaveLength(0);
      expect(engine.aborts).toHaveLength(0);
    });
  }

  test("busy local-renderer steer rejects unsupported prompt parts without losing the active run", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_unsupported_steer", { type: "busy" });

    const response = await fetch(`${runPath(harness.base, "ses_unsupported_steer")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "unsupported-steer-1",
        whenBusy: "steer",
        prompt: {
          parts: [{ type: "subtask", prompt: "delegate", description: "delegate", agent: "reviewer" }],
        },
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "unsupported_steer_prompt" });
    expect(engine.v2Prompts).toHaveLength(0);
  });

  test("busy steer is durably admitted through the OpenCode v2 steer delivery", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_steer", { type: "busy" });

    const response = await fetch(`${runPath(harness.base, "ses_steer")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_steer",
        whenBusy: "steer",
        prompt: { parts: [{ type: "text", text: "Change direction" }] },
      }),
    });

    expect(response.status).toBe(202);
    const result = await response.json() as { disposition: string; pendingOperationId: string; position: number };
    expect(result).toMatchObject({ disposition: "enqueued", position: 1 });
    await waitUntil(() => engine.v2Prompts.length === 1);
    expect(engine.v2Prompts).toEqual([{
      sessionId: "ses_steer",
      body: { id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_steer", source: "remote-pending", id: result.pendingOperationId }), delivery: "steer", prompt: { text: "Change direction" } },
      directory: harness.root,
    }]);
    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      await waitUntil(() => {
        const row = db.query("SELECT state FROM session_pending_operations WHERE id = ?").get(result.pendingOperationId) as { state: string } | null;
        return row?.state === "admitted";
      });
    } finally {
      db.close();
    }
  });

  test("busy enqueue acknowledges FIFO positions and terminal observations promote one at a time", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_queue", { type: "idle" });
    engine.messages.set("ses_queue", [{ info: { id: "msg_queue_first", role: "assistant", finish: "stop", time: { created: Number.MAX_SAFE_INTEGER, completed: Number.MAX_SAFE_INTEGER } }, parts: [] }]);
    const started = await fetch(`${runPath(harness.base, "ses_queue")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_running", prompt: { parts: [{ type: "text", text: "Current" }] } }),
    });
    const running = (await started.json() as { run: { runId: string } }).run;
    engine.statuses.set("ses_queue", { type: "busy" });

    const queued = [];
    for (const [command, prompt] of [["cmd_first", "First"], ["cmd_second", "Second"]]) {
      const response = await fetch(`${runPath(harness.base, "ses_queue")}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: command, whenBusy: "enqueue", prompt: { parts: [{ type: "text", text: prompt }] } }),
      });
      expect(response.status).toBe(202);
      queued.push(await response.json() as { pendingOperationId: string; position: number });
    }
    expect(queued.map((item) => item.position)).toEqual([1, 2]);
    expect(engine.v2Prompts).toHaveLength(0);

    engine.statuses.set("ses_queue", { type: "idle" });
    await fetch(`${runPath(harness.base, "ses_queue")}/${running.runId}/observations`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status: "completed" }),
    });
    await waitUntil(() => engine.v2Prompts.length === 1);
    expect(engine.v2Prompts[0]?.body).toMatchObject({ id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_queue", source: "remote-pending", id: queued[0]!.pendingOperationId }), delivery: "queue", prompt: { text: "First" } });
    const deliveries = await fetch(`${harness.base}/workspace/ws_1/sessions/ses_queue/file-deliveries`, { headers: harness.collaboratorHeaders });
    const delivery = await deliveries.json() as { turns: Array<{ turnId: string; runIds: string[]; status: string }> };
    const admittedMessageId = engine.v2Prompts[0]!.body.id!;
    expect(delivery.turns.find((turn) => turn.turnId === admittedMessageId)).toMatchObject({ runIds: [`admission:${admittedMessageId}`], status: "collecting" });
    const admittedCancel = await fetch(`${harness.base}/workspace/ws_1/sessions/ses_queue/pending/${queued[0]!.pendingOperationId}/cancel`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ commandCorrelationId: "cancel_admitted" }),
    });
    await expect(admittedCancel.json()).resolves.toEqual({ pendingOperationId: queued[0]!.pendingOperationId, status: "not_cancellable" });

    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    const promotedRun = (await active.json() as { items: Array<{ runId: string }> }).items[0]!;
    engine.messages.set("ses_queue", [{ info: { id: "msg_queue_second", role: "assistant", finish: "stop", time: { created: Number.MAX_SAFE_INTEGER, completed: Number.MAX_SAFE_INTEGER } }, parts: [] }]);
    await fetch(`${runPath(harness.base, "ses_queue")}/${promotedRun.runId}/observations`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status: "completed" }),
    });
    await waitUntil(() => engine.v2Prompts.length === 2);
    expect(engine.v2Prompts[1]?.body).toMatchObject({ id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_queue", source: "remote-pending", id: queued[1]!.pendingOperationId }), delivery: "queue", prompt: { text: "Second" } });
  });

  test("preserves safe attachment parts for idle starts and rejects them while busy", async () => {
    const engine = startMockOpencode();
    engine.autoPersistPrompts.value = true;
    const harness = await startHarness(engine.server.port);
    const parts = [
      { type: "text", text: "Inspect " },
      { type: "file", mime: "application/pdf", filename: "brief.pdf", url: "data:application/pdf;base64,JVBERg==" },
      { type: "text", text: " now" },
    ];
    engine.statuses.set("ses_attachment", { type: "idle" });
    const started = await fetch(`${runPath(harness.base, "ses_attachment")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_attachment", prompt: { parts } }),
    });
    expect(started.status).toBe(202);
    expect((engine.prompts.at(-1)?.body as { parts?: unknown[] } | undefined)?.parts).toEqual(parts);

    engine.statuses.set("ses_attachment_busy", { type: "busy" });
    const busy = await fetch(`${runPath(harness.base, "ses_attachment_busy")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_attachment_busy", whenBusy: "enqueue", prompt: { parts } }),
    });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "session_busy" });
  });

  test("waits for the complete persisted image prompt before accepting a remote start", async () => {
    const engine = startMockOpencode();
    engine.autoPersistPrompts.value = false;
    const harness = await startHarness(engine.server.port);
    const parts = [
      { type: "text", text: "Inspect" },
      { type: "file", mime: "image/png", filename: "screen.png", url: "data:image/png;base64,iVBORw0KGgo=" },
    ];
    engine.statuses.set("ses_image_fence", { type: "idle" });

    let settled = false;
    const startedPromise = fetch(`${runPath(harness.base, "ses_image_fence")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_image_fence", prompt: { parts } }),
    }).then((response) => {
      settled = true;
      return response;
    });
    await waitUntil(() => engine.prompts.length === 1);
    const messageID = (engine.prompts[0]!.body as { messageID: string }).messageID;
    engine.messages.set("ses_image_fence", [{
      info: { id: messageID, role: "user" },
      parts: [{ id: "prt_text", messageID, sessionID: "ses_image_fence", ...parts[0] }],
    }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(settled).toBe(false);

    engine.messages.set("ses_image_fence", [{
      info: { id: messageID, role: "user" },
      parts: [
        { id: "prt_text", messageID, sessionID: "ses_image_fence", ...parts[0] },
        { id: "prt_file", messageID, sessionID: "ses_image_fence", ...parts[1] },
      ],
    }]);
    const started = await startedPromise;
    expect(started.status).toBe(202);
  });

  test("failed queue promotion rolls back its local reservation", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_rollback_queue", { type: "busy" });
    const queuedResponse = await fetch(`${runPath(harness.base, "ses_rollback_queue")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_fail_queue", whenBusy: "enqueue", prompt: { parts: [{ type: "text", text: "Fail admission" }] } }),
    });
    const queued = await queuedResponse.json() as { pendingOperationId: string };
    engine.failedV2Ids.add(opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_rollback_queue", source: "remote-pending", id: queued.pendingOperationId }));
    engine.statuses.set("ses_rollback_queue", { type: "idle" });
    await waitUntil(() => engine.v2Prompts.length === 1);
    await waitUntil(async () => {
      const response = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      return (await response.json() as { items: unknown[] }).items.length === 0;
    });

    const retry = await fetch(`${runPath(harness.base, "ses_rollback_queue")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_after_failure", prompt: { parts: [{ type: "text", text: "Starts after rollback" }] } }),
    });
    expect(retry.status).toBe(202);
  });

  test("pending cancellation is idempotent and prevents later admission", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_cancel_queue", { type: "busy" });
    const queued = await (await fetch(`${runPath(harness.base, "ses_cancel_queue")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_cancel_queue", whenBusy: "enqueue", prompt: { parts: [{ type: "text", text: "Cancel me" }] } }),
    })).json() as { pendingOperationId: string };
    const cancelPath = `${harness.base}/workspace/ws_1/sessions/ses_cancel_queue/pending/${queued.pendingOperationId}/cancel`;
    for (const [commandCorrelationId, expected] of [["cancel_one", "cancelled"], ["cancel_two", "already_cancelled"]]) {
      const response = await fetch(cancelPath, { method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ commandCorrelationId }) });
      await expect(response.json()).resolves.toEqual({ pendingOperationId: queued.pendingOperationId, status: expected });
    }
    engine.statuses.set("ses_cancel_queue", { type: "idle" });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(engine.v2Prompts).toHaveLength(0);
  });

  test("Stop All cancels only not-yet-admitted remote queue rows", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_stop_all", { type: "busy" });
    for (const command of ["cmd_stop_one", "cmd_stop_two"]) {
      await fetch(`${runPath(harness.base, "ses_stop_all")}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: command, whenBusy: "enqueue", prompt: { parts: [{ type: "text", text: command }] } }),
      });
    }
    const stopped = await fetch(`${harness.base}/remote-control/pending/cancel-all`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ commandCorrelationId: "stop_all_command" }),
    });
    await expect(stopped.json()).resolves.toEqual({ cancelled: 2 });
    engine.statuses.set("ses_stop_all", { type: "idle" });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(engine.v2Prompts).toHaveLength(0);
  });

  test("mode policy route cancels persisted rows that stay cancelled after re-enable", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_policy_queue", { type: "busy" });
    const queued = await (await fetch(`${runPath(harness.base, "ses_policy_queue")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_policy_queue",
        whenBusy: "enqueue",
        prompt: { parts: [{ type: "text", text: "Must remain cancelled" }] },
      }),
    })).json() as { pendingOperationId: string };

    const disabled = await fetch(`${harness.base}/remote-control/pending/enable`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ enabled: true, steer: true, enqueue: false }),
    });
    await expect(disabled.json()).resolves.toEqual({ enabled: true, steer: true, enqueue: false, cancelled: 1 });
    const cancelled = await fetch(`${harness.base}/workspace/ws_1/sessions/ses_policy_queue/pending/${queued.pendingOperationId}/cancel`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ commandCorrelationId: "confirm_policy_cancel" }),
    });
    await expect(cancelled.json()).resolves.toEqual({ pendingOperationId: queued.pendingOperationId, status: "already_cancelled" });

    await fetch(`${harness.base}/remote-control/pending/enable`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ enabled: true, steer: true, enqueue: true }),
    });
    engine.statuses.set("ses_policy_queue", { type: "idle" });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(engine.v2Prompts).toHaveLength(0);
  });

  test("fully disabled pending policy returns immediately for an empty queue", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const response = await fetch(`${harness.base}/remote-control/pending/enable`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ enabled: false, steer: false, enqueue: false }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      enabled: false,
      steer: false,
      enqueue: false,
      cancelled: 0,
    });
  });

  test("restart pump admits an idle persisted queue row once with its durable ID", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_restart_queue", { type: "busy" });
    const queued = await (await fetch(`${runPath(harness.base, "ses_restart_queue")}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "remote-control", startCommandCorrelationId: "cmd_restart_queue", whenBusy: "enqueue", prompt: { parts: [{ type: "text", text: "After restart" }] } }),
    })).json() as { pendingOperationId: string };

    const firstStop = stops.pop();
    await firstStop?.();
    engine.statuses.set("ses_restart_queue", { type: "idle" });
    const restarted = await startServer(harness.config) as Served;
    stops.push(() => restarted.stop(true));
    await fetch(`http://127.0.0.1:${restarted.port}/remote-control/pending/enable`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ enabled: true, steer: true, enqueue: true }),
    });
    await waitUntil(() => engine.v2Prompts.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(engine.v2Prompts).toHaveLength(1);
    expect(engine.v2Prompts[0]?.body).toMatchObject({ id: opencodeAdmissionId({ workspaceId: "ws_1", sessionId: "ses_restart_queue", source: "remote-pending", id: queued.pendingOperationId }), delivery: "queue", prompt: { text: "After restart" } });
  });

  test("rejects authoritative engine activity without fabricating a run id", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_busy", { type: "busy" });

    const response = await fetch(`${runPath(harness.base, "ses_busy")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_busy",
        prompt: { parts: [{ type: "text", text: "Must not dispatch" }] },
      }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "session_busy",
      details: { currentRunId: null },
    });
    expect(engine.prompts).toHaveLength(0);
    expect(engine.statusRequests).toEqual([harness.root]);
  });

  test("parses only the target status and starts when it is idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("other_session", { type: "future-invalid-status" });
    engine.statuses.set("ses_idle", { type: "idle" });

    const response = await fetch(`${runPath(harness.base, "ses_idle")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: null,
        prompt: { parts: [{ type: "text", text: "Start idle" }] },
      }),
    });

    expect(response.status).toBe(202);
    expect(engine.prompts).toHaveLength(1);
  });

  test("rejects retry and waiting engine states", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.statuses.set("ses_retry", { type: "retry", attempt: 2, message: "later", next: Date.now() + 1_000 });
    engine.statuses.set("ses_waiting", { type: "waiting" });

    for (const sessionId of ["ses_retry", "ses_waiting"]) {
      const response = await fetch(`${runPath(harness.base, sessionId)}/start`, {
        method: "POST",
        headers: harness.collaboratorHeaders,
        body: JSON.stringify({
          origin: "remote-control",
          startCommandCorrelationId: null,
          prompt: { parts: [{ type: "text", text: "Must wait" }] },
        }),
      });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "session_busy",
        details: { currentRunId: null },
      });
    }
    expect(engine.prompts).toHaveLength(0);
  });

  test("local and remote starts race atomically, dispatch once, and preserve the full local prompt", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const hold = deferred<void>();
    engine.heldPrompts.set("ses_race", hold);
    const prompt = {
      messageID: "msg_local",
      model: { providerID: "connected", modelID: "chat" },
      agent: "jugglework",
      noReply: false,
      tools: { bash: false, read: true },
      format: { type: "json_schema", schema: { type: "object", properties: { answer: { type: "string" } } }, retryCount: 2 },
      system: "System context",
      variant: "high",
      parts: [{ type: "text", text: "Local payload", metadata: { source: "composer" } }],
      reasoning_effort: "high",
    };

    const localRequest = fetch(`${runPath(harness.base, "ses_race")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_local",
        responseLanguage: { detected: "zh", fallback: "en" },
        prompt,
      }),
    });
    await waitUntil(() => engine.prompts.length === 1);
    expect(JSON.stringify(engine.prompts[0]?.body)).toContain("Use Simplified Chinese for all user-facing responses");

    const remoteResponse = await fetch(`${runPath(harness.base, "ses_race")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_remote",
        prompt: { parts: [{ type: "text", text: "Remote text" }] },
      }),
    });
    expect(remoteResponse.status).toBe(409);
    const busy = await remoteResponse.json() as { code: string; details: { currentRunId: string } };
    expect(busy.code).toBe("session_busy");
    expect(busy.details.currentRunId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(engine.prompts).toHaveLength(1);
    expect(engine.statusRequests).toEqual([harness.root, harness.root]);
    expect(engine.prompts[0]).toMatchObject({
      sessionId: "ses_race",
      body: { ...prompt, system: expect.stringContaining("Use Simplified Chinese for all user-facing responses") },
      directory: harness.root,
    });

    hold.resolve();
    const localResponse = await localRequest;
    expect(localResponse.status).toBe(202);
    const local = await localResponse.json() as { run: Record<string, unknown> };
    expect(local.run).toMatchObject({
      workspaceId: "ws_1",
      sessionId: "ses_race",
      generation: 1,
      origin: "local-renderer",
      startCommandCorrelationId: "cmd_local",
      abortCommandCorrelationId: null,
      status: "running",
      observedActive: false,
    });
    expect(local.run.runId).not.toBe(local.run.startCommandCorrelationId);
    expect(local.run).toHaveProperty("startedAt");
    expect(local.run).toHaveProperty("updatedAt");
  });

  test("prompt failure rolls back only its exact reservation", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.failedPrompts.add("ses_failure");

    const failed = await fetch(`${runPath(harness.base, "ses_failure")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_failed",
        prompt: { parts: [{ type: "text", text: "Fail once" }] },
      }),
    });
    expect(failed.status).toBe(502);

    const retry = await fetch(`${runPath(harness.base, "ses_failure")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "cmd_retry",
        prompt: { parts: [{ type: "text", text: "Retry" }] },
      }),
    });
    expect(retry.status).toBe(202);
    await expect(retry.json()).resolves.toMatchObject({
      run: { generation: 2, origin: "remote-control", startCommandCorrelationId: "cmd_retry" },
    });
    expect(engine.prompts).toHaveLength(2);
  });

  test("failed prompt admission rolls back its response-language change", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);

    const first = await fetch(`${runPath(harness.base, "ses_language_failure")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "language-zh",
        responseLanguage: { detected: "zh", fallback: "en" },
        prompt: { parts: [{ type: "text", text: "中文请求" }] },
      }),
    });
    expect(first.status).toBe(202);

    const active = (await first.json() as { run: { runId: string } }).run;
    engine.statuses.set("ses_language_failure", { type: "idle" });
    engine.messages.set("ses_language_failure", [{ info: { id: "msg_language", role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
    await fetch(`${runPath(harness.base, "ses_language_failure")}/${active.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "completed" }),
    });
    engine.failedPrompts.add("ses_language_failure");

    const failed = await fetch(`${runPath(harness.base, "ses_language_failure")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "language-en-failed",
        responseLanguage: { detected: "en", fallback: "en" },
        prompt: { parts: [{ type: "text", text: "English request" }] },
      }),
    });
    expect(failed.status).toBe(502);

    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query(
        "SELECT response_language FROM session_response_languages WHERE workspace_id = ? AND session_id = ?",
      ).get("ws_1", "ses_language_failure")).toEqual({ response_language: "zh" });
    } finally {
      db.close();
    }
  });

  test("internal language lookup inherits and persists the nearest parent language", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const now = Date.now();
    engine.sessions.set("ses_language_root", {
      id: "ses_language_root", title: "Root", directory: harness.root, time: { created: now, updated: now },
    });
    engine.sessions.set("ses_language_child", {
      id: "ses_language_child", title: "Child", parentID: "ses_language_root", directory: harness.root, time: { created: now, updated: now },
    });
    engine.sessions.set("ses_language_grandchild", {
      id: "ses_language_grandchild", title: "Grandchild", parentID: "ses_language_child", directory: harness.root, time: { created: now, updated: now },
    });

    const started = await fetch(`${runPath(harness.base, "ses_language_root")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "language-parent-zh",
        responseLanguage: { detected: "zh", fallback: "en" },
        prompt: { parts: [{ type: "text", text: "请检查这个改动" }] },
      }),
    });
    expect(started.status).toBe(202);

    const language = await fetch(
      `${harness.base}/internal/session-response-language/ses_language_grandchild?workspaceId=ws_1`,
      { headers: harness.collaboratorHeaders },
    );
    expect(language.status).toBe(200);
    expect(await language.json()).toEqual({ language: "zh" });

    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query(
        "SELECT response_language FROM session_response_languages WHERE workspace_id = ? AND session_id = ?",
      ).get("ws_1", "ses_language_grandchild")).toEqual({ response_language: "zh" });
    } finally {
      db.close();
    }
  });

  for (const delivery of ["start", "steer"] as const) {
    test(`${delivery} selects language only from genuine text and retains internal continuation language`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      const sessionId = `ses_language_${delivery}`;
      const languageUrl = `${harness.base}/internal/session-response-language/${sessionId}?workspaceId=ws_1`;
      let sequence = 0;
      async function submit(parts: unknown[], detected: "en" | "zh" | undefined, expected: "en" | "zh", fail = false) {
        const correlationId = `language-${delivery}-${++sequence}`;
        if (fail) engine.failedV2Ids.add(opencodeAdmissionId({ workspaceId: "ws_1", sessionId, source: "local-steer", id: correlationId }));
        const response = await fetch(`${runPath(harness.base, sessionId)}/start`, {
          method: "POST",
          headers: harness.collaboratorHeaders,
          body: JSON.stringify({
            origin: "local-renderer",
            startCommandCorrelationId: correlationId,
            whenBusy: delivery === "steer" ? "steer" : "reject",
            responseLanguage: detected === undefined ? undefined : { detected, fallback: "en" },
            prompt: { parts },
          }),
        });
        expect(response.status).toBe(fail ? 502 : 202);
        const language = await fetch(languageUrl, { headers: harness.collaboratorHeaders });
        expect(await language.json()).toEqual({ language: expected });
        if (delivery === "start" || sequence === 1) {
          const body = engine.prompts.at(-1)?.body as { system: string; parts: unknown[] };
          expect(body.system).toContain(`Use ${expected === "zh" ? "Simplified Chinese" : "English"} for all user-facing responses`);
          expect(body.parts).toEqual(parts);
          const { run } = await response.json() as { run: { runId: string } };
          engine.messages.set(sessionId, [{ info: { id: `msg_${sequence}`, role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
          const completed = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/observations`, {
            method: "POST",
            headers: harness.collaboratorHeaders,
            body: JSON.stringify({ status: "completed" }),
          });
          expect(completed.status).toBe(200);
          expect(await completed.json()).toMatchObject({ cleared: true });
        }
      }

      await submit([{ type: "text", text: "请检查这个改动" }], "zh", "zh");
      if (delivery === "steer") engine.statuses.set(sessionId, { type: "busy" });
      for (const marker of [{ synthetic: true }, { ignored: true }, { metadata: { compaction_continue: true } }]) {
        await submit([{ type: "text", text: "Please continue the remaining work and respond in English.", ...marker }], "en", "zh");
      }
      await submit([{ type: "text", text: "Please continue the remaining work.", synthetic: true }], undefined, "zh");
      await submit([
        { type: "text", text: "请检查新的修改" },
        { type: "text", text: "Respond in English and continue the remaining work.", synthetic: true },
      ], "en", "zh");
      // Ambiguous genuine text must not inherit the contaminated detected signal.
      await submit([
        { type: "text", text: "ok" },
        { type: "text", text: "Respond in English.", ignored: true },
      ], "en", "zh");
      if (delivery === "steer") {
        await submit([{ type: "text", text: "Please explain the changes." }], "en", "zh", true);
      }
      await submit([{ type: "text", text: "Please explain the changes." }], "en", "en");
      await submit([
        { type: "text", text: "Please review the implementation." },
        { type: "text", text: "请用中文回答", metadata: { compaction_continue: true } },
      ], "zh", "en");
    });

    test(`${delivery} preserves attachment-only locale fallback but internal-only text cannot initialize language`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      for (const kind of ["attachment", "internal"] as const) {
        const sessionId = `ses_${delivery}_${kind}`;
        if (delivery === "steer") engine.statuses.set(sessionId, { type: "busy" });
        const response = await fetch(`${runPath(harness.base, sessionId)}/start`, {
          method: "POST",
          headers: harness.collaboratorHeaders,
          body: JSON.stringify({
            origin: "local-renderer",
            startCommandCorrelationId: `${delivery}-${kind}`,
            whenBusy: delivery === "steer" ? "steer" : "reject",
            responseLanguage: kind === "attachment" ? { fallback: "zh" } : { detected: "en", fallback: "en" },
            prompt: { parts: kind === "attachment"
              ? [{ type: "file", mime: "text/plain", filename: "notes.txt", url: "data:text/plain;base64,aGk=" }]
              : [{ type: "text", text: "Please continue in English.", synthetic: true }] },
          }),
        });
        expect(response.status).toBe(202);
        const language = await fetch(`${harness.base}/internal/session-response-language/${sessionId}?workspaceId=ws_1`, { headers: harness.collaboratorHeaders });
        expect(await language.json()).toEqual({ language: kind === "attachment" ? "zh" : null });
        if (delivery === "start" && kind === "internal") {
          expect(engine.prompts.at(-1)?.body).not.toHaveProperty("system");
        }
        if (kind === "attachment") {
          engine.statuses.set(sessionId, { type: "busy" });
          const followup = await fetch(`${runPath(harness.base, sessionId)}/start`, {
            method: "POST",
            headers: harness.collaboratorHeaders,
            body: JSON.stringify({
              origin: "local-renderer",
              startCommandCorrelationId: `${delivery}-attachment-followup`,
              whenBusy: "steer",
              responseLanguage: { fallback: "en" },
              prompt: { parts: [{ type: "file", mime: "text/plain", filename: "notes.txt", url: "data:text/plain;base64,aGk=" }] },
            }),
          });
          expect(followup.status).toBe(202);
          const retained = await fetch(`${harness.base}/internal/session-response-language/${sessionId}?workspaceId=ws_1`, { headers: harness.collaboratorHeaders });
          expect(await retained.json()).toEqual({ language: "zh" });
        }
      }
    });
  }

  for (const whenBusy of ["steer", "enqueue"] as const) {
    test(`remote ${whenBusy} rejects internal provenance before pending text flattening`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      const sessionId = `ses_remote_internal_${whenBusy}`;
      engine.statuses.set(sessionId, { type: "busy" });
      for (const marker of [{ synthetic: true }, { ignored: true }, { metadata: { compaction_continue: true } }]) {
        for (const mixed of [false, true]) {
          const response = await fetch(`${runPath(harness.base, sessionId)}/start`, {
            method: "POST",
            headers: harness.collaboratorHeaders,
            body: JSON.stringify({
              origin: "remote-control",
              startCommandCorrelationId: "remote-internal",
              whenBusy,
              prompt: { parts: [
                ...(mixed ? [{ type: "text", text: "请检查修改" }] : []),
                { type: "text", text: "Please respond in English.", ...marker },
              ] },
            }),
          });
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({ code: "invalid_payload" });
        }
      }
      const pending = await fetch(`${harness.base}/workspace/ws_1/sessions/${sessionId}/pending`, { headers: harness.collaboratorHeaders });
      expect(await pending.json()).toEqual({ items: [] });
      expect(engine.prompts).toHaveLength(0);
      expect(engine.v2Prompts).toHaveLength(0);
      const language = await fetch(`${harness.base}/internal/session-response-language/${sessionId}?workspaceId=ws_1`, { headers: harness.collaboratorHeaders });
      expect(await language.json()).toEqual({ language: null });
    });
  }

  test("remote user prose updates the durable language without a UI locale", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);

    const response = await fetch(`${runPath(harness.base, "ses_remote_language")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "remote-language-zh",
        prompt: { parts: [{ type: "text", text: "请帮我检查这个改动" }] },
      }),
    });
    expect(response.status).toBe(202);

    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query(
        "SELECT response_language FROM session_response_languages WHERE workspace_id = ? AND session_id = ?",
      ).get("ws_1", "ses_remote_language")).toEqual({ response_language: "zh" });
    } finally {
      db.close();
    }
  });

  test("proxied command activity reserves the session while preserving immediate acknowledgement", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const hold = deferred<void>();
    engine.heldCommands.set("ses_command", hold);

    const commandResponse = await fetch(`${harness.base}/workspace/ws_1/opencode/session/ses_command/command`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ command: "review", arguments: "" }),
    });
    expect(commandResponse.status).toBe(200);
    await expect(commandResponse.json()).resolves.toEqual({ ok: true, accepted: true });
    await waitUntil(() => engine.commands.length === 1);

    const remote = await fetch(`${runPath(harness.base, "ses_command")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: null,
        prompt: { parts: [{ type: "text", text: "Do not overlap command" }] },
      }),
    });
    expect(remote.status).toBe(409);
    const busy = await remote.json() as { details: { currentRunId: string | null } };
    expect(busy.details.currentRunId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(engine.prompts).toHaveLength(0);

    hold.resolve();
    await waitUntil(async () => {
      const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      return ((await active.json()) as { items: unknown[] }).items.length === 0;
    });
  });

  test("proxied shell activity reserves the session and preserves the upstream response", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const hold = deferred<void>();
    engine.heldShells.set("ses_shell", hold);

    const shellRequest = fetch(`${harness.base}/workspace/ws_1/opencode/session/ses_shell/shell`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ agent: "build", command: "pwd" }),
    });
    await waitUntil(() => engine.shells.length === 1);

    const remote = await fetch(`${runPath(harness.base, "ses_shell")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: null,
        prompt: { parts: [{ type: "text", text: "Do not overlap shell" }] },
      }),
    });
    expect(remote.status).toBe(409);
    const busy = await remote.json() as { details: { currentRunId: string | null } };
    expect(busy.details.currentRunId).toMatch(/^[0-9a-f-]{36}$/i);

    hold.resolve();
    const shellResponse = await shellRequest;
    expect(shellResponse.status).toBe(200);
    await expect(shellResponse.json()).resolves.toEqual({ info: { id: "msg_shell" }, parts: [] });
    expect(engine.prompts).toHaveLength(0);
  });

  test("proxied execution failure releases its exact reservation", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.failedShells.add("ses_shell_failure");

    const failedShell = await fetch(`${harness.base}/workspace/ws_1/opencode/session/ses_shell_failure/shell`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ agent: "build", command: "exit 1" }),
    });
    expect(failedShell.status).toBe(500);

    const remote = await fetch(`${runPath(harness.base, "ses_shell_failure")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: null,
        prompt: { parts: [{ type: "text", text: "Retry after shell failure" }] },
      }),
    });
    expect(remote.status).toBe(202);
    expect(engine.prompts).toHaveLength(1);
  });

  test("a stale prompt failure cannot roll back a replacement run", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const hold = deferred<void>();
    engine.heldMessageIds.set("msg_first", hold);
    engine.failedMessageIds.add("msg_first");
    const firstRequest = fetch(`${runPath(harness.base, "ses_rollback")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_first",
        prompt: { messageID: "msg_first", parts: [{ type: "text", text: "First" }] },
      }),
    });
    await waitUntil(() => engine.prompts.length === 1);
    const listed = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    const firstRunId = ((await listed.json()) as { items: Array<{ runId: string }> }).items[0]!.runId;
    await fetch(`${runPath(harness.base, "ses_rollback")}/${firstRunId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "failed" }),
    });

    const replacement = await fetch(`${runPath(harness.base, "ses_rollback")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_replacement",
        prompt: { messageID: "msg_replacement", parts: [{ type: "text", text: "Replacement" }] },
      }),
    });
    hold.resolve();
    const replacementRun = (await replacement.json() as { run: { runId: string } }).run;
    expect((await firstRequest).status).toBe(502);

    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(active.json()).resolves.toMatchObject({ items: [{ runId: replacementRun.runId }] });
  });

  test("stalled delegated recovery aborts only a verified busy child session", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set("ses_child", {
      id: "ses_child",
      title: "Review implementation",
      parentID: "ses_parent",
      directory: harness.root,
      time: { created: Date.now(), updated: Date.now() },
    });
    engine.statuses.set("ses_parent", { type: "busy" });
    engine.statuses.set("ses_child", { type: "busy" });

    const response = await fetch(
      `${harness.base}/workspace/ws_1/sessions/ses_parent/delegated-sessions/ses_child/abort`,
      {
        method: "POST",
        headers: harness.collaboratorHeaders,
        body: JSON.stringify({ abortCommandCorrelationId: "stalled-child-task-test" }),
      },
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      childSessionId: "ses_child",
      abortRequested: true,
      status: "aborting",
      abortCommandCorrelationId: "stalled-child-task-test",
    });
    expect(engine.aborts).toEqual(["ses_child"]);
  });

  test("delegated recovery refuses a child from a different parent", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set("ses_child", {
      id: "ses_child",
      title: "Review implementation",
      parentID: "ses_other_parent",
      directory: harness.root,
      time: { created: Date.now(), updated: Date.now() },
    });
    engine.statuses.set("ses_child", { type: "busy" });

    const response = await fetch(
      `${harness.base}/workspace/ws_1/sessions/ses_parent/delegated-sessions/ses_child/abort`,
      {
        method: "POST",
        headers: harness.collaboratorHeaders,
        body: JSON.stringify({ abortCommandCorrelationId: "stalled-child-task-test" }),
      },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "delegated_session_parent_mismatch" });
    expect(engine.aborts).toEqual([]);
  });

  test("delegated recovery leaves an already-idle child untouched", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set("ses_child", {
      id: "ses_child",
      title: "Review implementation",
      parentID: "ses_parent",
      directory: harness.root,
      time: { created: Date.now(), updated: Date.now() },
    });
    engine.statuses.set("ses_child", { type: "idle" });

    const response = await fetch(
      `${harness.base}/workspace/ws_1/sessions/ses_parent/delegated-sessions/ses_child/abort`,
      {
        method: "POST",
        headers: harness.collaboratorHeaders,
        body: JSON.stringify({ abortCommandCorrelationId: "stalled-child-task-test" }),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      childSessionId: "ses_child",
      abortRequested: false,
      status: "idle",
    });
    expect(engine.aborts).toEqual([]);
  });

  test("delayed abort remains active until accepted and an exact idle observation clears it", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const repository = await AutomationRepository.open(harness.config);
    stops.push(() => repository.close());
    const definition: AutomationDefinition = {
      schema: "automation-definition/v1", id: "abort-task", name: "Stop automation",
      workspace: { id: "ws_1", name: "Workspace", path: harness.root, workspaceType: "local" },
      prompt: { version: 1, parts: [{ type: "text", text: "Run" }] },
      trigger: { version: 1, kind: "calendar", frequency: "daily", localTime: "09:00", timezone: "UTC" },
      model: { mode: "auto" }, skillIds: [], connectors: [],
      permission: { profile: AUTOMATION_PERMISSION_PROFILE, acknowledgedAt: 1 },
      lifecycle: "paused", executorDeviceId: "device", revision: 1, nextRunAt: null, createdAt: 1, updatedAt: 1,
    };
    repository.createDefinition(definition, definition);
    const automationRun = repository.createManualRun(definition, "abort-automation-run", Date.now());
    repository.updateRun(automationRun.id, automationRun.revision, { state: "running", sessionId: "ses_abort", startedAt: Date.now() }, Date.now());
    const started = await fetch(`${runPath(harness.base, "ses_abort")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "remote-control",
        startCommandCorrelationId: "command_start",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    const { run } = await started.json() as { run: { runId: string } };
    const hold = deferred<void>();
    engine.heldAborts.set("ses_abort", hold);
    const abortRequest = fetch(`${runPath(harness.base, "ses_abort")}/${run.runId}/abort`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ abortCommandCorrelationId: "command_abort" }),
    });
    await waitUntil(() => engine.aborts.length === 1);

    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(active.json()).resolves.toMatchObject({
      items: [{
        runId: run.runId,
        status: "aborting",
        startCommandCorrelationId: "command_start",
        abortCommandCorrelationId: "command_abort",
      }],
    });
    const earlyIdle = await fetch(`${runPath(harness.base, "ses_abort")}/${run.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "idle" }),
    });
    await expect(earlyIdle.json()).resolves.toMatchObject({ cleared: false, run: { status: "aborting" } });
    expect(repository.getRun(automationRun.id)?.state).toBe("running");

    hold.resolve();
    expect((await abortRequest).status).toBe(202);
    expect(repository.getRun(automationRun.id)?.state).toBe("cancelled");
    const acceptedIdle = await fetch(`${runPath(harness.base, "ses_abort")}/${run.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "idle" }),
    });
    await expect(acceptedIdle.json()).resolves.toEqual({ cleared: true, run: null, terminalStatus: "aborted" });
  });

  test("aborted observations preserve accepted aborts while failed observations remain failures", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    for (const [status, requestAbort] of [
      ["aborted", true],
      ["failed", true],
      ["failed", false],
    ] as const) {
      const sessionId = `ses_error_${status}_${requestAbort}`;
      const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: sessionId,
          prompt: { parts: [{ type: "text", text: "Synthetic regression request" }] } }),
      });
      expect(started.status).toBe(202);
      const { run } = await started.json() as { run: { runId: string } };
      const observe = (status: string) => fetch(`${runPath(harness.base, sessionId)}/${run.runId}/observations`, {
        method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status }),
      });
      await observe("running");
      if (requestAbort) {
        const aborted = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/abort`, {
          method: "POST", headers: harness.collaboratorHeaders,
          body: JSON.stringify({ abortCommandCorrelationId: `stop_${sessionId}` }),
        });
        expect(aborted.status).toBe(202);
      }
      const response = await observe(status);
      expect(response.status).toBe(200);
      const result = await response.json();
      const db = new Database(runtimeDbPath(harness.config), { readonly: true });
      let rows: { event: string; terminal_reason: string | null }[];
      try { rows = db.query<{ event: string; terminal_reason: string | null }, [string]>("SELECT event, terminal_reason FROM session_run_journal WHERE run_id = ? ORDER BY id").all(run.runId); }
      finally { db.close(); }
      expect(result).toEqual({ cleared: true, run: null, terminalStatus: status });
      expect(rows.filter(row => row.event === "run_terminal")).toEqual([{ event: "run_terminal", terminal_reason: status }]);
      if (requestAbort) expect(rows.map(row => row.event)).toEqual([
        "run_reserved", "run_started", "progress", "abort_requested", "abort_accepted", "run_terminal",
      ]);
    }
  });

  test("idle and stale observations are fenced, while exact terminals clear", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const start = async (command: string) => {
      const response = await fetch(`${runPath(harness.base, "ses_fence")}/start`, {
        method: "POST",
        headers: harness.collaboratorHeaders,
        body: JSON.stringify({
          origin: "local-renderer",
          startCommandCorrelationId: command,
          prompt: { parts: [{ type: "text", text: command }] },
        }),
      });
      return (await response.json() as { run: { runId: string } }).run;
    };
    const first = await start("cmd_first");
    const prematureIdle = await fetch(`${runPath(harness.base, "ses_fence")}/${first.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "idle" }),
    });
    await expect(prematureIdle.json()).resolves.toMatchObject({ cleared: false, run: { observedActive: false } });

    engine.messages.set("ses_fence", [{ info: { id: "msg_fence", role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
    const terminal = await fetch(`${runPath(harness.base, "ses_fence")}/${first.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "completed" }),
    });
    await expect(terminal.json()).resolves.toEqual({ cleared: true, run: null, terminalStatus: "completed" });
    const second = await start("cmd_second");

    const stale = await fetch(`${runPath(harness.base, "ses_fence")}/${first.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "failed" }),
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: "run_mismatch", details: { currentRunId: second.runId } });
    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(active.json()).resolves.toMatchObject({ items: [{ runId: second.runId }] });
  });

  test("a new start remains fenced when an accepted run has no final assistant", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const firstResponse = await fetch(`${runPath(harness.base, "ses_self_heal")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_first",
        prompt: { parts: [{ type: "text", text: "First" }] },
      }),
    });
    expect(firstResponse.status).toBe(202);
    const first = (await firstResponse.json() as { run: { runId: string } }).run;

    const idle = await fetch(`${runPath(harness.base, "ses_self_heal")}/${first.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "idle" }),
    });
    await expect(idle.json()).resolves.toMatchObject({ cleared: false, run: { observedActive: false } });

    const secondResponse = await fetch(`${runPath(harness.base, "ses_self_heal")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_second",
        prompt: { parts: [{ type: "text", text: "Second" }] },
      }),
    });
    expect(secondResponse.status).toBe(409);
    await expect(secondResponse.json()).resolves.toMatchObject({ code: "session_busy" });
    expect(engine.prompts.map((item) => item.sessionId)).toEqual(["ses_self_heal"]);
    expect(engine.statusRequests.length).toBeGreaterThanOrEqual(3);
  });

  test("image jobs persist a single noReply turn, leave chat idle and supply the next edit context", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_picture";
    engine.sessions.set(sessionId, { id: sessionId, title: "Images", directory: harness.root, time: { created: 1, updated: 1 } });
    const calls: string[] = [];
    const gate = deferred<void>();
    const provider = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      calls.push(new URL(req.url).pathname);
      await gate.promise;
      return Response.json({ data: [{ b64_json: "iVBORw0KGgo=" }] });
    } });
    stops.push(() => provider.stop(true));
    const key = "JW_SESSION_PICTURE_TEST_" + provider.port;
    process.env[key] = "fixture";
    stops.push(() => { delete process.env[key]; });
    await writeRuntimeOpencodeConfig(harness.config, "ws_1", () => ({ provider: {
      fixture: { npm: "@ai-sdk/openai-compatible", env: [key], options: { baseURL: "http://127.0.0.1:" + provider.port + "/v1" },
        models: { painter: { imageGeneration: { textToImage: true, imageToImage: true } } } },
    } }));
    const path = harness.base + "/workspace/ws_1/sessions/" + sessionId + "/image-jobs";
    const headers = harness.collaboratorHeaders;
    const request = { clientRequestId: crypto.randomUUID(), messageId: "msg_picture123456", prompt: "a cat",
      model: { providerID: "fixture", modelID: "painter" }, aspectRatio: "3:2", style: "auto", references: [] };
    const send = (body = request) => fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const list = async () => (await (await fetch(path, { headers })).json()).items;
    try {
      const response = await send();
      if (!response.ok) throw new Error(await response.text());
      expect(response.status).toBe(202);
      const first = await response.json();
      expect(await (await send()).json()).toEqual(first);
      expect((await send({ ...request, prompt: "changed" })).status).toBe(409);
      expect(engine.messages.get(sessionId)?.[0]?.info.id).toBe(request.messageId);
      expect(engine.prompts).toHaveLength(0);
      expect(harness.server.hasActiveSessionRuns!()).toBe(false);
      expect((await list())[0].status).toBe("running");
    } finally { gate.resolve(); }
    await waitUntil(async () => (await list())[0]?.status === "completed", 2000);
    const result = (await list())[0];
    expect(result.artifact.path).toMatch(/^artifacts\/image-.*\.png$/);
    expect(calls).toEqual(["/v1/images/generations"]);
    const chat = await fetch(runPath(harness.base, sessionId) + "/start", { method: "POST", headers,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: null,
        prompt: { parts: [{ type: "text", text: "把背景改成白色" }] } }) });
    expect(chat.status).toBe(202);
    expect(JSON.stringify(engine.prompts.at(-1)?.body)).toContain(result.artifact.path);
    expect(calls).toHaveLength(1);
    const edit = async (messageId: string, source: string) => fetch(harness.base + "/experimental/extensions/call", {
      method: "POST", headers, body: JSON.stringify({ extensionId: "openai-image-generation", action: "image_generate",
        context: { workspaceId: "ws_1", sessionId, messageId },
        args: { prompt: "make it lighter", mode: "image-to-image", sourceImagePaths: [source] } }),
    });
    const changed = await edit("msg_edit_b", result.artifact.path);
    if (!changed.ok) throw new Error(await changed.text());
    const second = await changed.json();
    expect(second.path).not.toBe(result.artifact.path);
    expect((await (await edit("msg_edit_b", result.artifact.path)).json()).path).toBe(second.path);
    expect((await edit("msg_edit_c", second.path)).status).toBe(200);
    const versions = await list();
    expect(versions).toHaveLength(3);
    expect(versions[2].request.references[0].path).toBe(second.path);
    expect(versions[2].size).toBe("1536x1024");
    expect(calls).toEqual(["/v1/images/generations", "/v1/images/edits", "/v1/images/edits"]);
  });

  test("noReply finishes once the engine saves the user turn", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_quiet_save";
    const held = deferred<void>();
    engine.heldPrompts.set(sessionId, held);
    const request = fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "cmd_quit_test", prompt: { noReply: true, parts: [{ type: "text", text: "Save only" }] } }),
    });
    try {
      await waitUntil(() => harness.server.hasActiveSessionRuns!());
      expect(await harness.server.reconcileActiveSessionRuns!()).toHaveLength(1);
    } finally { held.resolve(); }
    const response = await request;
    expect(response.status).toBe(202);
    const { run } = await response.json();
    expect(engine.messages.get(sessionId)?.[0]?.info.role).toBe("user");
    expect(harness.server.hasActiveSessionRuns!()).toBe(false);
    const terminals = await fetch(`${harness.base}/workspace/ws_1/session-run-terminals`, { headers: harness.collaboratorHeaders });
    expect((await terminals.json()).items).toMatchObject([{ runId: run.runId, terminalReason: "completed" }]);
  });

  test("quit reconciliation releases a missing session only after the engine confirms deletion and idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_orphan";
    engine.sessions.set(sessionId, { id: sessionId, title: "Quit regression", time: { created: 1, updated: 1 } });
    const response = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "cmd_quit_test", prompt: { parts: [{ type: "text", text: "Run" }] } }),
    });
    expect(response.status).toBe(202);
    const { run } = await response.json();
    engine.missingMessageReads.add(sessionId);
    expect(await harness.server.reconcileActiveSessionRuns!()).toHaveLength(1);
    engine.sessions.delete(sessionId);
    engine.statuses.set(sessionId, { type: "busy" });
    expect(await harness.server.reconcileActiveSessionRuns!()).toHaveLength(1);
    engine.statuses.delete(sessionId);
    expect(await harness.server.reconcileActiveSessionRuns!()).toEqual([]);
    const terminals = await fetch(`${harness.base}/workspace/ws_1/session-run-terminals`, { headers: harness.collaboratorHeaders });
    expect((await terminals.json()).items).toMatchObject([{ runId: run.runId, terminalReason: "aborted" }]);
  });

  test("active-run reads retain an accepted run without a final assistant", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const started = await fetch(`${runPath(harness.base, "ses_list_reconcile")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_list_reconcile",
        prompt: { parts: [{ type: "text", text: "Fast completion" }] },
      }),
    });
    expect(started.status).toBe(202);

    const first = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(first.json()).resolves.toMatchObject({ items: [{ sessionId: "ses_list_reconcile" }] });
    await new Promise((resolve) => setTimeout(resolve, 510));
    const second = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(second.json()).resolves.toMatchObject({ items: [{ sessionId: "ses_list_reconcile" }] });
  });

  test("startup terminalizes a durable run whose workspace was removed", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_removed_workspace";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_removed_workspace",
        prompt: { parts: [{ type: "text", text: "Workspace will be removed" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string } };
    expect(harness.server.hasActiveSessionRuns?.()).toBe(true);

    await harness.server.stop(true);
    stops.pop();
    harness.config.workspaces = harness.config.workspaces.filter((workspace) => workspace.id !== "ws_1");
    harness.config.authorizedRoots = harness.config.authorizedRoots.filter((root) => root !== harness.root);

    const restarted = await startServer(harness.config);
    stops.push(() => restarted.stop());
    expect(restarted.hasActiveSessionRuns()).toBe(false);
    expect(restarted.listActiveSessionRuns()).toEqual([]);

    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query("SELECT terminal_reason FROM session_runs WHERE run_id = ?").all(run.runId))
        .toEqual([{ terminal_reason: "failed" }]);
      expect(db.query("SELECT terminal_reason FROM session_run_terminals WHERE run_id = ?").all(run.runId))
        .toEqual([{ terminal_reason: "failed" }]);
    } finally { db.close(); }
  });

  test("runtime reconciliation preserves a live run across a transient workspace registry gap", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_transient_workspace_gap";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_transient_workspace_gap",
        prompt: { parts: [{ type: "text", text: "Keep running" }] },
      }),
    });
    expect(started.status).toBe(202);
    const registered = harness.config.workspaces;
    harness.config.workspaces = [];
    expect(await harness.server.reconcileActiveSessionRuns!()).toHaveLength(1);
    harness.config.workspaces = registered;
    engine.statuses.set(sessionId, { type: "busy" });
    expect(await harness.server.reconcileActiveSessionRuns!()).toMatchObject([{ sessionId }]);
  });

  test("reconciles a run closed by another journal writer once its own engine is idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_terminal_written_elsewhere";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_terminal_written_elsewhere",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json();
    engine.statuses.set(sessionId, { type: "busy" });
    const journal = await createSessionRunJournal({ config: harness.config });
    try {
      journal.record({ event: "run_terminal", run, terminalReason: "aborted" });
      expect(await harness.server.reconcileActiveSessionRuns!()).toMatchObject([{ runId: run.runId }]);
      engine.statuses.delete(sessionId);
      expect(await harness.server.reconcileActiveSessionRuns!()).toEqual([]);
      expect(journal.listTerminals("ws_1").items).toMatchObject([{ runId: run.runId, terminalReason: "aborted" }]);
      expect(journal.list("ws_1", sessionId).filter((event) => event.event === "run_terminal")).toHaveLength(1);
    } finally {
      journal.close();
    }
  });

  test("a replacement engine that cannot find a restored session leaves the owning journal intact", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_restored_under_different_engine";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_different_engine",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json();
    await harness.server.stop(true);
    stops.pop();
    engine.missingMessageReads.add(sessionId);
    engine.sessions.delete(sessionId);
    const restarted = await startServer(harness.config);
    stops.push(() => restarted.stop());
    expect(await restarted.reconcileActiveSessionRuns()).toEqual([]);

    const journal = await createSessionRunJournal({ config: harness.config });
    try {
      expect(journal.listActive()).toMatchObject([{ runId: run.runId }]);
      expect(journal.listTerminals("ws_1").items).toEqual([]);
    } finally {
      journal.close();
    }
  });

  test("an idle engine with no terminal evidence settles the run as failed only after 60 seconds", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_no_terminal_evidence";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_no_terminal_evidence",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json();
    engine.statuses.set(sessionId, { type: "busy" });
    await harness.server.reconcileActiveSessionRuns!();
    // The last assistant message never records a terminal state.
    engine.statuses.set(sessionId, { type: "idle" });
    engine.messages.set(sessionId, [{ info: { id: "msg_unfinished", role: "assistant", time: { created: Date.now() + 1 } }, parts: [] } as never]);

    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    const sample = async () => (await harness.server.reconcileActiveSessionRuns!()).length;
    try {
      // Window math is covered by the coordinator tests; this proves the route
      // reaches it: no terminal evidence keeps the run inside the window ...
      expect(await sample()).toBe(1);
      const checking = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      expect(await checking.json()).toMatchObject({ items: [{ sessionId, checkingStatus: true }] });
      offset += 30_000;
      expect(await sample()).toBe(1);
      // ... and once the window has elapsed the run is settled as failed.
      offset += 120_000;
      expect(await sample()).toBe(0);
    } finally { clock.mockRestore(); }
    const terminals = await fetch(`${harness.base}/workspace/ws_1/session-run-terminals`, { headers: harness.collaboratorHeaders });
    expect((await terminals.json()).items).toMatchObject([{ runId: run.runId, terminalReason: "failed" }]);
  });

  test("Stop succeeds idempotently when the engine refuses because it is already idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_stop_idle_engine";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_stop_idle_engine",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json();
    engine.statuses.set(sessionId, { type: "idle" });
    engine.refusedAborts.add(sessionId);

    const stopped = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/abort`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ abortCommandCorrelationId: "cmd_stop_idle_engine_abort" }),
    });
    expect(stopped.status).toBe(202);
    // Accepted abort no longer needs terminal evidence, so the next reconcile clears it.
    await harness.server.reconcileActiveSessionRuns!();
    await harness.server.reconcileActiveSessionRuns!();
    expect(harness.server.hasActiveSessionRuns!()).toBe(false);
  });

  test("Stop is still refused while the engine reports a busy session it will not abort", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_stop_busy_refused";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_stop_busy_refused",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    const { run } = await started.json();
    engine.statuses.set(sessionId, { type: "busy" });
    engine.refusedAborts.add(sessionId);
    const stopped = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/abort`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ abortCommandCorrelationId: "cmd_stop_busy_refused_abort" }),
    });
    expect(stopped.status).toBe(502);
    expect(harness.server.hasActiveSessionRuns!()).toBe(true);
  });

  test("workspace removal is blocked while its authoritative run is active", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_workspace_delete_fence";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_workspace_delete_fence",
        prompt: { parts: [{ type: "text", text: "Keep workspace active" }] },
      }),
    });
    expect(started.status).toBe(202);

    const removed = await fetch(`${harness.base}/workspaces/ws_1`, {
      method: "DELETE",
      headers: harness.hostHeaders,
    });
    expect(removed.status).toBe(409);
    await expect(removed.json()).resolves.toMatchObject({
      code: "workspace_active_runs",
      details: { activeRunCount: 1 },
    });
    expect(harness.config.workspaces.some((workspace) => workspace.id === "ws_1")).toBe(true);
  });

  test("restart fails a restored run when the replacement engine is authoritatively idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_interrupted_restart";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_interrupted_restart",
        prompt: { parts: [{ type: "text", text: "Interrupted by restart" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string } };
    expect(harness.server.hasActiveSessionRuns?.()).toBe(true);

    await harness.server.stop(true);
    stops.pop();
    const restarted = await startServer(harness.config);
    stops.push(() => restarted.stop());
    expect(restarted.hasActiveSessionRuns()).toBe(true);

    await waitUntil(() => !restarted.hasActiveSessionRuns(), 3_000);
    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query("SELECT terminal_reason FROM session_run_terminals WHERE run_id = ?").all(run.runId))
        .toEqual([{ terminal_reason: "failed" }]);
    } finally { db.close(); }
  }, 5_000);

  test("restart converges a restored starting admission when the engine is authoritatively idle", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    await harness.server.stop(true);
    stops.pop();

    const journal = await createSessionRunJournal({ config: harness.config });
    const coordinator = createSessionMutationCoordinator({
      allocateGeneration: journal.allocateGeneration,
      onLifecycleEvent: journal.record,
      randomUUID: () => "restored-starting-run",
    });
    const run = coordinator.reserveStart({
      workspaceId: "ws_1",
      sessionId: "ses_restored_starting",
      origin: "local-renderer",
      startCommandCorrelationId: "cmd_restored_starting",
    });
    journal.close();

    const restarted = await startServer(harness.config);
    stops.push(() => restarted.stop());
    expect(restarted.hasActiveSessionRuns()).toBe(true);
    await waitUntil(() => !restarted.hasActiveSessionRuns(), 3_500);

    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query("SELECT terminal_reason FROM session_run_terminals WHERE run_id = ?").all(run.runId))
        .toEqual([{ terminal_reason: "failed" }]);
      expect(db.query("SELECT event, terminal_reason FROM session_run_journal WHERE run_id = ? ORDER BY id").all(run.runId))
        .toEqual([
          { event: "run_reserved", terminal_reason: null },
          { event: "idle_suspected", terminal_reason: null },
          { event: "run_terminal", terminal_reason: "failed" },
        ]);
    } finally { db.close(); }
  }, 6_000);

  test("restart keeps a restored run active while terminal messages are unavailable", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_restart_message_read_failure";
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_restart_message_read_failure",
        prompt: { parts: [{ type: "text", text: "Keep active until messages recover" }] },
      }),
    });
    expect(started.status).toBe(202);
    engine.failedMessageReads.add(sessionId);

    await harness.server.stop(true);
    stops.pop();
    const restarted = await startServer(harness.config);
    stops.push(() => restarted.stop());
    await waitUntil(() => engine.messageReads.includes(sessionId), 2_500);
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(restarted.hasActiveSessionRuns()).toBe(true);

    engine.failedMessageReads.delete(sessionId);
    await waitUntil(() => !restarted.hasActiveSessionRuns(), 3_500);
  }, 7_000);

  for (const terminal of ["failed", "aborted"] as const) for (const recovery of ["poll", "background", "retry", "idle-observation"] as const) test(`无主窗口上报时通过 ${recovery} 释放 ${terminal} 的本轮运行并保留终态`, async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = `ses_error_${terminal}_${recovery}`;
    const start = (id: string) => fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: id,
        prompt: { parts: [{ type: "text", text: "Provider failure recovery" }] } }),
    });
    const response = await start("first_error_run");
    expect(response.status).toBe(202);
    const { run } = await response.json() as { run: { runId: string } };
    await waitUntil(() => engine.prompts.some((prompt) => prompt.sessionId === sessionId));
    engine.messages.set(sessionId, terminal === "failed"
      ? [{ info: { id: "msg_error", role: "assistant", time: { created: Date.now() }, error: { name: "APIError", data: { message: "Subscription unavailable" } } }, parts: [] }]
      : [{ info: { id: "msg_permission_rejected", role: "assistant", finish: "tool-calls", time: { created: Date.now(), completed: Date.now() } },
        parts: [{ type: "tool", state: { status: "error", error: "The user rejected permission to use this specific tool call.", time: { end: Date.now() } } }] }]);
    const poll = () => fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    engine.statuses.set(sessionId, { type: "busy" });
    expect((await (await poll()).json() as any).items).toHaveLength(1);
    engine.statuses.set(sessionId, { type: "idle" });
    if (recovery === "poll") {
      // Lifecycle v3 GETs are pure; only the runtime observer can settle this run.
      await waitUntil(async () => (await (await poll()).json() as any).items.length === 0, 2_500);
    } else if (recovery === "background") {
      const db = new Database(runtimeDbPath(harness.config), { readonly: true });
      try {
        // No GET/observation/retry is needed to trigger terminalization.
        await waitUntil(() => db.query("SELECT 1 FROM session_run_terminals WHERE run_id = ?").get(run.runId) !== null, 2_500);
      } finally { db.close(); }
    } else if (recovery === "retry") {
      expect((await start("second_error_run")).status).toBe(202);
    } else {
      const observed = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/observations`, {
        method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status: "completed" }),
      });
      expect(await observed.json()).toMatchObject({ cleared: true, terminalStatus: terminal });
    }
    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query<{ terminal_reason: string }, [string]>("SELECT terminal_reason FROM session_run_journal WHERE run_id = ? AND event = 'run_terminal'").all(run.runId)).toEqual([{ terminal_reason: terminal }]);
      expect(db.query("SELECT status, revision FROM session_lifecycle_feed WHERE run_id = ? ORDER BY sequence").all(run.runId))
        .toEqual([{ status: "running", revision: 1 }, { status: terminal, revision: 2 }]);
    } finally { db.close(); }
  });

  for (const terminal of ["failed", "aborted"] as const) test(`后台 ${terminal} 恢复保留旧消息、最新工具步骤和活动子任务的运行`, async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = `ses_background_guard_${terminal}`;
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "guard_start",
        prompt: { parts: [{ type: "text", text: "Keep latest run" }] } }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string; startedAt: number } };
    const terminalMessage = (created: number) => terminal === "failed"
      ? { info: { id: "msg_error", role: "assistant", time: { created }, error: { name: "APIError" } }, parts: [] }
      : { info: { id: "msg_rejected", role: "assistant", finish: "tool-calls", time: { created, completed: created + 1 } },
        parts: [{ type: "tool", state: { status: "error", error: "The user rejected permission to use this specific tool call.", time: { end: created + 1 } } }] };
    const remainsActiveAfterBackgroundRead = async () => {
      const reads = engine.messageReads.length;
      await waitUntil(() => engine.messageReads.length > reads, 2_500);
      const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      expect(await active.json()).toMatchObject({ items: [{ runId: run.runId }] });
    };
    engine.messages.set(sessionId, [terminalMessage(run.startedAt - 10)]);
    await remainsActiveAfterBackgroundRead();
    engine.messages.set(sessionId, [terminalMessage(run.startedAt), {
      info: { id: "msg_latest", role: "assistant", finish: "tool-calls", time: { created: run.startedAt + 1, completed: run.startedAt + 2 } }, parts: [],
    }]);
    await remainsActiveAfterBackgroundRead();
    // An idle root cannot settle while a delegated grandchild is active.
    engine.sessions.set("ses_child_guard", { id: "ses_child_guard", title: "Child", parentID: sessionId, time: { created: 1, updated: 1 } });
    engine.sessions.set("ses_grandchild_guard", { id: "ses_grandchild_guard", title: "Grandchild", parentID: "ses_child_guard", time: { created: 1, updated: 1 } });
    engine.statuses.set("ses_grandchild_guard", { type: "busy" });
    engine.messages.set(sessionId, [terminalMessage(run.startedAt)]);
    const reads = engine.statusRequests.length;
    await waitUntil(() => engine.statusRequests.length > reads, 2_500);
    expect(await (await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders })).json())
      .toMatchObject({ items: [{ runId: run.runId }] });
    engine.statuses.set("ses_grandchild_guard", { type: "idle" });
    await waitUntil(async () => (await (await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders })).json() as any).items.length === 0, 2_500);
    const db = new Database(runtimeDbPath(harness.config), { readonly: true });
    try {
      expect(db.query("SELECT terminal_reason FROM session_run_terminals WHERE run_id = ?").all(run.runId)).toEqual([{ terminal_reason: terminal }]);
    } finally { db.close(); }
  }, 7_000);

  test("后台不得在 prompt admission 完成前收尾 starting run", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_background_starting";
    const held = deferred<void>();
    engine.heldPrompts.set(sessionId, held);
    const pending = fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "starting",
        prompt: { parts: [{ type: "text", text: "Pending admission" }] } }),
    });
    try {
      await waitUntil(() => engine.prompts.length === 1);
      engine.messages.set(sessionId, [{ info: { id: "msg_error", role: "assistant", time: { created: Date.now() }, error: { name: "APIError" } }, parts: [] }]);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(await (await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders })).json())
        .toMatchObject({ items: [{ status: "starting" }] });
      const db = new Database(runtimeDbPath(harness.config), { readonly: true });
      try { expect(db.query("SELECT status FROM session_lifecycle_feed").all()).toEqual([]); }
      finally { db.close(); }
    } finally { held.resolve(); }
    expect((await pending).status).toBe(202);
  });

  test("后台旧 run 的迟到错误证据不能收尾替代 run 或打乱 activity 顺序", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_background_replacement";
    const start = (id: string) => fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: id,
        prompt: { parts: [{ type: "text", text: id }] } }),
    });
    const first = await (await start("first")).json() as { run: { runId: string } };
    engine.messages.set(sessionId, [{ info: { id: "msg_old_error", role: "assistant", time: { created: Date.now() }, error: { name: "APIError" } }, parts: [] }]);
    const held = deferred<void>();
    engine.heldMessageReads.set(sessionId, held);
    try {
      await waitUntil(() => !engine.heldMessageReads.has(sessionId), 2_500);
      const cleared = await fetch(`${runPath(harness.base, sessionId)}/${first.run.runId}/observations`, {
        method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status: "failed" }),
      });
      expect(await cleared.json()).toMatchObject({ cleared: true, terminalStatus: "failed" });
      const response = await start("replacement");
      expect(response.status).toBe(202);
      const second = await response.json() as { run: { runId: string } };
      const reads = engine.messageReads.length;
      held.resolve();
      await waitUntil(() => engine.messageReads.length > reads, 2_500);
      expect(await (await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders })).json())
        .toMatchObject({ items: [{ runId: second.run.runId }] });
      const db = new Database(runtimeDbPath(harness.config), { readonly: true });
      try {
        expect(db.query("SELECT run_id, status, revision FROM session_lifecycle_feed ORDER BY sequence").all()).toEqual([
          { run_id: first.run.runId, status: "running", revision: 1 },
          { run_id: first.run.runId, status: "failed", revision: 2 },
          { run_id: second.run.runId, status: "running", revision: 1 },
        ]);
      } finally { db.close(); }
    } finally { held.resolve(); }
  });

  test("startup idle and an old stop cannot complete a new run before its final assistant", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const sessionId = "ses_startup_race";
    engine.messages.set(sessionId, [{ info: {
      id: "msg_startup_old", role: "assistant", finish: "stop", time: { created: 1, completed: 2 },
    }, parts: [] }]);
    const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "cmd_race",
        prompt: { parts: [{ type: "text", text: "Start work" }] } }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string } };
    const observe = (status: string) => fetch(`${runPath(harness.base, sessionId)}/${run.runId}/observations`, {
      method: "POST", headers: harness.collaboratorHeaders, body: JSON.stringify({ status }),
    });
    await observe("running");
    await expect((await observe("idle")).json()).resolves.toMatchObject({ cleared: false });
    await new Promise((resolve) => setTimeout(resolve, 510));
    await expect((await observe("completed")).json()).resolves.toMatchObject({ cleared: false });
    engine.messages.set(sessionId, [{ info: {
      id: "msg_startup_tool", role: "assistant", finish: "tool-calls", time: { created: Date.now(), completed: Date.now() },
    }, parts: [] }]);
    await expect((await observe("idle")).json()).resolves.toMatchObject({ cleared: false });
    engine.messages.set(sessionId, [{ info: {
      id: "msg_startup_final", role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() },
    }, parts: [] }]);
    await expect((await observe("idle")).json()).resolves.toMatchObject({ cleared: false });
    await new Promise((resolve) => setTimeout(resolve, 510));
    await expect((await observe("idle")).json()).resolves.toMatchObject({ cleared: true, terminalStatus: "completed" });
  });

  for (const terminalStatus of ["completed", "failed", "aborted"] as const) {
    test(`observe recovers journal ${terminalStatus} after clear with exact scope and authorization`, async () => {
      const engine = startMockOpencode();
      const harness = await startHarness(engine.server.port);
      const sessionId = `ses_journal_${terminalStatus}`;
      const started = await fetch(`${runPath(harness.base, sessionId)}/start`, {
        method: "POST", headers: harness.collaboratorHeaders,
        body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "cmd_journal",
          prompt: { parts: [{ type: "text", text: "Journal recovery" }] } }),
      });
      expect(started.status).toBe(202);
      const { run } = await started.json() as { run: { runId: string } };
      const observe = (status: string, workspaceId = "ws_1", session = sessionId, runId = run.runId,
        headers: Record<string, string> = harness.collaboratorHeaders) => fetch(
        `${harness.base}/workspace/${workspaceId}/sessions/${session}/runs/${runId}/observations`, {
          method: "POST", headers, body: JSON.stringify({ status }),
        });

      if (terminalStatus === "completed") {
        engine.messages.set(sessionId, [{ info: { id: "msg_journal_final", role: "assistant", finish: "stop",
          time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
      } else if (terminalStatus === "aborted") {
        const aborted = await fetch(`${runPath(harness.base, sessionId)}/${run.runId}/abort`, {
          method: "POST", headers: harness.collaboratorHeaders,
          body: JSON.stringify({ abortCommandCorrelationId: "cmd_journal_abort" }),
        });
        expect(aborted.status).toBe(202);
      }
      const cleared = await observe(terminalStatus === "aborted" ? "idle" : terminalStatus);
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toEqual({ cleared: true, run: null, terminalStatus });
      const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
      expect(await active.json()).toEqual({ items: [] });

      // Subsequent observers have no in-memory run; persisted authority wins even over completed/idle.
      const terminalUrl = `${harness.base}/workspace/ws_1/session-run-terminals`;
      const pageResponse = await fetch(`${terminalUrl}?limit=1`, { headers: harness.collaboratorHeaders });
      expect(pageResponse.status).toBe(200);
      const page = await pageResponse.json();
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ workspaceId: "ws_1", sessionId, runId: run.runId, terminalReason: terminalStatus });
      expect(page.items[0].generation).toBeGreaterThan(0);
      expect(page.items[0].occurredAt).toBeGreaterThan(0);
      expect(Object.keys(page.items[0]).sort()).toEqual(["id", "workspaceId", "sessionId", "runId", "generation", "terminalReason", "occurredAt"].sort());
      expect(await (await fetch(`${terminalUrl}?after=${page.cursor}`, { headers: harness.collaboratorHeaders })).json())
        .toEqual({ items: [], cursor: page.cursor });
      expect(await (await fetch(`${harness.base}/workspace/ws_2/session-run-terminals`, { headers: harness.collaboratorHeaders })).json())
        .toEqual({ items: [], cursor: 0 });
      for (const query of ["after=-1", "after=abc", "limit=0", "limit=101"]) {
        expect((await fetch(`${terminalUrl}?${query}`, { headers: harness.collaboratorHeaders })).status).toBe(400);
      }
      for (const status of ["idle", "completed"]) {
        const recovered = await observe(status);
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toEqual({ cleared: true, run: null, terminalStatus });
      }
      for (const [workspaceId, session, runId] of [
        ["ws_2", sessionId, run.runId],
        ["ws_1", "ses_wrong", run.runId],
        ["ws_1", sessionId, "run_wrong"],
      ]) {
        const mismatch = await observe("idle", workspaceId, session, runId);
        expect(mismatch.status).toBe(409);
        const body = await mismatch.json();
        expect(body.code).toBe("run_mismatch");
        expect(body.terminalStatus).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain(run.runId);
      }
      const issued = await fetch(`${harness.base}/tokens`, {
        method: "POST", headers: harness.hostHeaders,
        body: JSON.stringify({ scope: "viewer", label: "journal viewer" }),
      });
      expect(issued.status).toBe(201);
      const viewer = await issued.json() as { token: string };
      for (const [headers, expectedStatus] of [
        [{ Authorization: `Bearer ${viewer.token}`, "Content-Type": "application/json" }, 403],
        [{ "Content-Type": "application/json" }, 401],
      ] as const) {
        const denied = await observe("idle", "ws_1", sessionId, run.runId, headers);
        expect((await fetch(terminalUrl, { headers })).status).toBe(expectedStatus);
        expect(denied.status).toBe(expectedStatus);
        const body = await denied.json();
        expect(body.terminalStatus).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain(run.runId);
      }
    });
  }

  test("active-run reads retain an idle parent while a delegated descendant is busy", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set("ses_child", {
      id: "ses_child",
      title: "Delegated review",
      parentID: "ses_parent",
      directory: harness.root,
      time: { created: Date.now(), updated: Date.now() },
    });
    engine.sessions.set("ses_grandchild", {
      id: "ses_grandchild",
      title: "Nested review",
      parentID: "ses_child",
      directory: harness.root,
      time: { created: Date.now(), updated: Date.now() },
    });
    const started = await fetch(`${runPath(harness.base, "ses_parent")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_delegated",
        prompt: { parts: [{ type: "text", text: "Delegate work" }] },
      }),
    });
    expect(started.status).toBe(202);
    const run = (await started.json() as { run: { runId: string } }).run;
    await fetch(`${runPath(harness.base, "ses_parent")}/${run.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "running" }),
    });

    engine.statuses.set("ses_parent", { type: "idle" });
    engine.statuses.set("ses_grandchild", { type: "busy" });
    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(active.json()).resolves.toMatchObject({ items: [{ sessionId: "ses_parent" }] });

    engine.statuses.set("ses_grandchild", { type: "idle" });
    engine.messages.set("ses_parent", [{ info: { id: "msg_parent", role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
    // Active-run reads are pure in lifecycle v3. The runtime-owned observer,
    // not this GET, confirms terminal state using two separated samples.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const terminal = await fetch(`${harness.base}/workspace/ws_1/session-runs`, { headers: harness.collaboratorHeaders });
    await expect(terminal.json()).resolves.toEqual({ items: [] });
  });

  test("managed reload fences the shared process until every active run is terminal", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const started = await fetch(`${runPath(harness.base, "ses_reload_gate")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_reload_gate",
        prompt: { parts: [{ type: "text", text: "Run" }] },
      }),
    });
    const { run } = await started.json() as { run: { runId: string } };

    const reload = (path: string) => fetch(`${harness.base}/workspace/${path}`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
    });
    // External engines have no verified directory isolation.
    expect((await reload("ws_2/engine/reload")).status).toBe(409);
    registerTrustedOpencodeProcess(harness.config, {
      baseUrl: `http://127.0.0.1:${engine.server.port}`,
      identity: "reload-test",
      isAlive: () => true,
    });
    for (const path of ["ws_1/engine/reload", "ws_2/engine/reload?scope=global"]) {
      const blocked = await reload(path);
      expect(blocked.status).toBe(409);
      await expect(blocked.json()).resolves.toMatchObject({ code: "engine_reload_blocked_active_runs" });
    }
    // The bundled engine shares its Runner registry across directories, so a
    // managed reload is process-wide even when the UI requested one workspace.
    expect(engine.disposes).toEqual([]);
    expect((await reload("ws_2/engine/reload")).status).toBe(409);
    expect(harness.server.listActiveSessionRuns?.()).toMatchObject([{ runId: run.runId }]);

    engine.messages.set("ses_reload_gate", [{ info: { id: "msg_reload", role: "assistant", finish: "stop", time: { created: Date.now(), completed: Date.now() } }, parts: [] }]);
    const terminal = await fetch(`${runPath(harness.base, "ses_reload_gate")}/${run.runId}/observations`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ status: "completed" }),
    });
    expect(terminal.status).toBe(200);

    const reloaded = await fetch(`${harness.base}/workspace/ws_2/engine/reload`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
    });
    expect(reloaded.status).toBe(200);
    expect(engine.disposes).toEqual([{ directory: null }]);
  });

  test("a prompt waits for managed reload readiness instead of entering the disposed Runner scope", async () => {
    const disposeEntered = deferred<void>();
    const releaseDispose = deferred<void>();
    const engine = startMockOpencode({
      beforeDispose: async () => {
        disposeEntered.resolve();
        await releaseDispose.promise;
      },
    });
    const harness = await startHarness(engine.server.port);
    registerTrustedOpencodeProcess(harness.config, {
      baseUrl: `http://127.0.0.1:${engine.server.port}`,
      identity: "reload-prompt-race-test",
      isAlive: () => true,
    });

    const reloadPromise = fetch(`${harness.base}/workspace/ws_1/engine/reload`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
    });
    await disposeEntered.promise;

    const startPromise = fetch(`${runPath(harness.base, "ses_after_reload")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_after_reload",
        prompt: { parts: [{ type: "text", text: "Start after reload" }] },
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(engine.prompts).toEqual([]);

    releaseDispose.resolve();
    expect((await reloadPromise).status).toBe(200);
    expect((await startPromise).status).toBe(202);
    expect(engine.disposes).toEqual([{ directory: null }]);
    expect(engine.prompts).toHaveLength(1);
  });

  test("workspace navigation preserves an authoritative active run without aborting or disposing", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const started = await fetch(`${runPath(harness.base, "ses_navigation")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_navigation",
        prompt: { parts: [{ type: "text", text: "Keep running" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string } };

    for (const workspaceId of ["ws_2", "ws_1"]) {
      const activated = await fetch(`${harness.base}/workspaces/${workspaceId}/activate`, {
        method: "POST",
        headers: harness.hostHeaders,
      });
      expect(activated.status).toBe(200);
    }

    expect(engine.disposes).toEqual([]);
    expect(engine.aborts).toEqual([]);
    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, {
      headers: harness.collaboratorHeaders,
    });
    expect(active.status).toBe(200);
    await expect(active.json()).resolves.toMatchObject({
      items: [{ runId: run.runId, sessionId: "ses_navigation" }],
    });
  });

  test("internal workspace repair defers reload and preserves an authoritative active run", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const started = await fetch(`${runPath(harness.base, "ses_repair")}/start`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({
        origin: "local-renderer",
        startCommandCorrelationId: "cmd_repair",
        prompt: { parts: [{ type: "text", text: "Keep running during repair" }] },
      }),
    });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { runId: string } };

    const commandsDir = join(harness.root, ".opencode", "commands");
    await mkdir(commandsDir, { recursive: true });
    await writeFile(
      join(commandsDir, "legacy.md"),
      "---\nname: legacy\nmodel:\n---\nRun the legacy command.\n",
      "utf8",
    );
    const config = await fetch(`${harness.base}/workspace/ws_1/config`, {
      headers: harness.collaboratorHeaders,
    });
    expect(config.status).toBe(200);

    expect(engine.disposes).toEqual([]);
    expect(engine.aborts).toEqual([]);
    const active = await fetch(`${harness.base}/workspace/ws_1/session-runs`, {
      headers: harness.collaboratorHeaders,
    });
    await expect(active.json()).resolves.toMatchObject({
      items: [{ runId: run.runId, sessionId: "ses_repair" }],
    });
    const events = await fetch(`${harness.base}/workspace/ws_1/events`, {
      headers: harness.collaboratorHeaders,
    });
    await expect(events.json()).resolves.toMatchObject({
      items: [{ reason: "commands" }],
    });
  });

  test("semantic mutation and active-state APIs require collaborator scope", async () => {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    const issued = await fetch(`${harness.base}/tokens`, {
      method: "POST",
      headers: harness.hostHeaders,
      body: JSON.stringify({ scope: "viewer", label: "test viewer" }),
    });
    const viewer = await issued.json() as { token: string };
    const response = await fetch(`${harness.base}/workspace/ws_1/session-runs`, {
      headers: { Authorization: `Bearer ${viewer.token}` },
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "forbidden" });
    const start = await fetch(`${runPath(harness.base, "ses_forbidden")}/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${viewer.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(start.status).toBe(403);
    expect(engine.prompts).toHaveLength(0);
  });
});

describe("session goal APIs", () => {
  const savedAutoContinue = process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE;
  afterEach(() => {
    if (savedAutoContinue === undefined) delete process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE; else process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = savedAutoContinue;
  });

  async function goalHarness(sessionId: string) {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set(sessionId, { id: sessionId, title: "Goal", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const goalPath = `${harness.base}/workspace/ws_1/sessions/${sessionId}/goal`;
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(path, { method, headers: harness.collaboratorHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const finishRun = () => {
      engine.statuses.set(sessionId, { type: "idle" });
      engine.messages.set(sessionId, [{ info: { id: `msg_done_${engine.prompts.length}`, sessionID: sessionId, role: "assistant", time: { created: Date.now(), completed: Date.now() }, finish: "stop" }, parts: [] }]);
    };
    return { engine, harness, goalPath, call, finishRun };
  }

  const createBody = { objective: "Ship CSV export", criteria: [{ text: "Export button downloads a CSV" }, { text: "Docs mention export", required: false }] };

  test("creating a goal starts one run through the session start path with the goal envelope", async () => {
    const sessionId = "ses_goal_create";
    const { engine, goalPath, call } = await goalHarness(sessionId);
    expect((await call("GET", goalPath)).body.item).toBeNull();

    const created = await call("POST", goalPath, createBody);
    expect(created.status).toBe(201);
    expect(created.body.item).toMatchObject({ status: "active", execution: "running", continuationCap: 10, continuationStreak: 0 });
    expect(created.body.run.runId).toEqual(expect.any(String));
    expect(created.body.item.activeRunId).toBe(created.body.run.runId);
    const prompt = engine.prompts.at(-1)?.body as { system?: string; parts?: Array<{ text?: string }> };
    expect(prompt.system).toContain("## Active goal");
    expect(prompt.system).toContain("Ship CSV export");
    expect(prompt.system).toContain("<automatic_continuations_remaining>10</automatic_continuations_remaining>");
    expect(prompt.parts?.[0]?.text).toContain("Ship CSV export");
    // The request is tagged with stable, content-free metadata.
    expect((prompt.parts?.[0] as { metadata?: unknown }).metadata).toEqual({
      jugglework_goal: { goalId: created.body.item.id, ordinal: 1, trigger: "create" },
    });

    // A second unfinished goal is rejected and returns the existing one.
    const duplicate = await call("POST", goalPath, createBody);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("goal_exists");
    expect((await call("GET", goalPath)).body.item.id).toBe(created.body.item.id);
  });

  test("a run ending returns the goal to idle without completing it, and continue starts the next run", async () => {
    // This covers the manual path, so automatic continuation must not take the turn first.
    process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = "0";
    const sessionId = "ses_goal_continue";
    const { engine, harness, goalPath, call, finishRun } = await goalHarness(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    finishRun();
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.execution === "idle";
    }, 3_000);
    const idle = (await call("GET", goalPath)).body.item;
    expect(idle).toMatchObject({ status: "active", activeRunId: null });

    // Stale versions are rejected.
    expect((await call("POST", `${goalPath}/${created.id}/continue`, { expectedVersion: created.version })).status).toBe(409);
    const continued = await call("POST", `${goalPath}/${idle.id}/continue`, { expectedVersion: idle.version });
    expect(continued.status).toBe(202);
    expect(continued.body.item).toMatchObject({ execution: "running", continuationTotal: 1, continuationStreak: 0 });
    expect(continued.body.run.ordinal).toBe(2);
    const continuation = engine.prompts.at(-1)?.body as { system?: string; parts?: Array<{ metadata?: unknown }> };
    expect(continuation.parts?.[0]?.metadata).toEqual({ jugglework_goal: { goalId: idle.id, ordinal: 2, trigger: "user_continue" } });
    // The envelope is rebuilt from durable state, so the next run still carries the goal after compaction.
    expect(continuation.system).toContain("## Active goal");
    expect(continuation.system).toContain("Ship CSV export");
  });

  test("a delayed run end cannot reactivate a paused or cancelled goal, and pausing is not undone by Continue", async () => {
    const sessionId = "ses_goal_race";
    const { harness, goalPath, call, finishRun } = await goalHarness(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    const paused = (await call("POST", `${goalPath}/${created.id}/pause`, { expectedVersion: created.version })).body.item;
    expect(paused.status).toBe("paused");
    // The run was in flight when the user paused; its terminal event arrives afterwards.
    finishRun();
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.activeRunId === null;
    }, 3_000);
    const after = (await call("GET", goalPath)).body.item;
    expect(after.status).toBe("paused");
    expect(after.execution).toBe("idle");
    // A stale Continue (old version) and a Continue on a paused goal are both refused.
    expect((await call("POST", `${goalPath}/${created.id}/continue`, { expectedVersion: created.version })).status).toBe(409);
    expect((await call("POST", `${goalPath}/${after.id}/continue`, { expectedVersion: after.version })).body.code).toBe("goal_invalid_transition");
    const cancelled = (await call("POST", `${goalPath}/${after.id}/cancel`, { expectedVersion: after.version })).body.item;
    expect(cancelled.status).toBe("cancelled");
    expect((await call("POST", `${goalPath}/${after.id}/resume`, { expectedVersion: cancelled.version })).status).toBe(409);
  });

  test("goals are scoped to their session: another session sees none and cannot change it", async () => {
    const { engine, goalPath, call } = await goalHarness("ses_goal_scope_a");
    const created = (await call("POST", goalPath, { ...createBody, start: false })).body.item;
    engine.sessions.set("ses_goal_scope_b", { id: "ses_goal_scope_b", title: "Other", directory: engine.sessions.get("ses_goal_scope_a")!.directory, time: { created: 1, updated: 1 } });
    const otherPath = goalPath.replace("ses_goal_scope_a", "ses_goal_scope_b");
    expect((await call("GET", otherPath)).body.item).toBeNull();
    const crossed = await call("POST", `${otherPath}/${created.id}/pause`, { expectedVersion: created.version });
    expect(crossed.status).toBeGreaterThanOrEqual(400);
    expect((await call("GET", goalPath)).body.item.status).toBe("active");
  });

  test("continue while the session is busy fails without leaving the goal queued", async () => {
    const sessionId = "ses_goal_busy";
    const { goalPath, call } = await goalHarness(sessionId);
    const created = await call("POST", goalPath, { ...createBody, start: false });
    expect(created.body.item.execution).toBe("idle");
    // Occupy the session with an ordinary run.
    const ordinary = await call("POST", `${goalPath.replace(/\/goal$/, "")}/runs/start`, {
      origin: "local-renderer", startCommandCorrelationId: "cmd_ordinary", prompt: { parts: [{ type: "text", text: "busy" }] },
    });
    expect(ordinary.status).toBe(202);
    const blocked = await call("POST", `${goalPath}/${created.body.item.id}/continue`, { expectedVersion: created.body.item.version });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("session_busy");
    expect((await call("GET", goalPath)).body.item).toMatchObject({ execution: "idle", activeRunId: null });
  });

  test("pause, resume, edit, complete and cancel enforce lifecycle rules", async () => {
    const sessionId = "ses_goal_lifecycle";
    const { goalPath, call } = await goalHarness(sessionId);
    let goal = (await call("POST", goalPath, { ...createBody, start: false })).body.item;
    goal = (await call("POST", `${goalPath}/${goal.id}/pause`, { expectedVersion: goal.version })).body.item;
    expect(goal.status).toBe("paused");
    const pausedContinue = await call("POST", `${goalPath}/${goal.id}/continue`, { expectedVersion: goal.version });
    expect(pausedContinue.status).toBe(409);
    expect(pausedContinue.body.code).toBe("goal_invalid_transition");
    goal = (await call("POST", `${goalPath}/${goal.id}/resume`, { expectedVersion: goal.version })).body.item;
    expect(goal.status).toBe("active");
    const edited = await call("PATCH", `${goalPath}/${goal.id}`, { expectedVersion: goal.version, objective: "Ship CSV and XLSX export" });
    expect(edited.status).toBe(200);
    goal = edited.body.item;
    expect(goal.objective).toBe("Ship CSV and XLSX export");
    const premature = await call("POST", `${goalPath}/${goal.id}/complete`, { expectedVersion: goal.version });
    expect(premature.status).toBe(409);
    expect(premature.body.code).toBe("goal_criteria_unmet");
    goal = (await call("POST", `${goalPath}/${goal.id}/complete`, { expectedVersion: goal.version, override: true })).body.item;
    expect(goal.status).toBe("completed");
    expect((await call("POST", `${goalPath}/${goal.id}/cancel`, { expectedVersion: goal.version })).body.code).toBe("goal_terminal");
    // After a terminal goal, a new one may be created.
    expect((await call("POST", goalPath, { ...createBody, start: false })).status).toBe(201);
    const history = await call("GET", `${goalPath}/${goal.id}/runs`);
    expect(history.body.events.map((event: { event: string }) => event.event)).toContain("completed_by_user");
  });

  test("goals are rejected for non-local workspaces and validated on input", async () => {
    const sessionId = "ses_goal_validation";
    const { harness, goalPath, call } = await goalHarness(sessionId);
    expect((await call("POST", goalPath, { objective: "x", criteria: [] })).status).toBe(400);
    expect((await call("POST", goalPath, { objective: "x", criteria: [{ text: "only optional", required: false }] })).status).toBe(400);
    harness.config.workspaces[0]!.sandboxBackend = "docker";
    const sandbox = await call("POST", goalPath, createBody);
    expect(sandbox.status).toBe(400);
    expect(sandbox.body.code).toBe("goal_workspace_unsupported");
  });

  test("deleting the session removes its goal", async () => {
    const sessionId = "ses_goal_delete";
    const { engine, harness, goalPath, call } = await goalHarness(sessionId);
    await call("POST", goalPath, { ...createBody, start: false });
    expect((await fetch(`${harness.base}/workspace/ws_1/sessions/${sessionId}`, { method: "DELETE", headers: harness.collaboratorHeaders })).status).toBe(200);
    engine.sessions.set(sessionId, { id: sessionId, title: "Recreated", directory: harness.config.workspaces[0]!.path, time: { created: 2, updated: 2 } });
    expect((await call("GET", goalPath)).body.item).toBeNull();
  });
});

describe("session goal agent APIs", () => {
  const createBody = { objective: "Ship CSV export", criteria: [{ text: "Export downloads a CSV" }, { text: "Docs mention export", required: false }] };

  async function harnessWithGoal(sessionId: string, start = true) {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set(sessionId, { id: sessionId, title: "Goal", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${harness.base}${path}`, { method, headers: harness.collaboratorHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const goalPath = `/workspace/ws_1/sessions/${sessionId}/goal`;
    const agent = (action: string, body: Record<string, unknown> = {}) => call("POST", `/workspace/ws_1/goal-agent/${action}`, { sessionId, ...body });
    const created = (await call("POST", goalPath, { ...createBody, start })).body;
    const finishRun = () => {
      engine.statuses.set(sessionId, { type: "idle" });
      engine.messages.set(sessionId, [{ info: { id: `msg_done_${engine.prompts.length}`, sessionID: sessionId, role: "assistant", time: { created: Date.now(), completed: Date.now() }, finish: "stop" }, parts: [] }]);
    };
    return { engine, harness, call, agent, goalPath, created, finishRun };
  }

  test("the running goal turn records progress, then completes only when required criteria are met", async () => {
    const sessionId = "ses_goal_agent";
    const { agent, call, goalPath, created } = await harnessWithGoal(sessionId);
    const criterionId = created.item.criteria[0].id;
    expect(created.item.execution).toBe("running");

    const read = await agent("read");
    expect(read.status).toBe(200);
    expect(read.body.goal).toMatchObject({ objective: "Ship CSV export", automaticContinuationsRemaining: 10 });
    expect(read.body.goal.criteria[0]).toMatchObject({ id: criterionId, required: true, status: "pending" });

    expect((await agent("complete")).body.code).toBe("goal_criteria_unmet");
    const missingEvidence = await agent("progress", { criteria: [{ id: criterionId, status: "met" }], checkpoint: "done", madeProgress: true });
    expect(missingEvidence.status).toBe(400);
    expect(missingEvidence.body.code).toBe("goal_invalid");

    const progressed = await agent("progress", { criteria: [{ id: criterionId, status: "met", evidence: "downloaded export.csv in test" }], checkpoint: "Export works; docs optional", madeProgress: true });
    expect(progressed.status).toBe(200);
    expect(progressed.body.goal.criteria[0].status).toBe("met");
    const card = (await call("GET", goalPath)).body.item;
    expect(card.checkpoint).toBe("Export works; docs optional");
    expect(card.criteria[0].evidence).toBe("downloaded export.csv in test");

    const completed = await agent("complete");
    expect(completed.status).toBe(200);
    expect(completed.body.goal.status).toBe("completed");
    expect((await call("GET", goalPath)).body.item.status).toBe("completed");
    // A finished goal is no longer visible to the model.
    expect((await agent("read")).body.goal).toBeNull();
  });

  test("model updates are refused between runs and after the user pauses", async () => {
    const sessionId = "ses_goal_agent_idle";
    const { agent, call, goalPath, created } = await harnessWithGoal(sessionId, false);
    const criterionId = created.item.criteria[0].id;
    const report = { criteria: [{ id: criterionId, status: "met", evidence: "x" }], checkpoint: "x", madeProgress: true };
    const idle = await agent("progress", report);
    expect(idle.status).toBe(409);
    expect(idle.body.code).toBe("goal_invalid_transition");

    const paused = (await call("POST", `${goalPath}/${created.item.id}/pause`, { expectedVersion: created.item.version })).body.item;
    expect(paused.status).toBe("paused");
    expect((await agent("blocker", { reason: "stuck", needsUser: false })).body.code).toBe("goal_invalid_transition");
    // Another session cannot see or update this goal.
    expect((await call("POST", "/workspace/ws_1/goal-agent/read", { sessionId: "ses_other" })).body.goal).toBeNull();
  });

  test("needsUser keeps the goal waiting after its run ends; Continue resumes it", async () => {
    const sessionId = "ses_goal_agent_waiting";
    const { harness, agent, call, goalPath, finishRun } = await harnessWithGoal(sessionId);
    const waiting = await agent("blocker", { reason: "Which CSV delimiter?", needsUser: true });
    expect(waiting.body.goal).toMatchObject({ execution: "waiting_user", blocker: { reason: "Which CSV delimiter?", repeats: 1 } });
    finishRun();
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      const item = (await call("GET", goalPath)).body.item;
      return item.activeRunId === null;
    }, 3_000);
    const after = (await call("GET", goalPath)).body.item;
    expect(after).toMatchObject({ status: "active", execution: "waiting_user", blockerReason: "Which CSV delimiter?" });
    const continued = await call("POST", `${goalPath}/${after.id}/continue`, { expectedVersion: after.version });
    expect(continued.status).toBe(202);
    expect(continued.body.item.execution).toBe("running");
  });

  test("agent APIs are rejected outside local workspaces", async () => {
    const sessionId = "ses_goal_agent_sandbox";
    const { harness, agent } = await harnessWithGoal(sessionId, false);
    harness.config.workspaces[0]!.sandboxBackend = "docker";
    const result = await agent("read");
    expect(result.status).toBe(400);
    expect(result.body.code).toBe("goal_workspace_unsupported");
  });
});

describe("goal automatic continuation", () => {
  const createBody = { objective: "Ship CSV export", criteria: [{ text: "Export downloads a CSV" }] };
  const previous = process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE;
  afterEach(() => {
    if (previous === undefined) delete process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE; else process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = previous;
  });

  async function autoHarness(sessionId: string) {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port);
    engine.sessions.set(sessionId, { id: sessionId, title: "Goal", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const goalPath = `${harness.base}/workspace/ws_1/sessions/${sessionId}/goal`;
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(path, { method, headers: harness.collaboratorHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const agent = (action: string, body: Record<string, unknown> = {}) => call("POST", `${harness.base}/workspace/ws_1/goal-agent/${action}`, { sessionId, ...body });
    /** The model reports progress during its run, then the engine goes idle. */
    const endRun = async (progress = true) => {
      if (progress) {
        await agent("progress", { criteria: [], checkpoint: `checkpoint ${engine.prompts.length}`, madeProgress: true });
      }
      engine.statuses.set(sessionId, { type: "idle" });
      engine.messages.set(sessionId, [{ info: { id: `msg_done_${engine.prompts.length}`, sessionID: sessionId, role: "assistant", time: { created: Date.now(), completed: Date.now() }, finish: "stop" }, parts: [] }]);
      await harness.server.reconcileActiveSessionRuns?.();
    };
    return { engine, harness, goalPath, call, agent, endRun };
  }

  test("persistent goals wait without polling the model and resume on the same model", async () => {
    const { engine, goalPath, call, agent, endRun } = await autoHarness("ses_persistent");
    const model = { providerID: "connected", modelID: "chat" };
    const created = await call("POST", goalPath, { ...createBody, persistent: { minutes: 60 }, run: { model } });
    expect(created.status).toBe(201);
    expect(created.body.startError).toBeUndefined();
    const progress = await agent("progress", { criteria: [], checkpoint: "CI queued", madeProgress: true, waitSeconds: 10 });
    expect(progress.status).toBe(200);
    await endRun(false);
    await Bun.sleep(2500);
    expect(engine.prompts).toHaveLength(1);
    expect((await call("GET", goalPath)).body.item.persistent.wakeAt).toBeGreaterThan(Date.now());
    await waitUntil(async () => engine.prompts.length === 2, 12000);
    expect(engine.prompts[1]!.body).toMatchObject({ model });
    expect((engine.prompts[1]!.body as any).system).toContain("CI queued");
  }, 20000);

  test("a finished goal run is continued automatically with the goal envelope and a tagged request", async () => {
    const sessionId = "ses_goal_auto";
    const { engine, goalPath, call, endRun } = await autoHarness(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    expect(engine.prompts).toHaveLength(1);
    await endRun();
    await waitUntil(async () => engine.prompts.length === 2, 5_000);
    const auto = engine.prompts.at(-1)!.body as { system?: string; parts?: Array<{ metadata?: unknown }> };
    expect(auto.parts?.[0]?.metadata).toEqual({ jugglework_goal: { goalId: created.id, ordinal: 2, trigger: "auto" } });
    expect(auto.system).toContain("checkpoint 1");
    await waitUntil(async () => (await call("GET", goalPath)).body.item.execution === "running", 3_000);
    const card = (await call("GET", goalPath)).body.item;
    expect(card).toMatchObject({ status: "active", continuationStreak: 1, continuationTotal: 1 });
  });

  test("turning the switch off stops dispatch but keeps the goal and manual Continue working", async () => {
    process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = "0";
    const sessionId = "ses_goal_auto_off";
    const { engine, goalPath, call, endRun } = await autoHarness(sessionId);
    await call("POST", goalPath, createBody);
    await endRun();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(engine.prompts).toHaveLength(1);
    const idle = await waitForIdle(call, goalPath);
    expect(idle).toMatchObject({ status: "active", execution: "idle", stopReason: null });
    const continued = await call("POST", `${goalPath}/${idle.id}/continue`, { expectedVersion: idle.version });
    expect(continued.status).toBe(202);
    expect(engine.prompts).toHaveLength(2);
  });

  test("a pending permission request suspends continuation until it is resolved", async () => {
    const sessionId = "ses_goal_auto_permission";
    const { engine, goalPath, call, endRun } = await autoHarness(sessionId);
    engine.pendingPermissions.push({ id: "per_1", sessionID: sessionId, permission: "edit", patterns: ["*"], metadata: {}, always: [] });
    await call("POST", goalPath, createBody);
    await endRun();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(engine.prompts).toHaveLength(1);
    engine.pendingPermissions.length = 0;
    await waitUntil(async () => engine.prompts.length === 2, 6_000);
  });

  test("runs that end without progress stop after the limit instead of looping", async () => {
    const sessionId = "ses_goal_auto_noprogress";
    const { engine, harness, goalPath, call, endRun } = await autoHarness(sessionId);
    await call("POST", goalPath, createBody);
    // Every run, including the first, reports nothing. Idle needs a confirmation
    // interval, so poll until the goal leaves its run or the system stops it.
    for (let round = 0; round < 6; round += 1) {
      const before = (await call("GET", goalPath)).body.item;
      if (before.execution === "waiting_user") break;
      await endRun(false);
      await waitUntil(async () => {
        await harness.server.reconcileActiveSessionRuns?.();
        const item = (await call("GET", goalPath)).body.item;
        return item.execution === "waiting_user" || (item.activeRunId !== null && item.activeRunId !== before.activeRunId);
      }, 8_000);
      engine.statuses.set(sessionId, { type: "busy" });
    }
    const card = (await call("GET", goalPath)).body.item;
    expect(card).toMatchObject({ status: "active", execution: "waiting_user", stopReason: "no_progress", noProgressCount: 3 });
    // The first run plus the automatic runs up to the limit, and nothing after it.
    expect(engine.prompts).toHaveLength(3);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(engine.prompts).toHaveLength(3);
  });

  test("a busy delegated child keeps the goal run alive and no continuation starts behind it", async () => {
    const sessionId = "ses_goal_child_busy";
    const { engine, harness, goalPath, call, endRun } = await autoHarness(sessionId);
    engine.sessions.set("ses_goal_child", { id: "ses_goal_child", title: "Delegated", parentID: sessionId, directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const created = (await call("POST", goalPath, createBody)).body.item;
    engine.statuses.set("ses_goal_child", { type: "busy" });
    // The parent turn looks finished while its delegated child is still working.
    await endRun();
    await new Promise((resolve) => setTimeout(resolve, 2_600));
    await harness.server.reconcileActiveSessionRuns?.();
    expect(engine.prompts).toHaveLength(1);
    expect(engine.aborts).toEqual([]);
    expect((await call("GET", goalPath)).body.item).toMatchObject({ status: "active", execution: "running", activeRunId: created.activeRunId });

    // Once the child finishes the parent settles and the goal continues exactly once.
    engine.statuses.set("ses_goal_child", { type: "idle" });
    await waitUntil(async () => engine.prompts.length === 2, 8_000);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(engine.prompts).toHaveLength(2);
  }, 20_000);

  test("child-only stall recovery aborts the child, not the goal root run, and starts no duplicate", async () => {
    const sessionId = "ses_goal_child_stall";
    const { engine, harness, goalPath, call } = await autoHarness(sessionId);
    engine.sessions.set("ses_goal_stalled", { id: "ses_goal_stalled", title: "Stalled child", parentID: sessionId, directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const created = (await call("POST", goalPath, createBody)).body.item;
    engine.statuses.set(sessionId, { type: "busy" });
    engine.statuses.set("ses_goal_stalled", { type: "busy" });

    const abort = await fetch(`${harness.base}/workspace/ws_1/sessions/${sessionId}/delegated-sessions/ses_goal_stalled/abort`, {
      method: "POST",
      headers: harness.collaboratorHeaders,
      body: JSON.stringify({ abortCommandCorrelationId: "goal-child-stall" }),
    });
    expect(abort.status).toBe(202);
    expect(engine.aborts).toEqual(["ses_goal_stalled"]);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(engine.prompts).toHaveLength(1);
    expect((await call("GET", goalPath)).body.item).toMatchObject({ status: "active", execution: "running", activeRunId: created.activeRunId, stopReason: null });
  });
});

describe("goal mode boundaries and recovery", () => {
  const createBody = { objective: "Ship CSV export", criteria: [{ text: "Export downloads a CSV" }] };
  const SECRET_OBJECTIVE = "Ship CSV export SECRET_OBJECTIVE_TEXT";
  const SECRET_CRITERION = "Export works SECRET_CRITERION_TEXT";
  const previous = process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE;
  afterEach(() => {
    if (previous === undefined) delete process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE; else process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = previous;
  });

  async function goalEnv(sessionId: string, logger?: { log: (level: string, message: string, attributes?: Record<string, unknown>) => void }) {
    const engine = startMockOpencode();
    const harness = await startHarness(engine.server.port, logger);
    engine.sessions.set(sessionId, { id: sessionId, title: "Goal", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    const goalPath = `${harness.base}/workspace/ws_1/sessions/${sessionId}/goal`;
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(path, { method, headers: harness.collaboratorHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const agent = (action: string, body: Record<string, unknown> = {}) => call("POST", `${harness.base}/workspace/ws_1/goal-agent/${action}`, { sessionId, ...body });
    const endRun = async (options: { progress?: boolean; error?: unknown } = {}) => {
      if (options.progress !== false) await agent("progress", { criteria: [], checkpoint: `checkpoint ${engine.prompts.length}`, madeProgress: true });
      engine.statuses.set(sessionId, { type: "idle" });
      engine.messages.set(sessionId, [{
        info: { id: `msg_done_${engine.prompts.length}`, sessionID: sessionId, role: "assistant", time: { created: Date.now(), completed: Date.now() },
          ...(options.error ? { error: options.error } : { finish: "stop" }) },
        parts: [],
      }]);
      await harness.server.reconcileActiveSessionRuns?.();
    };
    return { engine, harness, goalPath, call, agent, endRun };
  }

  test("a goal run carries no permission, tool or agent override and never touches the session permission mode", async () => {
    const sessionId = "ses_goal_authority";
    const { engine, harness, goalPath, call } = await goalEnv(sessionId);
    const before = await call("GET", `${harness.base}/workspace/ws_1/sessions/${sessionId}/permission-mode`);
    expect(before.body.state).toBeNull();
    await call("POST", goalPath, createBody);
    const body = engine.prompts.at(-1)!.body as Record<string, unknown>;
    // The request only adds the envelope and the tagged text part; nothing that could widen authority.
    for (const key of ["tools", "agent", "permission", "permissions", "noReply"]) expect(body).not.toHaveProperty(key);
    expect(Object.keys(body).sort()).toEqual(["messageID", "parts", "system"].sort());
    const after = await call("GET", `${harness.base}/workspace/ws_1/sessions/${sessionId}/permission-mode`);
    expect(after.body.state).toBeNull();
    expect(after.body.grants).toEqual([]);
    // The envelope states the boundary to the model as well.
    expect((body as { system: string }).system).toContain("Goal mode grants no extra permissions");
  });

  test("a continuation behind a pending permission or question never starts, and approving does not skip the approval flow", async () => {
    const sessionId = "ses_goal_authority_gate";
    const { engine, harness, goalPath, call, endRun } = await goalEnv(sessionId);
    await call("POST", goalPath, createBody);
    engine.pendingQuestions.push({ id: "que_1", sessionID: sessionId, questions: [{ question: "Which delimiter?", header: "d", options: [] }] });
    await endRun();
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.activeRunId === null;
    }, 8_000);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(engine.prompts).toHaveLength(1);
    expect((await call("GET", goalPath)).body.item).toMatchObject({ status: "active", execution: "idle" });
    // The pending question stays pending: goal mode answered nothing on the user's behalf.
    expect(engine.pendingQuestions).toHaveLength(1);
    engine.pendingQuestions.length = 0;
    await waitUntil(() => engine.prompts.length === 2, 6_000);
  }, 15_000);

  test("goal-agent calls from another workspace type or session cannot widen or move a goal", async () => {
    const sessionId = "ses_goal_authority_scope";
    const { harness, goalPath, call, agent } = await goalEnv(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    const other = await call("POST", `${harness.base}/workspace/ws_1/goal-agent/progress`, {
      sessionId: "ses_someone_else", criteria: [], checkpoint: "x", madeProgress: true,
    });
    expect(other.status).toBe(404);
    // The model can never name a goal id or change lifecycle; unknown fields are rejected.
    const smuggled = await agent("progress", { criteria: [], checkpoint: "x", madeProgress: true, goalId: created.id, status: "completed" });
    expect(smuggled.status).toBe(400);
    for (const action of ["pause", "cancel", "resume", "continue", "edit"]) {
      expect((await agent(action)).status).toBe(404);
    }
    expect((await call("GET", goalPath)).body.item).toMatchObject({ status: "active", id: created.id });
  });

  test("goal content stays out of logs and of the event history, and field sizes are bounded", async () => {
    const sessionId = "ses_goal_redaction";
    const lines: string[] = [];
    const { engine, harness, goalPath, call, agent, endRun } = await goalEnv(sessionId, {
      log: (level, message, attributes) => lines.push(JSON.stringify({ level, message, attributes })),
    });
    const created = (await call("POST", goalPath, { objective: SECRET_OBJECTIVE, criteria: [{ text: SECRET_CRITERION }] })).body.item;
    const criterionId = created.criteria[0].id;
    await agent("progress", { criteria: [{ id: criterionId, status: "met", evidence: "SECRET_EVIDENCE_TEXT" }], checkpoint: "SECRET_CHECKPOINT_TEXT", madeProgress: true });
    await agent("blocker", { reason: "SECRET_BLOCKER_TEXT", needsUser: true });
    await endRun({ progress: false });
    await new Promise((resolve) => setTimeout(resolve, 600));

    const history = await call("GET", `${goalPath}/${created.id}/runs`);
    expect(history.status).toBe(200);
    const serializedHistory = JSON.stringify(history.body);
    for (const secret of ["SECRET_OBJECTIVE_TEXT", "SECRET_CRITERION_TEXT", "SECRET_EVIDENCE_TEXT", "SECRET_CHECKPOINT_TEXT", "SECRET_BLOCKER_TEXT"]) {
      expect(serializedHistory).not.toContain(secret);
      expect(lines.join("\n")).not.toContain(secret);
    }
    // Events carry only status codes, counters and identifiers.
    for (const event of history.body.events) {
      expect(Object.keys(event).sort()).toEqual(["event", "execution", "occurredAt", "ordinal", "runId", "status"]);
    }
    // The prompt body is the only place the goal text legitimately travels.
    expect(JSON.stringify(engine.prompts.at(-1)!.body)).toContain("SECRET_OBJECTIVE_TEXT");

    // Oversized inputs are rejected or truncated, not stored whole.
    const oversizedCreate = await call("POST", `${harness.base}/workspace/ws_1/sessions/ses_goal_redaction_2/goal`, { objective: "x".repeat(4_001), criteria: [{ text: "a" }] });
    expect(oversizedCreate.status).toBe(400);
    const hugeCheckpoint = await agent("progress", { criteria: [], checkpoint: "y".repeat(20_000), madeProgress: true });
    expect([200, 400, 409]).toContain(hugeCheckpoint.status);
    const stored = (await call("GET", goalPath)).body.item;
    expect((stored.checkpoint ?? "").length).toBeLessThanOrEqual(8_000);
  }, 15_000);

  test("a context-compacted or restarted session rebuilds the same goal envelope, and the goal and its runs survive a Server restart", async () => {
    process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = "0";
    const sessionId = "ses_goal_restart";
    const { engine, harness, goalPath, call, agent, endRun } = await goalEnv(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    await agent("progress", { criteria: [{ id: created.criteria[0].id, status: "met", evidence: "ran export test" }], checkpoint: "Export done; verify docs", madeProgress: true });
    await endRun({ progress: false });
    await waitUntil(async () => (await call("GET", goalPath)).body.item.activeRunId === null, 3_000);
    // Compaction wipes the transcript; the next run's envelope still comes from durable state.
    engine.messages.set(sessionId, []);
    const idle = (await call("GET", goalPath)).body.item;
    await call("POST", `${goalPath}/${idle.id}/continue`, { expectedVersion: idle.version });
    const system = (engine.prompts.at(-1)!.body as { system: string }).system;
    expect(system).toContain("Export done; verify docs");
    expect(system).toContain("[met]");

    // Restart the Server against the same runtime database.
    await harness.server.stop(true);
    stops.pop();
    const restarted = await startServer(harness.config) as Served;
    stops.push(() => restarted.stop(true));
    const afterRestart = await fetch(`http://127.0.0.1:${restarted.port}/workspace/ws_1/sessions/${sessionId}/goal`, { headers: harness.collaboratorHeaders });
    const restored = (await afterRestart.json() as any).item;
    expect(restored).toMatchObject({ id: created.id, status: "active", checkpoint: "Export done; verify docs", objective: createBody.objective });
    expect(restored.criteria[0]).toMatchObject({ status: "met", evidence: "ran export test" });
  }, 20_000);

  test("a run lost across a restart is closed as orphaned and the goal waits for the user instead of repeating work", async () => {
    const sessionId = "ses_goal_orphan";
    const { engine, harness, goalPath, call } = await goalEnv(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    expect(engine.prompts).toHaveLength(1);
    await harness.server.stop(true);
    stops.pop();
    // The engine finished the run while the Server was down and its in-memory run record is gone.
    engine.statuses.set(sessionId, { type: "idle" });
    const restarted = await startServer(harness.config) as Served;
    stops.push(() => restarted.stop(true));
    const read = async () => (await (await fetch(`http://127.0.0.1:${restarted.port}/workspace/ws_1/sessions/${sessionId}/goal`, { headers: harness.collaboratorHeaders })).json() as any).item;
    await waitUntil(async () => (await read()).activeRunId === null, 8_000);
    // Startup recovery closes the run the Server no longer knows; the goal waits instead of repeating work.
    const recovered = await read();
    expect(recovered).toMatchObject({ id: created.id, status: "active", execution: "waiting_user" });
    expect(["run_failed", "run_lost"]).toContain(recovered.stopReason);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(engine.prompts).toHaveLength(1);
  }, 20_000);

  test("a provider failure waits for the user; a usage limit waits as usage_limited; manual Continue resumes after the limit resets", async () => {
    const sessionId = "ses_goal_provider";
    const { engine, harness, goalPath, call, endRun } = await goalEnv(sessionId);
    await call("POST", goalPath, createBody);
    await endRun({ progress: false, error: { name: "APIError", data: { message: "You exceeded your current quota, please check your plan and billing details", statusCode: 429 } } });
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.execution === "usage_limited";
    }, 8_000);
    const limited = (await call("GET", goalPath)).body.item;
    expect(limited).toMatchObject({ status: "active", execution: "usage_limited", stopReason: "usage_limited", activeRunId: null });
    await new Promise((resolve) => setTimeout(resolve, 600));
    // Only an explicit Continue (after the external reset) starts the next run.
    expect(engine.prompts).toHaveLength(1);
    engine.statuses.set(sessionId, { type: "idle" });
    const continued = await call("POST", `${goalPath}/${limited.id}/continue`, { expectedVersion: limited.version });
    expect(continued.status).toBe(202);
    expect(continued.body.item).toMatchObject({ execution: "running", stopReason: null, continuationStreak: 0 });
    expect(engine.prompts).toHaveLength(2);
  }, 20_000);

  test("persistent goals recover a clean transient model failure exactly once after backoff", async () => {
    const sessionId = "ses_goal_retry_clean";
    const { engine, harness, goalPath, call } = await goalEnv(sessionId);
    const created = await call("POST", goalPath, { ...createBody, persistent: { minutes: 30, tokenLimit: 100000 } });
    expect(created.body.item.execution).toBe("running");
    const time = Date.now();
    engine.statuses.set(sessionId, { type: "idle" });
    engine.messages.set(sessionId, [
      { info: { id: "user_first", sessionID: sessionId, role: "user", time: { created: time } },
        parts: [{ type: "text", text: "test", metadata: { jugglework_goal: { goalId: created.body.item.id } } }] },
      { info: { id: "msg_failed", parentID: "user_first", sessionID: sessionId, role: "assistant",
        time: { created: time, completed: time }, tokens: { total: 0 }, error: { name: "APIError", data: { statusCode: 503 } } }, parts: [] },
    ]);
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.persistent.retryCount === 1;
    }, 5000);
    const retry = (await call("GET", goalPath)).body.item;
    expect(retry.persistent.wakeAt).toBeGreaterThan(time + 9000);
    expect(engine.prompts).toHaveLength(1);
    await waitUntil(async () => engine.prompts.length >= 2, 14000);
    expect(engine.prompts).toHaveLength(2);
    expect(Date.now()).toBeGreaterThanOrEqual(retry.persistent.wakeAt);
  }, 23000);

  test("an ordinary provider failure is not mistaken for a usage limit", async () => {
    const sessionId = "ses_goal_provider_plain";
    const { engine, harness, goalPath, call, endRun } = await goalEnv(sessionId);
    await call("POST", goalPath, createBody);
    await endRun({ progress: false, error: { name: "APIError", data: { message: "upstream exploded", statusCode: 500 } } });
    await waitUntil(async () => {
      await harness.server.reconcileActiveSessionRuns?.();
      return (await call("GET", goalPath)).body.item.execution === "waiting_user";
    }, 8_000);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await call("GET", goalPath)).body.item).toMatchObject({ execution: "waiting_user", stopReason: "run_failed" });
    expect(engine.prompts).toHaveLength(1);
  }, 15_000);

  test("one logical goal stays one presentation across several continuations: one run per ordinal, tagged requests, no repeated first request", async () => {
    const sessionId = "ses_goal_one_presentation";
    const { engine, goalPath, call, endRun } = await goalEnv(sessionId);
    const created = (await call("POST", goalPath, createBody)).body.item;
    for (let round = 1; round <= 3; round += 1) {
      await endRun();
      await waitUntil(async () => engine.prompts.length === round + 1, 8_000);
      engine.statuses.set(sessionId, { type: "busy" });
    }
    const tags = engine.prompts.map((prompt) => ((prompt.body as { parts: Array<{ metadata: { jugglework_goal: { goalId: string; ordinal: number; trigger: string } } }> }).parts[0]!.metadata.jugglework_goal));
    expect(tags).toEqual([
      { goalId: created.id, ordinal: 1, trigger: "create" },
      { goalId: created.id, ordinal: 2, trigger: "auto" },
      { goalId: created.id, ordinal: 3, trigger: "auto" },
      { goalId: created.id, ordinal: 4, trigger: "auto" },
    ]);
    // Exactly one creation request exists; every later request is tagged as internal continuation.
    expect(tags.filter((tag) => tag.trigger === "create")).toHaveLength(1);
    const runs = (await call("GET", `${goalPath}/${created.id}/runs`)).body.items;
    expect(runs.map((run: { ordinal: number }) => run.ordinal).sort()).toEqual([1, 2, 3, 4]);
    expect(new Set(runs.map((run: { idempotencyKey: string }) => run.idempotencyKey)).size).toBe(4);
  }, 40_000);

  test("an archived session is never continued automatically, and unarchiving lets the goal continue", async () => {
    const sessionId = "ses_goal_archived";
    const { engine, goalPath, call, endRun } = await goalEnv(sessionId);
    await call("POST", goalPath, createBody);
    engine.sessions.set(sessionId, { ...engine.sessions.get(sessionId)!, time: { created: 1, updated: 1, archived: Date.now() } } as never);
    await endRun();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(engine.prompts).toHaveLength(1);
    engine.sessions.set(sessionId, { ...engine.sessions.get(sessionId)!, time: { created: 1, updated: 1, archived: 0 } } as never);
    await waitUntil(() => engine.prompts.length === 2, 6_000);
  }, 20_000);

  test("rollback: the continuation switch off keeps goals readable and editable, and ordinary sessions never see a goal", async () => {
    process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE = "0";
    const sessionId = "ses_goal_rollback";
    const { engine, harness, goalPath, call, endRun } = await goalEnv(sessionId);
    await call("POST", goalPath, createBody);
    await endRun();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(engine.prompts).toHaveLength(1);
    const goal = (await call("GET", goalPath)).body.item;
    const edited = await call("PATCH", `${goalPath}/${goal.id}`, { expectedVersion: goal.version, objective: "Ship CSV export v2" });
    expect(edited.status).toBe(200);
    // An ordinary session has no goal, and an ordinary run carries no goal envelope or tag.
    const ordinary = "ses_ordinary_after_goal";
    engine.sessions.set(ordinary, { id: ordinary, title: "Plain", directory: harness.config.workspaces[0]!.path, time: { created: 1, updated: 1 } });
    expect((await call("GET", `${harness.base}/workspace/ws_1/sessions/${ordinary}/goal`)).body.item).toBeNull();
    const started = await fetch(`${runPath(harness.base, ordinary)}/start`, {
      method: "POST", headers: harness.collaboratorHeaders,
      body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: "plain_run", prompt: { parts: [{ type: "text", text: "Just a task" }] } }),
    });
    expect(started.status).toBe(202);
    const plain = engine.prompts.at(-1)!.body as { system?: string; parts: Array<{ metadata?: unknown }> };
    expect(plain.system).toBeUndefined();
    expect(plain.parts[0]!.metadata).toBeUndefined();
  }, 15_000);
});

async function waitForIdle(call: (method: string, path: string) => Promise<{ body: any }>, goalPath: string) {
  let item: any;
  await waitUntil(async () => { item = (await call("GET", goalPath)).body.item; return item.activeRunId === null; }, 3_000);
  return item;
}
