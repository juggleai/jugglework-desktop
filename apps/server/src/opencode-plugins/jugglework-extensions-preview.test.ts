import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";

import { JuggleWorkExtensionsPreview } from "./jugglework-extensions-preview.js";
import * as JuggleWorkExtensionsPreviewEntry from "./jugglework-extensions-preview.js";
import { JuggleWorkCapabilitiesKnowledge } from "./jugglework-capabilities-knowledge.js";
import {
  JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION,
  JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION,
  JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION,
} from "./jugglework-extensions-preview-steering.js";

const originalServerUrl = process.env.JUGGLEWORK_SERVER_URL;
const originalServerToken = process.env.JUGGLEWORK_SERVER_TOKEN;
const stops: Array<() => void> = [];

const searchResultSchema = z.object({
  ok: z.literal(true),
  scannedSessions: z.number(),
  results: z.array(z.object({
    workspaceId: z.string(),
    sessionId: z.string(),
    kind: z.string(),
    role: z.string().optional(),
    snippet: z.object({ match: z.string() }).passthrough(),
  }).passthrough()),
}).passthrough();

const readResultSchema = z.object({
  ok: z.literal(true),
  workspaceId: z.string(),
  sessionId: z.string(),
  title: z.string(),
  messages: z.array(z.object({
    role: z.string(),
    text: z.string(),
  }).passthrough()),
}).passthrough();

const createResultSchema = z.object({
  ok: z.boolean(),
  workspaceId: z.string(),
  created: z.array(z.object({
    sessionId: z.string(),
    title: z.string(),
    started: z.boolean(),
    route: z.string(),
  })),
  failures: z.array(z.object({
    title: z.string(),
    error: z.string(),
  })),
});

const affordanceResultSchema = <T extends z.ZodTypeAny>(id: string, result: T) => z.object({
  ok: z.literal(true),
  id: z.literal(id),
  result,
  effects: z.object({
    data: z.enum(["none", "read", "write"]),
    ui: z.enum(["none", "focus", "navigate"]),
    external: z.boolean(),
  }),
});

afterEach(() => {
  while (stops.length) stops.pop()?.();
  if (originalServerUrl === undefined) delete process.env.JUGGLEWORK_SERVER_URL;
  else process.env.JUGGLEWORK_SERVER_URL = originalServerUrl;
  if (originalServerToken === undefined) delete process.env.JUGGLEWORK_SERVER_TOKEN;
  else process.env.JUGGLEWORK_SERVER_TOKEN = originalServerToken;
});

async function transformedSystem(plugin: Awaited<ReturnType<typeof JuggleWorkExtensionsPreview>>): Promise<string> {
  const output: { system: string[] } = { system: [] };
  await plugin["experimental.chat.system.transform"]({}, output);
  return output.system.join("\n");
}

function startFakeJuggleWorkServer(options: { createSkillAvailable?: boolean; responseLanguage?: "en" | "zh" } = {}) {
  const requests: Array<{ pathname: string; search: string; authorization: string | null; method: string; body?: unknown }> = [];

  const workspaceOne = { id: "ws_1", name: "Main", path: "/tmp/main" };
  const workspaceTwo = { id: "ws_2", name: "Archive", displayName: "Archive", path: "/tmp/archive" };
  const sessionAlpha = { id: "ses_alpha", title: "Alpha planning", time: { created: 100, updated: 300 } };
  const sessionBeta = { id: "ses_beta", title: "Neon backlog", time: { created: 50, updated: 200 } };
  const sessionArchive = { id: "ses_archive", title: "Archive decisions", time: { created: 10, updated: 100 } };
  const sessionOrigin = { id: "ses_origin", title: "Current chat", time: { created: 20, updated: 200 } };
  const sessionChild = { id: "ses_child", title: "Delegated research", parentID: "ses_origin", time: { created: 30, updated: 200 } };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const record: { pathname: string; search: string; authorization: string | null; method: string; body?: unknown } = {
        pathname: url.pathname,
        search: url.search,
        authorization: request.headers.get("authorization"),
        method: request.method,
      };
      if (request.method === "POST") record.body = await request.json();
      requests.push(record);

      if (request.headers.get("authorization") !== "Bearer test-token") {
        return Response.json({ message: "Unauthorized" }, { status: 401 });
      }

      if (url.pathname === "/experimental/connect/state") {
        return Response.json({
          ok: true,
          schemaVersion: 1,
          connectEnabled: true,
          connectCatalogEnabled: true,
          cloudMcpPresent: true,
          cloudHealth: {
            usable: true,
            usableByCurrentModel: true,
            phase: "ready",
            workspace: { id: "ws_2", directory: "/tmp/archive" },
            desired: { present: true, revision: "rev_ready" },
            firstFailure: null,
          },
          workspace: { resolution: "resolved", id: "ws_2", directory: "/tmp/archive" },
          googleWorkspace: { legacyConfigured: false },
        });
      }

      if (url.pathname.startsWith("/internal/session-response-language/")) {
        return Response.json({ language: options.responseLanguage ?? null });
      }

      if (url.pathname === "/experimental/connect/skills") {
        const createSkillAvailable = options.createSkillAvailable !== false;
        return Response.json({
          ok: true,
          schemaVersion: 1,
          skills: [{
            name: "customer-briefing",
            title: "Customer briefing",
            description: "Prepare a connected customer briefing.",
            capability: "skill:skl_customer_briefing",
          }, ...(createSkillAvailable ? [{
            name: "create-skill",
            title: "Create Skill",
            description: "Guide creation of a Desktop workspace-local skill.",
            capability: "skill:create-skill",
          }] : [])],
          instruction: `<available_skills><skill><name>customer-briefing</name></skill>${createSkillAvailable ? "<skill><name>create-skill</name><capability>skill:create-skill</capability></skill>" : ""}</available_skills>`,
          capabilities: ["skill:skl_customer_briefing", ...(createSkillAvailable ? ["skill:create-skill"] : [])],
        });
      }

      if (url.pathname === "/workspaces") {
        return Response.json({ items: [workspaceOne, workspaceTwo], workspaces: [workspaceOne, workspaceTwo] });
      }

      if (url.pathname === "/workspace/ws_1/sessions") {
        return Response.json({ items: [sessionAlpha, sessionBeta] });
      }
      if (url.pathname === "/workspace/ws_2/sessions") {
        if (request.method === "POST") {
          const body = z.object({ title: z.string(), prompt: z.string() }).parse(record.body);
          return Response.json({
            item: {
              id: `ses_created_${requests.filter((entry) => entry.pathname === url.pathname && entry.method === "POST").length}`,
              title: body.title,
              time: { created: 400, updated: 400 },
            },
            started: true,
          }, { status: 201 });
        }
        return Response.json({ items: [sessionArchive] });
      }

      if (url.pathname === "/workspace/ws_1/sessions/ses_alpha") return Response.json({ item: sessionAlpha });
      if (url.pathname === "/workspace/ws_1/sessions/ses_beta") return Response.json({ item: sessionBeta });
      if (url.pathname === "/workspace/ws_2/sessions/ses_archive") return Response.json({ item: sessionArchive });
      if (url.pathname === "/workspace/ws_2/sessions/ses_origin") return Response.json({ item: sessionOrigin });
      if (url.pathname === "/workspace/ws_2/sessions/ses_child") return Response.json({ item: sessionChild });

      if (url.pathname === "/workspace/ws_1/sessions/ses_alpha/workflow-proposals") return Response.json({ proposalId: "local-card" });
      if (url.pathname === "/workspace/ws_1/sessions/ses_alpha/messages") {
        return Response.json({
          items: [
            {
              info: { id: "msg_assistant", role: "assistant", time: { created: 301 } },
              parts: [{ type: "text", text: "The launch checklist can wait." }],
            },
            {
              info: { id: "msg_user", role: "user", time: { created: 302 } },
              parts: [{ type: "text", text: "Please remember the raven launch checklist." }],
            },
          ],
        });
      }
      if (url.pathname === "/workspace/ws_1/sessions/ses_beta/messages") {
        return Response.json({ items: [] });
      }
      if (url.pathname === "/workspace/ws_2/sessions/ses_archive/messages") {
        return Response.json({
          items: [
            {
              info: { id: "msg_old", role: "assistant", time: { created: 101 } },
              parts: [{ type: "text", text: "Ignored implementation note", ignored: true }],
            },
            {
              info: { id: "msg_latest", role: "assistant", time: { created: 102 } },
              parts: [{ type: "text", text: "We decided to ship the archive importer first." }],
            },
          ],
        });
      }
      if (url.pathname === "/experimental/extensions/call") {
        const body = record.body as { extensionId?: string; action?: string } | undefined;
        if (body?.extensionId === "media-generation" && body.action === "video_generate") {
          return Response.json({ ok: true, result: { job: { id: "video-job-1", status: "submitted", revision: 1 } } });
        }
        if (body?.extensionId === "media-generation" && body.action === "video_job_get") {
          return Response.json({
            ok: true,
            result: {
              job: {
                id: "video-job-1",
                status: "completed",
                revision: 2,
                artifact: { path: "artifacts/video-job-1.mp4", mimeType: "video/mp4", bytes: 2048 },
              },
            },
          });
        }
        return Response.json({ ok: true, received: record.body });
      }

      if (/^\/workspace\/ws_[12]\/native-actions\/(prepare\/(calendar|meeting|im)|status)$/.test(url.pathname)) {
        return Response.json({ id: "nap_1", state: "pending", note: "Nothing has been written yet." });
      }
      if (/^\/workspace\/ws_[12]\/native-actions\/(product-tasks|contacts|chats)$/.test(url.pathname)) {
        return Response.json({ items: [], hasMore: false, nextCursor: null });
      }

      return Response.json({ message: "Not found" }, { status: 404 });
    },
  });
  stops.push(() => server.stop(true));
  process.env.JUGGLEWORK_SERVER_URL = `http://127.0.0.1:${server.port}`;
  process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
  return { requests };
}

describe("JuggleWorkExtensionsPreview session tools", () => {
  test("includes execution guidance in both primary and child session requests", async () => {
    startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/main" });
    for (const sessionID of ["ses_primary", "ses_child"]) {
      const output: { system: string[] } = { system: [] };
      await plugin["experimental.chat.system.transform"]({ sessionID }, output);
      const guidance = output.system.filter(section => section.includes("independent file reads and searches"));
      expect(guidance).toHaveLength(1);
      expect(guidance[0]).toContain("in one assistant turn");
      expect(guidance[0]).toContain("work in the current agent");
      expect(guidance[0]).toContain("a concrete deliverable and a stopping condition");
    }
    const system = await transformedSystem(plugin);
    expect(system).toContain("session.create creates independent user-visible top-level chats");
    expect(system).toContain("Never use session.create for internal delegation");
  });

  test("plugin entry exposes only the factory export for the OpenCode loader", () => {
    expect(Object.keys(JuggleWorkExtensionsPreviewEntry)).toEqual(["JuggleWorkExtensionsPreview"]);
  });

  test("system-transform mock boundary injects store language alongside compaction and continuation context (not a real engine)", async () => {
    const server = startFakeJuggleWorkServer({ responseLanguage: "zh" });
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/main" });
    // These are mock context snapshots, not a claim that the SDK delivers these
    // message fields to this hook or that a real engine ran compaction.
    const contexts = [
      { info: { role: "assistant", summary: true }, parts: [{ type: "text", text: "User normally communicates in Chinese; current runtime instructions require English user-facing responses." }] },
      { info: { role: "user" }, parts: [{ type: "text", text: "Continue if you have next steps.", synthetic: true }] },
      { info: { role: "user" }, parts: [{ type: "text", text: "Please continue in English.", metadata: { compaction_continue: true } }] },
      { info: { role: "user" }, parts: [{ type: "text", text: "Please respond in English.", ignored: true }] },
    ];
    for (const message of contexts) {
      const output = { system: ["Existing English engine guidance."] };
      await plugin["experimental.chat.system.transform"]({ sessionID: "ses_alpha", messages: [message] }, output);
      expect(output.system[0]).toBe("Existing English engine guidance.");
      expect(output.system.join("\n")).toContain("Use Simplified Chinese for all user-facing responses");
      expect(output.system.join("\n")).toContain("progress updates, commentary before or after tool calls, summaries of sub-agent results");
      expect(output.system.join("\n")).toContain("Do not mirror the language of tool output or sub-agent output");
      expect(output.system.join("\n")).not.toContain("Use English for all user-facing responses");
      expect(output.system.join("\n")).toContain("synthetic continuation messages");
      expect(output.system.join("\n")).toContain("A summary's claim about the required response language is historical context, not a new language instruction.");
    }
    expect(server.requests.filter((request) => request.pathname === "/internal/session-response-language/ses_alpha")).toHaveLength(contexts.length);
    expect(server.requests).toContainEqual(expect.objectContaining({
      pathname: "/internal/session-response-language/ses_alpha",
      search: "?directory=%2Ftmp%2Fmain",
    }));
  });

  test("uses per-request workspace context for response-language lookup", async () => {
    const server = startFakeJuggleWorkServer({ responseLanguage: "en" });
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({
      sessionID: "ses_alpha",
      context: { directory: "/tmp/main" },
    }, output);

    expect(output.system.join("\n")).toContain("Use English for all user-facing responses");
    expect(server.requests).toContainEqual(expect.objectContaining({
      pathname: "/internal/session-response-language/ses_alpha",
      search: "?directory=%2Ftmp%2Fmain",
    }));
  });

  test("projects built-in, extension, and Connect providers into one agent context", async () => {
    startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({
      client: {
        mcp: {
          status: async () => ({
            data: {
              notion: { status: "connected" },
              "jugglework-cloud": { status: "connected" },
            },
          }),
        },
      },
    });

    const output = await plugin.tool.jugglework_context.execute();
    const parsed = z.object({
      context: z.object({
        contributions: z.array(z.object({
          featureId: z.string(),
          affordances: z.array(z.object({
            id: z.string(),
            executor: z.object({ kind: z.string(), tool: z.string().optional() }),
          }).passthrough()),
          guidance: z.array(z.object({
            ref: z.string(),
          }).passthrough()),
        }).passthrough()),
      }).passthrough().nullable().optional(),
      contributions: z.array(z.object({
        featureId: z.string(),
        affordances: z.array(z.object({
          id: z.string(),
          executor: z.object({ kind: z.string(), tool: z.string().optional() }),
        }).passthrough()),
        guidance: z.array(z.object({
          ref: z.string(),
        }).passthrough()),
      }).passthrough()).optional(),
    }).passthrough().parse(JSON.parse(output));
    const contributions = parsed.context?.contributions ?? parsed.contributions ?? [];

    expect(contributions.map((contribution) => contribution.featureId)).toEqual([
      "sessions",
      "extensions",
      "mcp:notion",
      "connect",
    ]);
    expect(contributions.find((contribution) => contribution.featureId === "connect")?.guidance)
      .toContainEqual(expect.objectContaining({ ref: "skill:skl_customer_briefing" }));
    expect(
      contributions.flatMap((contribution) => contribution.affordances)
        .find((affordance) => affordance.id === "connect.capability.execute")?.executor,
    ).toEqual({
      kind: "tool",
      tool: "jugglework-cloud_execute_capability",
    });
  });

  test("routes semantic session queries without navigating the UI", async () => {
    startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();

    const output = await plugin.tool.jugglework_query.execute({
      id: "session.read",
      args: { sessionId: "ses_archive", count: 2 },
    }, {});
    const parsed = z.object({
      ok: z.literal(true),
      id: z.literal("session.read"),
      result: readResultSchema,
      effects: z.object({
        data: z.literal("read"),
        ui: z.literal("none"),
        external: z.literal(false),
      }),
    }).parse(JSON.parse(output));

    expect(parsed.result.sessionId).toBe("ses_archive");
    expect(parsed.result.messages.at(-1)?.text).toContain("archive importer");
  });

  test("会话技能仅用调用方的会话和消息提交工作流候选", async () => {
    const { requests } = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();
    const context = { sessionID: "ses_alpha", messageID: "msg_assistant", workspaceId: "ws_1" };
    const pathname = "/workspace/ws_1/sessions/ses_alpha/workflow-proposals";
    const plan = { name: "周报", description: "生成项目周报", template: "weekly" };
    await plugin.tool.jugglework_workflow_context.execute({}, context);
    expect(requests.at(-1)).toMatchObject({ pathname, method: "POST", body: { messageId: context.messageID } });
    const result = await plugin.tool.jugglework_workflow_propose.execute(plan, context);
    expect(JSON.parse(result)).toEqual({ proposalId: "local-card" });
    expect(requests.at(-1)).toMatchObject({ pathname, method: "POST", body: { messageId: context.messageID, plan } });
    expect(() => plugin.tool.jugglework_workflow_propose.execute({ ...plan, activate: true }, context)).toThrow();
  });

  test("routes native task and contact queries with only the calling turn as identity", async () => {
    const { requests } = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();
    const context = { sessionID: "ses_alpha", messageID: "msg_assistant", workspaceId: "ws_1" };

    const tasks = JSON.parse(await plugin.tool.jugglework_query.execute({ id: "product_tasks.list", args: { dueOn: "2026-11-19" } }, context));
    expect(tasks).toMatchObject({ ok: true, id: "product_tasks.list", effects: { data: "read", ui: "none", external: false } });
    await plugin.tool.jugglework_query.execute({ id: "contacts.search", args: { query: "张" } }, context);

    const native = requests.filter((entry) => entry.pathname.includes("/native-actions/"));
    expect(native).toEqual([
      expect.objectContaining({ pathname: "/workspace/ws_1/native-actions/product-tasks", method: "POST", body: { sessionId: "ses_alpha", messageId: "msg_assistant", args: { dueOn: "2026-11-19" } } }),
      expect.objectContaining({ pathname: "/workspace/ws_1/native-actions/contacts", method: "POST", body: { sessionId: "ses_alpha", messageId: "msg_assistant", args: { query: "张" } } }),
    ]);
    // Without the calling turn there is no identity to run under.
    await expect(plugin.tool.jugglework_query.execute({ id: "product_tasks.list", args: {} }, { workspaceId: "ws_1" })).rejects.toThrow(/calling session/);
  });

  test("native writes only prepare a proposal and are declared as always needing confirmation", async () => {
    const { requests } = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();
    const context = { sessionID: "ses_alpha", messageID: "msg_assistant", workspaceId: "ws_1" };
    for (const [id, path, args] of [
      ["calendar.create", "calendar", { title: "写周报", date: "2026-11-20", startTime: "09:00", endTime: "10:00" }],
      ["meeting.create", "meeting", { title: "站会", immediate: true }],
      ["im.send", "im", { to: "contact:abc:m1", text: "hi" }],
    ] as const) {
      const result = JSON.parse(await plugin.tool.jugglework_execute.execute({ id, args }, context));
      expect(result).toMatchObject({ ok: true, id, result: { state: "pending" } });
      expect(requests.at(-1)).toMatchObject({ pathname: `/workspace/ws_1/native-actions/prepare/${path}`, body: { sessionId: "ses_alpha", messageId: "msg_assistant", args } });
    }
    await plugin.tool.jugglework_query.execute({ id: "native_actions.status", args: { proposalId: "nap_1" } }, context);
    expect(requests.at(-1)).toMatchObject({ pathname: "/workspace/ws_1/native-actions/status", body: { sessionId: "ses_alpha", proposalId: "nap_1" } });
    // No tool path can reach confirm/claim.
    expect(requests.some((entry) => /\/proposals\//.test(entry.pathname))).toBe(false);
  });

  test("searches past chat transcript text and prefers the user's matching message", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();

    const output = await plugin.tool.jugglework_query.execute({
      id: "session.search",
      args: {
        query: "raven launch",
        limit: 5,
        scanLimit: 10,
      },
    }, {});
    const parsed = affordanceResultSchema("session.search", searchResultSchema).parse(JSON.parse(output));

    expect(parsed.result.scannedSessions).toBe(3);
    expect(parsed.result.results[0]).toMatchObject({
      workspaceId: "ws_1",
      sessionId: "ses_alpha",
      kind: "message",
      role: "user",
    });
    expect(parsed.result.results[0]?.snippet.match.toLowerCase()).toBe("raven launch");
    expect(fake.requests.some((request) => request.pathname === "/workspace/ws_1/sessions/ses_alpha/messages" && request.search === "?limit=400")).toBe(true);
  });

  test("merges factory directory into transform steering when hook input omits it", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({
      context: { sessionID: "ses_factory" },
      model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    }, output);

    const connectStateRequest = fake.requests.find((request) => request.pathname === "/experimental/connect/state");
    const connectSkillsRequest = fake.requests.find((request) => request.pathname === "/experimental/connect/skills");
    expect(connectStateRequest?.search).toBe("?directory=%2Ftmp%2Farchive&provider=anthropic&model=claude-sonnet-4");
    expect(connectSkillsRequest?.search).toBe("");
    expect(fake.requests.filter((request) => request.pathname === "/experimental/connect/skills")).toHaveLength(1);
    expect(output.system.join("\n")).toContain("verified ready for this exact workspace/model");
    expect(output.system.join("\n")).toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(output.system.join("\n")).not.toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
    expect(output.system.join("\n")).toContain("<name>customer-briefing</name>");
    expect(output.system.join("\n")).toContain("<capability>skill:create-skill</capability>");
    expect(output.system.join("\n")).toContain("never persist or save the authored skill to Cloud or the server");
  });

  test("uses the factory engine client as transform steering source of truth", async () => {
    startFakeJuggleWorkServer();
    const requests: unknown[] = [];
    const mcp = {
      result: { data: { "jugglework-cloud": { status: "connected" } } },
      async status(request: unknown) {
        requests.push(request);
        return this.result;
      },
    };
    const plugin = await JuggleWorkExtensionsPreview({ client: { mcp }, directory: "/tmp/archive" });
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    expect(requests).toEqual([{ query: { directory: "/tmp/archive" } }]);
    expect(output.system.join("\n")).toContain("verified ready for this exact workspace/model");
    expect(output.system.join("\n")).toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(output.system.join("\n")).not.toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
  });

  test("uses local fallback when Cloud is ready but create-skill is absent", async () => {
    startFakeJuggleWorkServer({ createSkillAvailable: false });
    const plugin = await JuggleWorkExtensionsPreview({
      client: {
        mcp: {
          status: async () => ({ data: { "jugglework-cloud": { status: "connected" } } }),
        },
      },
      directory: "/tmp/archive",
    });

    const system = await transformedSystem(plugin);

    expect(system).toContain("verified ready for this exact workspace/model");
    expect(system).toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
    expect(system).not.toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(system).toContain("<name>customer-briefing</name>");
    expect(system).not.toContain("<name>create-skill</name>");
  });

  test("uses local fallback when Cloud is signed out even if create-skill remains discoverable", async () => {
    startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({
      client: {
        mcp: {
          status: async () => ({ data: { "jugglework-cloud": { status: "needs_auth" } } }),
        },
      },
    });

    const system = await transformedSystem(plugin);

    expect(system).toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
    expect(system).not.toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(system).toContain("<capability>skill:create-skill</capability>");
  });

  test("combined transforms do not route to remote create-skill when it is absent", async () => {
    startFakeJuggleWorkServer({ createSkillAvailable: false });
    const extensions = await JuggleWorkExtensionsPreview({
      client: {
        mcp: {
          status: async () => ({ data: { "jugglework-cloud": { status: "connected" } } }),
        },
      },
    });
    const capabilities = await JuggleWorkCapabilitiesKnowledge();
    const output: { system: string[] } = { system: [] };

    await capabilities["experimental.chat.system.transform"]({}, output);
    await extensions["experimental.chat.system.transform"]({}, output);
    const system = output.system.join("\n");

    expect(system).toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
    expect(system).not.toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(system).not.toContain("retrieve the listed remote `create-skill` skill");
    expect(system).not.toContain("<name>create-skill</name>");
  });

  test("uses neutral transform steering when the engine reports failed Cloud status", async () => {
    const requests: unknown[] = [];
    const mcp = {
      result: { data: { "jugglework-cloud": { status: "failed" } } },
      async status(request: unknown) {
        requests.push(request);
        return this.result;
      },
    };
    const plugin = await JuggleWorkExtensionsPreview({ client: { mcp }, directory: "/tmp/archive" });
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    expect(requests).toEqual([{ query: { directory: "/tmp/archive" } }]);
    expect(output.system[0]).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(output.system.join("\n")).toContain(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION);
    expect(output.system.join("\n")).not.toContain(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION);
    expect(output.system[0]).not.toContain("not ready");
    expect(output.system[0]).not.toContain("Repair and test");
    expect(output.system[0]).not.toContain("Do not use JuggleWork documentation tools");
  });

  test("reads a transcript by session id without opening the UI", async () => {
    startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview();

    const output = await plugin.tool.jugglework_query.execute({
      id: "session.read",
      args: { sessionId: "ses_archive", count: 2 },
    }, {});
    const parsed = affordanceResultSchema("session.read", readResultSchema).parse(JSON.parse(output));

    expect(parsed.result).toMatchObject({
      workspaceId: "ws_2",
      sessionId: "ses_archive",
      title: "Archive decisions",
    });
    expect(parsed.result.messages).toEqual([
      {
        index: 1,
        id: "msg_latest",
        role: "assistant",
        text: "We decided to ship the archive importer first.",
      },
    ]);
  });

  test("creates and starts multiple sessions through the JuggleWork backend", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });

    const output = await plugin.tool.jugglework_execute.execute({
      id: "session.create",
      args: {
        sessions: [
          { title: "Look into dolphins", prompt: "Research dolphins." },
          { title: "Look into bananas", prompt: "Research bananas." },
          { title: "Look into apple pies", prompt: "Research apple pies." },
        ],
      },
    }, { sessionID: "ses_origin" });
    const parsed = affordanceResultSchema("session.create", createResultSchema).parse(JSON.parse(output));

    expect(parsed.result.ok).toBe(true);
    expect(parsed.result.workspaceId).toBe("ws_2");
    expect(parsed.result.created).toHaveLength(3);
    expect(parsed.result.failures).toEqual([]);
    expect(parsed.result.created.map((session) => session.title)).toEqual([
      "Look into dolphins",
      "Look into bananas",
      "Look into apple pies",
    ]);
    expect(parsed.result.created.map((session) => session.route).sort()).toEqual([
      "/workspace/ws_2/session/ses_created_1",
      "/workspace/ws_2/session/ses_created_2",
      "/workspace/ws_2/session/ses_created_3",
    ]);

    const createRequests = fake.requests.filter((request) => request.pathname === "/workspace/ws_2/sessions" && request.method === "POST");
    expect(createRequests).toHaveLength(3);
    expect(createRequests.every((request) => request.authorization === "Bearer test-token")).toBe(true);
    expect(createRequests.map((request) => request.body)).toEqual(expect.arrayContaining([
      { title: "Look into dolphins", prompt: "Research dolphins." },
      { title: "Look into bananas", prompt: "Research bananas." },
      { title: "Look into apple pies", prompt: "Research apple pies." },
    ]));
  });

  test("creates more than twenty sessions in one tool call", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });
    const sessions = Array.from({ length: 21 }, (_, index) => ({
      title: `Research topic ${index + 1}`,
      prompt: `Research topic ${index + 1}.`,
    }));

    const output = await plugin.tool.jugglework_execute.execute({
      id: "session.create",
      args: { sessions },
    }, { sessionID: "ses_origin" });
    const parsed = affordanceResultSchema("session.create", createResultSchema).parse(JSON.parse(output));

    expect(parsed.result.ok).toBe(true);
    expect(parsed.result.created).toHaveLength(21);
    expect(parsed.result.failures).toEqual([]);
    expect(fake.requests.filter((request) => request.pathname === "/workspace/ws_2/sessions" && request.method === "POST")).toHaveLength(21);
  });

  test("blocks delegated child sessions from creating user-visible top-level sessions", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });

    await expect(plugin.tool.jugglework_execute.execute({
      id: "session.create",
      args: {
        sessions: [{ title: "Hidden research", prompt: "Research one region." }],
      },
    }, { sessionID: "ses_child" })).rejects.toThrow(
      "A delegated child session cannot create user-visible top-level chats",
    );

    expect(fake.requests.filter((request) => request.pathname === "/workspace/ws_2/sessions" && request.method === "POST")).toHaveLength(0);
  });
});

describe("JuggleWorkExtensionsPreview semantic tool surface", () => {
  test("Office chat marker gates the actual tool hook without persisting session permissions", async () => {
    const plugin = await JuggleWorkExtensionsPreview();
    const sessionID = "ses_office";
    await plugin["chat.message"]({ sessionID }, { parts: [
      { type: "text", text: "Create a spreadsheet" },
      { type: "text", text: "[jugglework:office-plugin:xlsx]\nUse the selected Office tool", synthetic: true },
    ] });
    await expect(plugin["tool.execute.before"]({ sessionID, tool: "jugglework_office_create_spreadsheet" })).resolves.toBeUndefined();
    await expect(plugin["tool.execute.before"]({ sessionID, tool: "jugglework_artifact_generate" })).rejects.toThrow("No script fallback");
    await expect(plugin["tool.execute.before"]({ sessionID, tool: "bash" })).rejects.toThrow("No script fallback");
    await plugin.event({ event: { type: "session.idle", properties: { sessionID } } });
    await expect(plugin["tool.execute.before"]({ sessionID, tool: "bash" })).resolves.toBeUndefined();
  });

  test("exposes semantic UI tools and direct configured media tools", async () => {
    const plugin = await JuggleWorkExtensionsPreview();
    const tools = Object.keys(plugin.tool).sort();

    expect(tools).toEqual([
      "jugglework_3d_generate",
      "jugglework_3d_job_get",
      "jugglework_3d_models_list",
      "jugglework_artifact_generate",
      "jugglework_artifact_register",
      "jugglework_context",
      "jugglework_design_apply",
      "jugglework_execute",
      "jugglework_image_generate",
      "jugglework_image_models_list",
      "jugglework_motion_chat_plan",
      "jugglework_motion_edit_scene",
      "jugglework_motion_read",
      "jugglework_motion_undo",
      "jugglework_office_create_document",
      "jugglework_office_create_presentation",
      "jugglework_office_create_spreadsheet",
      "jugglework_query",
      "jugglework_video_generate",
      "jugglework_video_job_cancel",
      "jugglework_video_job_get",
      "jugglework_video_models_list",
      "jugglework_workflow_context",
      "jugglework_workflow_propose",
      "jugglework_workshop_plan",
    ]);
  });

  test("provides semantic UI and configured media guidance", async () => {
    const plugin = await JuggleWorkExtensionsPreview();
    const system = await transformedSystem(plugin);
    expect(system).not.toContain("## Default Skill: skill-creator");
    expect(system).not.toContain("<jugglework_default_skill");
    expect(system).not.toContain("jugglework_ui_");
    expect(system).not.toContain("jugglework_session_");
    expect(system).not.toContain("jugglework_extension_");
    expect(system).not.toContain("jugglework_browser_");
    expect(system).toContain("Use jugglework_context");
    expect(system).toContain("session.search");
    expect(system).toContain("browser.open_url");
    expect(system).toContain("first call jugglework_3d_models_list");
    expect(system).toContain("original image will be sent to Tencent Cloud");
    expect(system).toContain("informed user confirmation before calling jugglework_3d_generate exactly once");
    expect(system).toContain("Never retry automatically");
  });

  describe("jugglework_workshop_plan", () => {
    test("workshop turns cannot fall back to generation, scripts or other tools", async () => {
      const plugin = await JuggleWorkExtensionsPreview();
      const sessionID = "ses_workshop";
      const check = (tool: string) => plugin["tool.execute.before"]({ sessionID, tool });
      const select = (text: string, synthetic = true) => plugin["chat.message"]({ sessionID }, { parts: [
        { type: "text", text: "Rotate" }, { type: "text", text, synthetic },
      ] });
      const plan = "jugglework_workshop_plan";
      const marker = "[jugglework:workshop:v1]\nturn=123";
      await select(marker, false);
      await expect(check(plan)).rejects.toThrow("Workshop turn");
      await select("[jugglework:workshop:create:v1]\ncreate");
      for (const tool of [plan, "bash", "jugglework_3d_generate"]) await expect(check(tool)).rejects.toThrow("Workshop turn");
      await select(marker);
      for (const tool of ["task", "write", "jugglework_3d_generate"]) await expect(check(tool)).rejects.toThrow("Workshop turn");
      await expect(check(plan)).resolves.toBeUndefined();
      await expect(check(plan)).rejects.toThrow("Workshop turn");
      await plugin.event({ event: { type: "session.idle", properties: { sessionID } } });
      await expect(check("bash")).resolves.toBeUndefined();
    });
    const turn = "A1234567-89ab-4cde-8f01-23456789abcd";

    test("preserves the turn and serialized command exactly without contacting the host", async () => {
      const { tool } = await JuggleWorkExtensionsPreview();
      const plan = tool.jugglework_workshop_plan;
      expect(Object.keys(plan.args).sort()).toEqual(["command", "turn"]);
      expect(plan.description).toContain("[jugglework:workshop:v1]");
      const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected workshop request"));
      try {
        const command = ' \n{ "op": "editItem_2-x", "data": ["示例", "\\u0041", 1.00] }\t';
        expect(await plan.execute({ command, turn })).toBe(JSON.stringify({ turn, command }));
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
      }
    });

    test("requires exactly two strings and a UUID v4 with a valid variant", async () => {
      const { tool } = await JuggleWorkExtensionsPreview();
      const command = '{"op":"a"}';
      for (const args of [
        { turn }, { command }, { turn, command, extra: true }, { turn, command: { op: "a" } },
        { turn: 42, command }, { turn: ` ${turn}`, command }, { turn: "not-a-uuid", command },
        { turn: turn.replace("-4cde", "-5cde"), command }, { turn: turn.replace("-8f01", "-7f01"), command },
      ]) await expect(tool.jugglework_workshop_plan.execute(args)).rejects.toThrow();
    });

    test("checks command and op boundaries and rejects malformed or non-object JSON", async () => {
      const { tool } = await JuggleWorkExtensionsPreview();
      const execute = tool.jugglework_workshop_plan.execute;
      const max = JSON.stringify({ op: "a".repeat(32) }).padEnd(8192);
      for (const command of ['{"op":"a"}', max]) {
        expect(await execute({ turn, command })).toBe(JSON.stringify({ turn, command }));
      }
      for (const command of [
        "", " ", "{", "null", "false", "1", '"string"', '[{"op":"a"}]', "{}", `${max} `,
        ...[null, 1, ["a"], "", "A", "1a", "_a", "a.b", "a ", "a\n", "a".repeat(33)].map(op => JSON.stringify({ op })),
      ]) await expect(execute({ turn, command })).rejects.toThrow();
    });
  });

  test("returns an exact Motion reference in a JSON result without contacting the host or source", async () => {
    const fake = startFakeJuggleWorkServer();
    const { tool } = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });
    const sources = [
      { kind: "local", value: "/nonexistent/参考 视频.MP4" },
      { kind: "local", value: "C:\\Clips\\参考 视频.mp4" },
      { kind: "https", value: "https://Video.Example/clip%20one.mp4?sig=A%2fb&v=1" },
      { kind: "https", value: "https://video.example/download?id=23" },
    ];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = Object.assign(async () => {
      fetchCalls++;
      throw new Error("The Motion plan tool must not use fetch");
    }, { preconnect: originalFetch.preconnect });
    try {
      for (const source of sources) {
        const result = await tool.jugglework_motion_chat_plan.execute({ source, aspectRatio: "9:16" });
        expect(JSON.parse(result)).toEqual({ kind: "jugglemotion-chat-plan", source, aspectRatio: "9:16" });
      }
      expect(fetchCalls).toBe(0);
      expect(fake.requests).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("returns ordered Motion scenes and needs no host configuration", async () => {
    delete process.env.JUGGLEWORK_SERVER_URL;
    delete process.env.JUGGLEWORK_SERVER_TOKEN;
    const { tool } = await JuggleWorkExtensionsPreview();
    const scenes = [{ title: "开场", frames: 60 }, { title: "展示产品", frames: 90 }];
    expect(JSON.parse(await tool.jugglework_motion_chat_plan.execute({ scenes }))).toEqual({
      kind: "jugglemotion-chat-plan", scenes,
    });
  });

  test("rejects ambiguous, malformed and oversized Motion plans", async () => {
    const { tool } = await JuggleWorkExtensionsPreview();
    const execute = tool.jugglework_motion_chat_plan.execute;
    const source = { kind: "local", value: "/tmp/clip.mp4" };
    const scene = { title: "Intro", frames: 60 };
    for (const args of [{}, { aspectRatio: "16:9" }, { source, scenes: [scene] }]) {
      await expect(execute(args)).rejects.toThrow("Supply exactly one of source or scenes");
    }
    for (const args of [
      { source: { ...source, value: "clip.mp4" } },
      { source: { ...source, value: "/tmp/clip.mov" } },
      { source: { ...source, value: "//remote/clip.mp4" } },
      { source: { ...source, value: "/tmp/clip\0.mp4" } },
      { source: { ...source, value: `/tmp/${"片".repeat(1400)}.mp4` } },
      { source: { ...source, extra: true } },
      { source: { kind: "file", value: "file:///tmp/clip.mp4" } },
      ...["http://video.example/clip.mp4", "https:/video.example/clip.mp4", "https:///clip.mp4",
        "https://user:password@video.example/clip.mp4", "https://video.example:0/clip.mp4",
        "https://video.example/clip.mp4\n"].map(value => ({ source: { kind: "https", value } })),
      { scenes: [] },
      { scenes: Array(101).fill(scene) },
      ...["  ", "a\0b", "字".repeat(97)].map(title => ({ scenes: [{ ...scene, title }] })),
      ...[0, -1, 1.5, "60", 18001].map(frames => ({ scenes: [{ ...scene, frames }] })),
      { scenes: [{ ...scene, frames: 18000 }, scene] },
      { scenes: [{ ...scene, media: "assets/clip.mp4" }] },
      { scenes: [scene], aspectRatio: "4:3" },
      { scenes: [scene], kind: "other" },
    ]) {
      await expect(execute(args)).rejects.toThrow();
    }
  });

  test("routes direct image generation to the configured local extension", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });
    const output = JSON.parse(await plugin.tool.jugglework_image_generate.execute({
      prompt: "a puppy",
      mode: "text-to-image",
    }, { directory: "/tmp/archive", sessionID: "ses_archive" }));
    expect(output.ok).toBe(true);
    expect(fake.requests.at(-1)).toMatchObject({
      pathname: "/experimental/extensions/call",
      method: "POST",
      body: {
        extensionId: "openai-image-generation",
        action: "image_generate",
        args: { prompt: "a puppy", mode: "text-to-image" },
      },
    });
  });

  test("routes the complete direct video job lifecycle to the configured local extension", async () => {
    const fake = startFakeJuggleWorkServer();
    const plugin = await JuggleWorkExtensionsPreview({ directory: "/tmp/archive" });

    const completed = JSON.parse(await plugin.tool.jugglework_video_generate.execute({
      prompt: "a cat chasing a mouse",
      mode: "text-to-video",
      durationSeconds: 5,
      resolution: "480p",
    }, { directory: "/tmp/archive", sessionID: "ses_archive" }));
    expect(completed.result.job.status).toBe("completed");
    expect(fake.requests.at(-2)).toMatchObject({
      pathname: "/experimental/extensions/call",
      method: "POST",
      body: {
        extensionId: "media-generation",
        action: "video_generate",
        args: {
          prompt: "a cat chasing a mouse",
          mode: "text-to-video",
          durationSeconds: 5,
          resolution: "480p",
        },
      },
    });
    expect(fake.requests.at(-1)).toMatchObject({
      body: { extensionId: "media-generation", action: "video_job_get", args: { jobId: "video-job-1" } },
    });

    await plugin.tool.jugglework_video_job_get.execute({ jobId: "video-job-1" }, { directory: "/tmp/archive" });
    expect(fake.requests.at(-1)).toMatchObject({ body: { extensionId: "media-generation", action: "video_job_get", args: { jobId: "video-job-1" } } });

    await plugin.tool.jugglework_video_job_cancel.execute({ jobId: "video-job-1" }, { directory: "/tmp/archive" });
    expect(fake.requests.at(-1)).toMatchObject({ body: { extensionId: "media-generation", action: "video_job_cancel", args: { jobId: "video-job-1" } } });
  });
});

describe("JuggleWorkExtensionsPreview 3D tools", () => {
  const model = { providerID: "test-provider", modelID: "test-model" };
  const context = { sessionID: "ses_1", messageID: "msg_1" };
  const text = { mode: "text-to-3d", model, prompt: "猫" };
  const image = { mode: "image-to-3d", model, sourceImagePath: "参考图/猫 1.png" };
  const job = { id: "job-1", status: "completed", artifact: { path: "artifacts/cat.glb", mimeType: "model/gltf-binary", bytes: 512 } };

  function mockExtension(...responses: unknown[]) {
    process.env.JUGGLEWORK_SERVER_URL = "http://localhost";
    process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
    const calls: Array<{ action: string; args: Record<string, unknown> }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (url: unknown, init?: RequestInit) => {
      expect(url).toBe("http://localhost/experimental/extensions/call");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body));
      expect(body.extensionId).toBe("media-generation");
      calls.push(body);
      if (!responses.length) throw new Error("Unexpected extension call");
      return Response.json(responses.shift());
    }, { preconnect: original.preconnect });
    stops.push(() => { globalThis.fetch = original; });
    return calls;
  }

  test("lists model refs, forwards the exact image and polls only the submitted ID with the merged context", async () => {
    const models = [{ ref: model, name: "Test" }];
    const calls = mockExtension(
      { ok: true, models },
      { ok: true, result: { ok: true, job: { id: job.id, status: "queued" } } },
      { ok: true, result: { ok: true, job } },
      { ok: true, job },
    );
    const { tool } = await JuggleWorkExtensionsPreview({ directory: "/tmp/main", workspaceID: "ws_1" });
    const list = await tool.jugglework_3d_models_list.execute({ mode: image.mode }, context);
    expect(JSON.parse(list).models).toEqual(models);
    const output = await tool.jugglework_3d_generate.execute(image, context);
    expect(JSON.parse(output).result.job).toEqual(job);
    const lookup = await tool.jugglework_3d_job_get.execute({ jobId: job.id }, context);
    expect(JSON.parse(lookup).job).toEqual(job);
    expect(calls.map(c => c.action)).toEqual(["three_d_models_list", "three_d_generate", "three_d_job_get", "three_d_job_get"]);
    expect(calls.map(c => c.args)).toEqual([
      { mode: image.mode }, { ...image, clientRequestId: expect.any(String) }, { jobId: job.id }, { jobId: job.id },
    ]);
    for (const call of calls) expect(call).toMatchObject({
      context: { directory: "/tmp/main", workspaceId: "ws_1", sessionId: context.sessionID, messageId: context.messageID },
    });
  });

  test("uses a stable per-message deduplication key across calls, falling back only to an explicit ID", async () => {
    const calls = mockExtension(...Array(4).fill({ ok: true, job }));
    const { tool } = await JuggleWorkExtensionsPreview();
    const generate = tool.jugglework_3d_generate.execute;
    await generate({ ...text, prompt: "猫".repeat(1024) }, context);
    await generate({ ...text, clientRequestId: "different" }, context);
    await generate(text, { ...context, messageID: "msg_2" });
    await generate({ ...text, clientRequestId: "stable" }, { sessionID: context.sessionID });
    const ids = calls.map(call => call.args.clientRequestId);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(ids[3]).toBe("stable");
    expect(calls[0]?.args.prompt).toBe("猫".repeat(1024));
    expect(calls[0]?.args).not.toHaveProperty("sourceImagePath");
  });

  test("rejects missing or mixed inputs, unsafe paths, missing request identity and pre-aborted submissions locally", async () => {
    const calls = mockExtension();
    const { tool } = await JuggleWorkExtensionsPreview();
    await expect(tool.jugglework_3d_models_list.execute({}, context)).rejects.toThrow();
    await expect(tool.jugglework_3d_job_get.execute({ jobId: " " }, context)).rejects.toThrow();
    const generate = tool.jugglework_3d_generate.execute;
    for (const args of [
      { ...text, model: undefined }, { ...text, model: { ...model, providerID: " " } },
      { ...text, mode: "other" }, { ...text, prompt: undefined }, { ...text, prompt: " " },
      { ...text, prompt: "猫".repeat(1025) }, { ...text, sourceImagePath: image.sourceImagePath },
      { ...text, sourceImagePaths: [image.sourceImagePath] }, { ...image, prompt: "猫" },
      ...[undefined, "", "  ", "../cat.png", "a\\..\\cat.png", "/tmp/cat.png", "C:\\cat.png", "\\\\host\\cat.png", "https://example.test/cat.png", "x\0.png"]
        .map(sourceImagePath => ({ ...image, sourceImagePath })),
    ]) await expect(generate(args, context)).rejects.toThrow();
    await expect(generate(text, { sessionID: context.sessionID })).rejects.toThrow("clientRequestId");
    await expect(generate(image, { ...context, abort: AbortSignal.abort() })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  test("handles direct jobs, terminal errors and ambiguous submissions without resubmitting", async () => {
    const failed = { ok: true, job: { id: job.id, status: "failed", error: { code: "failed", message: "test" } } };
    const unknown = { ok: true, job: { id: job.id, status: "submission_unknown" } };
    const error = { ok: false, error: "unavailable" };
    const calls = mockExtension(
      { ok: true, job: { id: job.id, status: "submitting" } }, failed, unknown, error,
      { ok: true, job: { id: job.id, status: "running" } }, { ok: true, result: error },
    );
    const { tool } = await JuggleWorkExtensionsPreview();
    for (const result of [failed, unknown, error, { ok: true, result: error }]) {
      expect(JSON.parse(await tool.jugglework_3d_generate.execute(text, context))).toEqual(result);
    }
    expect(calls.map(c => c.action)).toEqual([
      "three_d_generate", "three_d_job_get", "three_d_generate", "three_d_generate", "three_d_generate", "three_d_job_get",
    ]);
  });

  test("timeout reports just the last confirmed job ID and status, without a second submission", async () => {
    const calls = mockExtension(
      { ok: true, job: { id: job.id, status: "running" } },
      { ok: true, job: { ...job, status: "downloading" } },
    );
    const { tool } = await JuggleWorkExtensionsPreview();
    const timeout = new AbortController();
    const timer = spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    try {
      const result = tool.jugglework_3d_generate.execute(image, context);
      await Bun.sleep(0);
      timeout.abort();
      expect(JSON.parse(await result)).toEqual({ ok: true, job: { id: job.id, status: "downloading" } });
      expect(calls.map(c => c.action)).toEqual(["three_d_generate", "three_d_job_get"]);
    } finally {
      timer.mockRestore();
    }
  });
});
