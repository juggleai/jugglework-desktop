import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  composeJuggleWorkExtensionDiscoveryInstruction,
  composeJuggleWorkExtensionDiscoveryResolution,
  composeSkillAuthoringInstruction,
  composeSteeringFromEngineMcpStatus,
  composeSteeringResolutionFromEngineMcpStatus,
  JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION,
  JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION,
  JUGGLEWORK_CONNECT_DISABLED_INSTRUCTION,
  JUGGLEWORK_CONNECT_SIGN_IN_INSTRUCTION,
  JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION,
  JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION,
  parseJuggleWorkConnectSkillPromptCatalog,
  resetJuggleWorkExtensionDiscoveryInstructionCacheForTests,
  resolveJuggleWorkExtensionDiscovery,
  resolveJuggleWorkExtensionDiscoveryInstruction,
  type JuggleWorkEngineMcpStatusClient,
  type JuggleWorkExtensionConnectState,
} from "./jugglework-extensions-preview-steering.js";

type CloudHealth = NonNullable<JuggleWorkExtensionConnectState["cloudHealth"]>;
type CloudFailure = NonNullable<CloudHealth["firstFailure"]>;

const originalServerUrl = process.env.JUGGLEWORK_SERVER_URL;
const originalServerToken = process.env.JUGGLEWORK_SERVER_TOKEN;

const UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION =
  "If the user asks for something you cannot do with obvious built-in tools, check JuggleWork extensions before saying the capability is unavailable. " +
  "Answer image questions, critiques and suggestions without generating. For edits use the referenced image in sourceImagePaths, preserving order, model and size unless requested otherwise. If the target is unclear or unavailable, ask first. Never replace an edit with text-to-image. " +
  "For image generation, always call jugglework_image_models_list and then jugglework_image_generate before any Cloud search, skill, Pillow, SVG, canvas, or other fallback. For video generation, always call jugglework_video_models_list and then jugglework_video_generate before Cloud search or generic fallbacks. Submit exactly once per user request. jugglework_video_generate waits for the terminal job state: keep the turn open while it runs, then immediately report completion or failure and the artifact path. Do not use shell sleep. Use jugglework_video_job_get only as a compatibility fallback if a non-terminal response is returned; never resubmit a failed job. Use jugglework_video_job_cancel when cancellation is requested. Never bypass these tools with bash, curl, direct provider HTTP requests, or handcrafted media. Never read credential stores, environment-value files, API keys, or tokens to diagnose media failures, and never place credential values in tool output or transcripts. These direct local media tools use the models configured in this workspace. For other local extensions, use jugglework_query with id extension.actions and jugglework_execute with id extension.call. Configured provider IDs, model IDs, model display names, and generation aliases are models, not skills: never derive a skill name from them and never call the skill tool for names such as doubao-image-gen or seedream. The skill tool may only receive an exact name present in the system-provided available_skills list. Do not silently replace a requested configured model generation with Pillow, ffmpeg, SVG, canvas, or another handcrafted artifact; if no ready configured model exists, report that explicit result and ask before using a synthetic fallback.";

beforeEach(() => {
  resetJuggleWorkExtensionDiscoveryInstructionCacheForTests();
});

afterEach(() => {
  resetJuggleWorkExtensionDiscoveryInstructionCacheForTests();
  if (originalServerUrl === undefined) delete process.env.JUGGLEWORK_SERVER_URL;
  else process.env.JUGGLEWORK_SERVER_URL = originalServerUrl;
  if (originalServerToken === undefined) delete process.env.JUGGLEWORK_SERVER_TOKEN;
  else process.env.JUGGLEWORK_SERVER_TOKEN = originalServerToken;
});

function health(overrides: Partial<NonNullable<JuggleWorkExtensionConnectState["cloudHealth"]>> = {}): NonNullable<JuggleWorkExtensionConnectState["cloudHealth"]> {
  return {
    usable: true,
    usableByCurrentModel: true,
    phase: "ready",
    workspace: { id: "ws_1", directory: "/tmp/ws_1" },
    desired: { present: true, revision: "rev_ready" },
    firstFailure: null,
    ...overrides,
  };
}

function failure(code: string, overrides: Partial<CloudFailure> = {}): CloudFailure {
  return {
    code,
    stage: overrides.stage ?? "test",
    recommendedAction: overrides.recommendedAction ?? "Check Settings → Connect.",
    message: overrides.message ?? "test failure",
  };
}

function expectNoDegradedSteering(instruction: string): void {
  expect(instruction).not.toMatch(/not ready/i);
  expect(instruction).not.toContain("Repair and test");
  expect(instruction).not.toContain("Do not use JuggleWork documentation tools");
  expect(instruction).not.toContain("Do not substitute docs");
  expect(instruction).not.toContain("as a substitute for performing an action against a connected service");
  // TIPS: 限制连接工具禁用文案，正常的“不要用 Shell sleep”不属于能力降级。
  expect(instruction).not.toMatch(/do not use (?:jugglework-cloud|cloud|connect)(?:\s|_)/i);
  expect(instruction).not.toMatch(/Do not try/);
}

function state(cloudHealth: JuggleWorkExtensionConnectState["cloudHealth"]): JuggleWorkExtensionConnectState {
  return {
    connectEnabled: true,
    connectCatalogEnabled: true,
    cloudMcpPresent: cloudHealth?.usable === true,
    cloudHealth,
    workspace: { resolution: "resolved", id: "ws_1", directory: "/tmp/ws_1" },
    googleWorkspace: { legacyConfigured: false },
  };
}

function engineMcpClient(result: unknown, requests: unknown[] = []): JuggleWorkEngineMcpStatusClient {
  return {
    mcp: {
      status: async (request) => {
        requests.push(request);
        return result;
      },
    },
  };
}

describe("composeSteeringFromEngineMcpStatus", () => {
  test("maps engine MCP statuses to steering instructions", () => {
    expect(composeSteeringFromEngineMcpStatus("connected")).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus("disabled")).toBe(JUGGLEWORK_CONNECT_DISABLED_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus("needs_auth")).toBe(JUGGLEWORK_CONNECT_SIGN_IN_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus("needs_client_registration")).toBe(JUGGLEWORK_CONNECT_SIGN_IN_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus("failed")).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus("starting")).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(composeSteeringFromEngineMcpStatus(undefined)).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
  });
});

describe("composeJuggleWorkExtensionDiscoveryInstruction", () => {
  test("keeps the fallback instruction byte-identical when state is unavailable or generic discovery is gated", () => {
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(composeJuggleWorkExtensionDiscoveryInstruction(null)).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(null), connectCatalogEnabled: false })).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("routes configured media models through extensions rather than invented skills", () => {
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("models, not skills");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("never call the skill tool for names such as doubao-image-gen or seedream");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("jugglework_image_generate");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("jugglework_video_generate");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("jugglework_video_job_get");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("Submit exactly once per user request");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("Never read credential stores");
    expect(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION).toContain("Never bypass these tools with bash, curl");
  });

  test("keeps fallback when only legacy Google Workspace is configured", () => {
    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(null), googleWorkspace: { legacyConfigured: true } })).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("steers ready Connect users to verified jugglework-cloud capabilities first", () => {
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("verified ready for this exact workspace/model");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("use jugglework-cloud_search_capabilities");
    // The live tool schema is {query, limit} with additionalProperties:false —
    // steering must never invent a filter argument the server will reject.
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("accepts only query and limit");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).not.toContain("type \"mcp\"");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("do not look for it as a local MCP server");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("available_skills");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).not.toContain("Skill creation:");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).not.toContain("Gmail");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("jugglework_image_models_list");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("jugglework_video_models_list");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("other than local image/video/3D generation");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("before Cloud search");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("relay connectionStatus.action exactly");
    expect(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION).toContain("results are live, not cached");
    expect(composeJuggleWorkExtensionDiscoveryInstruction(state(health()))).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(health()), connectCatalogEnabled: false })).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(health()), googleWorkspace: { legacyConfigured: true } })).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
  });

  test("selects remote-guided local authoring only for ready access with the exact built-in capability", () => {
    expect(composeSkillAuthoringInstruction({
      cloudReady: true,
      capabilities: new Set(["skill:create-skill"]),
    })).toEqual({
      mode: "remote-guided-local",
      prompt: JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION,
    });
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("Skill creation routing: Remote-guided local");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("retrieve and follow the listed create-skill remote skill");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("jugglework-cloud_execute_capability");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("exact skill:create-skill capability");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain(".opencode/skills/<skill-name>/SKILL.md");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("guidance only");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("never persist or save the authored skill to Cloud or the server");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain("explicit request for a workspace-local skill is handled directly as local authoring");
    for (const required of [
      "user-provided valid name, intended behavior, source or content, and workspace-local target take precedence over generic defaults",
      "do not ask again for details already supplied",
      "preserve its body and content rather than regenerating it",
      "one complete file at <current-workspace>/.opencode/skills/<skill-name>/SKILL.md",
      "Never override a valid user-specified local target",
      "reject or clarify an invalid or outside target instead",
      "Validate and re-read the file after writing",
    ]) {
      expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).toContain(required);
    }
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).not.toContain("Skill creation routing: Local");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).not.toContain("private plugin");
    expect(JUGGLEWORK_CLOUD_SKILL_AUTHORING_INSTRUCTION).not.toContain("cloud.skill.create");

    expect(composeSkillAuthoringInstruction({
      cloudReady: false,
      capabilities: new Set(["skill:create-skill"]),
    })).toEqual({
      mode: "local",
      prompt: JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION,
    });
    expect(composeSkillAuthoringInstruction({ cloudReady: true, capabilities: new Set() })).toEqual({
      mode: "local",
      prompt: JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION,
    });
    expect(composeSkillAuthoringInstruction({
      cloudReady: true,
      capabilities: new Set(["skill:create-skill-extra", "skill:other-create-skill"]),
    }).mode).toBe("local");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain("Skill creation routing: Local fallback");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain("bundled local skill-creator guidance");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain("Explicit workspace-local requests are always handled directly");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain(".opencode/skills/<skill-name>/SKILL.md");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain("There is no Cloud or server persistence mode");
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain("never save one remotely");
    for (const required of [
      "User-provided valid name, intended behavior, source or content, and workspace-local target take precedence over generic defaults",
      "do not ask again for details already supplied",
      "preserve its body and content rather than regenerating it",
      "one complete file at <current-workspace>/.opencode/skills/<skill-name>/SKILL.md",
      "Never override a valid user-specified local target",
      "reject or clarify an invalid or outside target instead",
      "Validate and re-read the file after writing",
    ]) {
      expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).toContain(required);
    }
    expect(JUGGLEWORK_LOCAL_SKILL_AUTHORING_INSTRUCTION).not.toContain("Skill creation routing: Cloud");
  });

  test("derives exact capabilities from skills and preserves the legacy envelope", () => {
    const catalog = parseJuggleWorkConnectSkillPromptCatalog({
      ok: true,
      schemaVersion: 1,
      instruction: "<available_skills />",
      skills: [
        { capability: "skill:create-skill" },
        { capability: "skill:customer-briefing" },
      ],
    });

    expect(catalog.instruction).toBe("<available_skills />");
    expect([...catalog.capabilities]).toEqual(["skill:create-skill", "skill:customer-briefing"]);
  });

  test("fails closed when optional capabilities disagree with skills", () => {
    expect(() => parseJuggleWorkConnectSkillPromptCatalog({
      ok: true,
      schemaVersion: 1,
      instruction: "<available_skills><skill><name>legacy</name></skill></available_skills>",
      skills: [{ capability: "skill:legacy" }],
      capabilities: ["skill:create-skill"],
    })).toThrow("Connect skill capabilities do not match");

    expect(() => parseJuggleWorkConnectSkillPromptCatalog({
      ok: true,
      schemaVersion: 1,
      instruction: "<available_skills />",
      capabilities: ["skill:create-skill"],
    })).toThrow();
  });

  test("keeps neutral steering when provider projection is missing", () => {
    const instruction = composeJuggleWorkExtensionDiscoveryInstruction(state(health({
      usable: true,
      usableByCurrentModel: false,
      phase: "provider_projection_missing",
      firstFailure: {
        code: "provider_tool_projection_missing",
        stage: "provider_projection",
        recommendedAction: "Update JuggleWork",
        message: "missing",
      },
    })));

    expect(instruction).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("does not treat unknown model usability as proven health readiness", () => {
    expect(composeJuggleWorkExtensionDiscoveryResolution(state(health({
      usable: true,
      usableByCurrentModel: null,
    })))).toEqual({
      instruction: JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION,
      cloudReady: false,
    });
  });

  test("uses neutral, signed-out, and disabled branches", () => {
    const neutral = composeJuggleWorkExtensionDiscoveryInstruction({ ...state(health({
      usable: false,
      phase: "cloud_tools_missing",
      firstFailure: {
        code: "cloud_tools_missing",
        stage: "tool_registration",
        recommendedAction: "Run reconcile",
        message: "missing",
      },
    })), connectCatalogEnabled: false });
    expect(neutral).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);

    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(health({
      usable: false,
      phase: "missing_desired",
      desired: { present: false, revision: null },
      firstFailure: {
        code: "cloud_mcp_missing",
        stage: "desired_config",
        recommendedAction: "Connect JuggleWork Cloud",
        message: "missing",
      },
    })), connectCatalogEnabled: false })).toBe(JUGGLEWORK_CONNECT_SIGN_IN_INSTRUCTION);

    expect(composeJuggleWorkExtensionDiscoveryInstruction({ ...state(health({
      usable: false,
      phase: "engine_disabled",
      firstFailure: {
        code: "cloud_mcp_disabled",
        stage: "engine_delivery",
        recommendedAction: "Enable",
        message: "disabled",
      },
    })), connectCatalogEnabled: false })).toBe(JUGGLEWORK_CONNECT_DISABLED_INSTRUCTION);

    for (const resolution of [
      composeJuggleWorkExtensionDiscoveryResolution(null),
      composeJuggleWorkExtensionDiscoveryResolution({
        ...state(null),
        workspace: { resolution: "unknown", id: null, directory: "/tmp/unknown" },
      }),
      composeJuggleWorkExtensionDiscoveryResolution({
        ...state(health({
          usable: false,
          phase: "missing_desired",
          desired: { present: false, revision: null },
          firstFailure: failure("cloud_mcp_missing"),
        })),
        connectCatalogEnabled: false,
      }),
      composeJuggleWorkExtensionDiscoveryResolution({
        ...state(health({
          usable: false,
          phase: "engine_disabled",
          firstFailure: failure("cloud_mcp_disabled"),
        })),
        connectCatalogEnabled: false,
      }),
    ]) {
      expect(resolution.cloudReady).toBe(false);
    }
  });

  test("keeps neutral steering for probe-side server failures", () => {
    expect(composeJuggleWorkExtensionDiscoveryInstruction(state(health({
      usable: false,
      phase: "ready",
      engine: { status: "connected" },
      firstFailure: {
        code: "probe_unreachable",
        stage: "tool_registration",
        recommendedAction: "Check network",
        message: "probe failed",
      },
    })))).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);

    expect(composeJuggleWorkExtensionDiscoveryInstruction(state(health({
      usable: false,
      phase: "cloud_tools_missing",
      engine: { status: "connected" },
      firstFailure: {
        code: "cloud_tools_missing",
        stage: "tool_registration",
        recommendedAction: "Run reconcile",
        message: "missing",
      },
    })))).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("keeps neutral steering for cloud_tools_missing regardless of server engine health", () => {
    const withoutEngine = composeJuggleWorkExtensionDiscoveryInstruction(state(health({
      usable: false,
      phase: "cloud_tools_missing",
      firstFailure: {
        code: "cloud_tools_missing",
        stage: "tool_registration",
        recommendedAction: "Run reconcile",
        message: "missing",
      },
    })));
    const failedEngine = composeJuggleWorkExtensionDiscoveryInstruction(state(health({
      usable: false,
      phase: "cloud_tools_missing",
      engine: { status: "failed" },
      firstFailure: {
        code: "cloud_tools_missing",
        stage: "tool_registration",
        recommendedAction: "Run reconcile",
        message: "missing",
      },
    })));

    expect(withoutEngine).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(failedEngine).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("treats unknown workspace as neutral instead of borrowing another workspace", () => {
    const instruction = composeJuggleWorkExtensionDiscoveryInstruction({
      ...state(null),
      workspace: { resolution: "unknown", id: null, directory: "/tmp/unknown", reason: "No workspace has this exact OpenCode directory" },
    });
    expect(instruction).toBe(JUGGLEWORK_EXTENSION_DISCOVERY_INSTRUCTION);
  });

  test("never emits degraded wording or no-tool-use guidance", () => {
    const engineStatuses: Array<string | undefined> = [
      "connected",
      "disabled",
      "needs_auth",
      "needs_client_registration",
      "failed",
      "starting",
      undefined,
    ];
    for (const status of engineStatuses) {
      expectNoDegradedSteering(composeSteeringFromEngineMcpStatus(status));
    }

    const fallbackStates: JuggleWorkExtensionConnectState[] = [
      state(health()),
      state(health({ usableByCurrentModel: null })),
      state(health({
        usableByCurrentModel: false,
        phase: "provider_projection_missing",
        firstFailure: failure("provider_tool_projection_missing"),
      })),
      state(health({
        usable: false,
        phase: "engine_disabled",
        firstFailure: failure("cloud_mcp_disabled"),
      })),
      state(health({
        usable: false,
        phase: "missing_desired",
        desired: { present: false, revision: null },
        firstFailure: failure("cloud_desired_missing"),
      })),
      state(health({
        usable: false,
        phase: "missing_mcp",
        firstFailure: failure("cloud_mcp_missing"),
      })),
      state(health({
        usable: false,
        phase: "probe_unreachable",
        firstFailure: failure("probe_unreachable"),
      })),
      state(health({
        usable: false,
        phase: "cloud_tools_missing",
        firstFailure: failure("cloud_tools_missing"),
      })),
      { ...state(null), workspace: { resolution: "unknown", id: null, directory: "/tmp/unknown" } },
      { ...state(null), connectCatalogEnabled: false },
      { ...state(null), googleWorkspace: { legacyConfigured: true } },
      state(null),
    ];
    for (const fallbackState of fallbackStates) {
      expectNoDegradedSteering(composeJuggleWorkExtensionDiscoveryInstruction(fallbackState));
    }
  });
});

describe("resolveJuggleWorkExtensionDiscoveryInstruction", () => {
  test("uses engine connected status without fetching server connect state", async () => {
    const requests: unknown[] = [];
    const client = engineMcpClient({ data: { "jugglework-cloud": { status: "connected" } } }, requests);
    let serverFetchCalls = 0;
    const serverFetch = async (): Promise<Response> => {
      serverFetchCalls += 1;
      return Response.json({ message: "unexpected" }, { status: 500 });
    };

    const resolution = await resolveJuggleWorkExtensionDiscovery(
      { context: { directory: "/tmp/ws_1" } },
      serverFetch,
      { client, directory: "/tmp/factory" },
    );

    expect(resolution).toEqual({
      instruction: JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION,
      cloudReady: true,
    });
    expect(requests).toEqual([{ query: { directory: "/tmp/ws_1" } }]);
    expect(serverFetchCalls).toBe(0);
  });

  test("marks only connected engine status as Cloud-ready", () => {
    expect(composeSteeringResolutionFromEngineMcpStatus("connected").cloudReady).toBe(true);
    for (const status of ["disabled", "needs_auth", "needs_client_registration", "failed", "starting", undefined]) {
      expect(composeSteeringResolutionFromEngineMcpStatus(status).cloudReady).toBe(false);
    }
  });

  test("uses engine auth-needed status without fetching server connect state", async () => {
    const client = engineMcpClient({ data: { "jugglework-cloud": { status: "needs_auth" } } });
    let serverFetchCalls = 0;
    const serverFetch = async (): Promise<Response> => {
      serverFetchCalls += 1;
      return Response.json({ message: "unexpected" }, { status: 500 });
    };

    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({}, serverFetch, { client })).toBe(JUGGLEWORK_CONNECT_SIGN_IN_INSTRUCTION);
    expect(serverFetchCalls).toBe(0);
  });

  test("fails open without server fetch when engine status lookup errors", async () => {
    const client: JuggleWorkEngineMcpStatusClient = {
      mcp: {
        status: async () => {
          throw new Error("engine unavailable");
        },
      },
    };
    let serverFetchCalls = 0;
    const serverFetch = async (): Promise<Response> => {
      serverFetchCalls += 1;
      return Response.json({ message: "unexpected" }, { status: 500 });
    };

    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({}, serverFetch, { client })).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(serverFetchCalls).toBe(0);
  });

  test("fails open without server fetch when engine has an unknown jugglework-cloud status", async () => {
    const client = engineMcpClient({ data: { "jugglework-cloud": { status: "starting" } } });
    let serverFetchCalls = 0;
    const serverFetch = async (): Promise<Response> => {
      serverFetchCalls += 1;
      return Response.json({ message: "unexpected" }, { status: 500 });
    };

    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({}, serverFetch, { client })).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(serverFetchCalls).toBe(0);
  });

  test("falls back to server connect state when engine has no jugglework-cloud entry", async () => {
    process.env.JUGGLEWORK_SERVER_URL = "http://jugglework.test";
    process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
    const client = engineMcpClient({ data: { other: { status: "connected" } } });
    let serverFetchCalls = 0;
    const serverFetch = async (): Promise<Response> => {
      serverFetchCalls += 1;
      return Response.json({
        ok: true,
        schemaVersion: 1,
        connectEnabled: true,
        connectCatalogEnabled: true,
        cloudMcpPresent: true,
        cloudHealth: health(),
        workspace: { resolution: "resolved", id: "ws_1", directory: "/tmp/ws_1" },
        googleWorkspace: { legacyConfigured: false },
      });
    };

    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({ context: { directory: "/tmp/ws_1" } }, serverFetch, { client })).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
    expect(serverFetchCalls).toBe(1);
  });

  test("fetches verified health for the current directory/model without caching stale failures", async () => {
    process.env.JUGGLEWORK_SERVER_URL = "http://jugglework.test/";
    process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
    const urls: string[] = [];
    const authorizations: Array<string | null> = [];
    let calls = 0;
    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls += 1;
      urls.push(url);
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return Response.json({
        ok: true,
        schemaVersion: 1,
        connectEnabled: true,
        connectCatalogEnabled: true,
        cloudMcpPresent: calls > 1,
        cloudHealth: calls > 1 ? health() : health({
          usable: false,
          phase: "cloud_tools_missing",
          firstFailure: {
            code: "cloud_tools_missing",
            stage: "tool_registration",
            recommendedAction: "Run reconcile",
            message: "missing",
          },
        }),
        workspace: { resolution: "resolved", id: "ws_1", directory: "/tmp/ws_1" },
        googleWorkspace: { legacyConfigured: false },
      });
    };

    const input = {
      context: { directory: "/tmp/ws_1" },
      model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    };
    expect(await resolveJuggleWorkExtensionDiscoveryInstruction(input, fakeFetch)).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(await resolveJuggleWorkExtensionDiscoveryInstruction(input, fakeFetch)).toBe(JUGGLEWORK_CLOUD_CONNECTION_INSTRUCTION);
    expect(calls).toBe(2);
    expect(urls).toEqual([
      "http://jugglework.test/experimental/connect/state?directory=%2Ftmp%2Fws_1&provider=anthropic&model=claude-sonnet-4",
      "http://jugglework.test/experimental/connect/state?directory=%2Ftmp%2Fws_1&provider=anthropic&model=claude-sonnet-4",
    ]);
    expect(authorizations).toEqual(["Bearer test-token", "Bearer test-token"]);
  });

  test("passes workspace id and worktree from plugin context", async () => {
    process.env.JUGGLEWORK_SERVER_URL = "http://jugglework.test";
    process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
    let requested = "";
    const fakeFetch = async (url: string): Promise<Response> => {
      requested = url;
      return Response.json({
        ok: true,
        schemaVersion: 1,
        connectEnabled: true,
        connectCatalogEnabled: true,
        cloudMcpPresent: true,
        cloudHealth: health(),
        workspace: { resolution: "resolved", id: "ws_2", directory: "/tmp/worktree" },
        googleWorkspace: { legacyConfigured: false },
      });
    };

    await resolveJuggleWorkExtensionDiscoveryInstruction({ context: { workspaceId: "ws_2", worktree: "/tmp/worktree" } }, fakeFetch);
    expect(requested).toBe("http://jugglework.test/experimental/connect/state?workspaceId=ws_2&directory=%2Ftmp%2Fworktree");
  });

  test("fails open when connect state fetching or parsing fails", async () => {
    process.env.JUGGLEWORK_SERVER_URL = "http://jugglework.test";
    process.env.JUGGLEWORK_SERVER_TOKEN = "test-token";
    const failingFetch = async (): Promise<Response> => {
      throw new Error("network unavailable");
    };
    const invalidFetch = async (): Promise<Response> => Response.json({ ok: true });

    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({}, failingFetch)).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
    expect(await resolveJuggleWorkExtensionDiscoveryInstruction({}, invalidFetch)).toBe(UNCHANGED_EXTENSION_DISCOVERY_INSTRUCTION);
  });
});
