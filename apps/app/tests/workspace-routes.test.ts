import { describe, expect, test } from "bun:test";

import {
  classifyRouteSessionReadError,
  orderRouteWorkspaces,
  resolveWorkspaceRefreshOrderIds,
  type RouteWorkspace,
} from "../src/react-app/shell/route-workspaces";
import {
  legacyJuggleGameWorkspaceId,
  mergeWorkspaceRouteSession,
  parseWorkspaceAppPath,
  preserveWorkspaceRouteSession,
  removeWorkspaceRouteSession,
  settingsReturnRoute,
  sessionSettingsNavigation,
  sessionIdForLegacyWorkspaceInference,
  workspaceAppsRoute,
  workspaceReviewsRoute,
  workspaceToonFactoryRoute,
  workspaceJuggleGameRoute,
  workspaceJuggleMotionRoute,
} from "../src/react-app/shell/workspace-routes";

describe("workspace app path parsing", () => {
  test("视频工坊只接受工作区路由并还原转义字符", () => {
    const path = workspaceJuggleMotionRoute(" 工作区 / a ");
    expect(path).toBe(`/workspace/${encodeURIComponent("工作区 / a")}/jugglemotion`);
    expect(parseWorkspaceAppPath(`${path}/`)).toEqual({ view: "jugglemotion", workspaceId: "工作区 / a" });
    expect(parseWorkspaceAppPath("/workspace/%20/jugglemotion")).toBeNull();
    expect(parseWorkspaceAppPath("/jugglemotion")).toBeNull();
    expect(() => workspaceJuggleMotionRoute(" ")).toThrow();
  });

  test("round-trips a local game workshop workspace without accepting a global route", () => {
    expect(parseWorkspaceAppPath(workspaceJuggleGameRoute(" workspace a "))).toEqual({ view: "jugglegame", workspaceId: "workspace a" });
    expect(parseWorkspaceAppPath("/jugglegame")).toBeNull();
    expect(() => workspaceJuggleGameRoute("  ")).toThrow();
  });

  test("recognises the pre-rename game workshop path for redirection", () => {
    expect(legacyJuggleGameWorkspaceId("/workspace/workspace-a/opengame")).toBe("workspace-a");
    expect(legacyJuggleGameWorkspaceId("/workspace/a%20b/opengame/")).toBe("a b");
    expect(legacyJuggleGameWorkspaceId("/workspace/workspace-a/jugglegame")).toBeNull();
    expect(parseWorkspaceAppPath("/workspace/workspace-a/opengame")).toBeNull();
  });

  test("parses modern and legacy session routes", () => {
    expect(parseWorkspaceAppPath("/workspace/workspace-a/session/session-a")).toEqual({
      view: "session",
      workspaceId: "workspace-a",
      sessionId: "session-a",
    });
    expect(parseWorkspaceAppPath("/session/session-legacy")).toEqual({
      view: "session",
      workspaceId: "",
      sessionId: "session-legacy",
    });
  });

  test("parses workspace and global settings routes", () => {
    expect(parseWorkspaceAppPath("/workspace/workspace-a/settings/cloud-account")).toEqual({
      view: "settings",
      workspaceId: "workspace-a",
    });
    expect(parseWorkspaceAppPath("/settings/general")).toEqual({
      view: "settings",
      workspaceId: null,
    });
    expect(parseWorkspaceAppPath("/workspace/workspace-a/chat")).toEqual({
      view: "chat",
      workspaceId: "workspace-a",
    });
    expect(parseWorkspaceAppPath("/workspace/workspace-a/apps")).toEqual({
      view: "apps",
      workspaceId: "workspace-a",
    });
    expect(parseWorkspaceAppPath("/apps")).toEqual({
      view: "apps",
      workspaceId: null,
    });
    expect(workspaceAppsRoute("workspace a")).toBe("/workspace/workspace%20a/apps");
    expect(parseWorkspaceAppPath("/welcome")).toBeNull();
  });

  test("parses and builds workspace review routes with opaque IDs", () => {
    expect(parseWorkspaceAppPath("/workspace/workspace-a/reviews")).toEqual({
      view: "reviews",
      workspaceId: "workspace-a",
      reviewId: null,
    });
    expect(parseWorkspaceAppPath("/workspace/workspace%20a/reviews/review%2F42/")).toEqual({
      view: "reviews",
      workspaceId: "workspace a",
      reviewId: "review/42",
    });
    expect(workspaceReviewsRoute("workspace a")).toBe("/workspace/workspace%20a/reviews");
    expect(workspaceReviewsRoute("workspace a", "review/42")).toBe(
      "/workspace/workspace%20a/reviews/review%2F42",
    );
    expect(parseWorkspaceAppPath("/reviews")).toBeNull();
  });

  test("parses and builds workspace-bound Toon Factory routes", () => {
    expect(parseWorkspaceAppPath("/workspace/workspace%20a/toon-factory/")).toEqual({
      view: "toon-factory",
      workspaceId: "workspace a",
    });
    expect(workspaceToonFactoryRoute(" workspace a ")).toBe("/workspace/workspace%20a/toon-factory");
    expect(parseWorkspaceAppPath("/toon-factory")).toBeNull();
    expect(parseWorkspaceAppPath("/workspace/%20/toon-factory")).toBeNull();
    expect(() => workspaceToonFactoryRoute("   ")).toThrow("workspaceId is required");
  });

  test("parses global task routes", () => {
    expect(parseWorkspaceAppPath("/tasks")).toEqual({ view: "tasks", workspaceId: null, taskId: null });
    expect(parseWorkspaceAppPath("/tasks/task%2F42")).toEqual({ view: "tasks", workspaceId: null, taskId: "task/42" });
    expect(parseWorkspaceAppPath("/calendar")).toEqual({ view: "calendar", workspaceId: null });
    expect(parseWorkspaceAppPath("/calendar/")).toEqual({ view: "calendar", workspaceId: null });
    expect(parseWorkspaceAppPath("/calendar/2026-11")).toBeNull();
    expect(parseWorkspaceAppPath("/workspace/workspace-1/calendar")).toBeNull();
  });
});

describe("settings return route", () => {
  test("settings entries retain only exact=1 for the matching source session", () => {
    const location = { pathname: "/workspace/internal/session/owner", search: "?token=test-only&exact=1&documentId=private" };
    for (const tab of ["preferences", "cloud-account", "ai", "connect", "extensions/mcp", "extensions/plugins", "extensions/skills"]) {
      expect(sessionSettingsNavigation(location, "internal", "owner", `/settings/${tab}`)).toEqual({
        to: `/workspace/internal/settings/${tab}`,
        state: { workspaceId: "internal", sessionId: "owner", returnPath: "/workspace/internal/session/owner?exact=1" },
      });
    }
    for (const source of [
      { ...location, pathname: "/workspace/other/session/owner" },
      { ...location, pathname: "/workspace/internal/session/other" },
      { ...location, pathname: "/workspace/internal/settings/preferences" },
      { ...location, search: "?exact=0&token=test-only" },
    ]) expect(sessionSettingsNavigation(source, "internal", "owner").state.returnPath).toBe("/workspace/internal/session/owner");
    expect(sessionSettingsNavigation(location, "internal", null).state.returnPath).toBe("/workspace/internal/session");
    expect(sessionSettingsNavigation(location, "internal", "owner", undefined, true).state.returnPath).toBe("/automations");
    expect(sessionSettingsNavigation({ pathname: "/session/legacy", search: "" }, "", "legacy").state.returnPath).toBe("/session/legacy");
  });

  test("restores the session that opened settings", () => {
    expect(settingsReturnRoute("workspace-a", "workspace-a", "session-a")).toBe(
      "/workspace/workspace-a/session/session-a",
    );
  });

  test("returns to the selected workspace root after switching workspaces", () => {
    expect(settingsReturnRoute("workspace-b", "workspace-a", "session-a")).toBe(
      "/workspace/workspace-b/session",
    );
    expect(settingsReturnRoute("", "workspace-a", "session-a")).toBe("/session");
  });

  test("falls back to the remembered session when navigation state is missing", () => {
    expect(settingsReturnRoute("workspace-a", null, null, "session-last")).toBe(
      "/workspace/workspace-a/session/session-last",
    );
    expect(settingsReturnRoute("workspace-b", "workspace-a", "session-a", "session-b")).toBe(
      "/workspace/workspace-b/session/session-b",
    );
  });
});

describe("workspace route session inference", () => {
  test("modern workspace routes do not contribute a refresh session id", () => {
    expect(sessionIdForLegacyWorkspaceInference("workspace-a", "session-a")).toBeNull();
    expect(sessionIdForLegacyWorkspaceInference("workspace-a", "session-b")).toBeNull();
    expect(sessionIdForLegacyWorkspaceInference(" workspace-a ", " session-c ")).toBeNull();
  });

  test("legacy session routes contribute a trimmed refresh session id", () => {
    expect(sessionIdForLegacyWorkspaceInference(null, " session-a ")).toBe("session-a");
    expect(sessionIdForLegacyWorkspaceInference("", "session-b")).toBe("session-b");
    expect(sessionIdForLegacyWorkspaceInference("   ", "   ")).toBeNull();
  });
});

describe("workspace route session hydration", () => {
  test("adds an out-of-window routed session without duplicating it", () => {
    const listed = [{ id: "session-200", title: "Recent" }];
    const hydrated = { id: "session-010", title: "Deep link" };

    expect(mergeWorkspaceRouteSession(listed, hydrated)).toEqual([hydrated, ...listed]);
    expect(mergeWorkspaceRouteSession([hydrated, ...listed], { ...hydrated, title: "Updated" })).toEqual([
      { id: "session-010", title: "Updated" },
      ...listed,
    ]);
  });

  test("deduplicates a create response that races the session.created event", () => {
    const fromEvent = { id: "session-new", title: "New Session" };
    const fromCreateResponse = { id: "session-new", title: "New Session" };

    expect(mergeWorkspaceRouteSession([fromEvent], fromCreateResponse)).toEqual([fromCreateResponse]);
  });

  test("preserves the active hydrated session across capped list refreshes", () => {
    const hydrated = { id: "session-010", title: "Deep link" };
    const current = [hydrated, { id: "session-200", title: "Recent" }];
    const refreshed = [{ id: "session-201", title: "Newest" }];

    expect(preserveWorkspaceRouteSession(refreshed, current, hydrated.id)).toEqual([hydrated, ...refreshed]);
    expect(preserveWorkspaceRouteSession([hydrated, ...refreshed], current, hydrated.id)).toEqual([
      hydrated,
      ...refreshed,
    ]);
  });

  test("removes a previous out-of-window overlay before another is added", () => {
    const listed = [{ id: "session-200", title: "Recent" }];
    const first = mergeWorkspaceRouteSession(listed, { id: "session-010", title: "First" });
    const restored = removeWorkspaceRouteSession(first, "session-010");
    const second = mergeWorkspaceRouteSession(restored, { id: "session-009", title: "Second" });

    expect(restored).toEqual(listed);
    expect(second).toHaveLength(listed.length + 1);
    expect(second.map((session) => session.id)).toEqual(["session-009", "session-200"]);
  });
});

describe("workspace route session read errors", () => {
  test("distinguishes missing, retryable, and terminal failures", () => {
    expect(classifyRouteSessionReadError(Object.assign(new Error("missing"), { status: 404, code: "session_not_found" }))).toBe("not-found");
    expect(classifyRouteSessionReadError(Object.assign(new Error("workspace missing"), { status: 404, code: "workspace_not_found" }))).toBe("error");
    expect(classifyRouteSessionReadError(Object.assign(new Error("upstream"), { status: 502 }))).toBe("retryable");
    expect(classifyRouteSessionReadError(new Error("request timed out"))).toBe("retryable");
    expect(classifyRouteSessionReadError(Object.assign(new Error("forbidden"), { status: 403 }))).toBe("error");
  });
});

describe("workspace refresh order", () => {
  const workspaces = (...ids: string[]) => ids.map((id) => ({ id })) as RouteWorkspace[];

  test("keeps the current workspace positions when the server returns the active workspace first", () => {
    const current = workspaces("workspace-b", "workspace-a");
    const refreshed = workspaces("workspace-a", "workspace-b", "workspace-c");
    const orderIds = resolveWorkspaceRefreshOrderIds([], current);

    expect(orderRouteWorkspaces(refreshed, orderIds).map((workspace) => workspace.id)).toEqual([
      "workspace-b",
      "workspace-a",
      "workspace-c",
    ]);
  });

  test("prefers the persisted workspace order when one exists", () => {
    const current = workspaces("workspace-a", "workspace-b");
    expect(resolveWorkspaceRefreshOrderIds(["workspace-b", "workspace-a"], current)).toEqual([
      "workspace-b",
      "workspace-a",
    ]);
  });
});

test("工作流深链独立于工作区项目", () => {
  for (const path of ["/workflows", "/workflows/id/edit", "/workflows/id/runs", "/workflows/id/runs/run"]) {
    expect(parseWorkspaceAppPath(path)).toEqual({ view: "workflows", workspaceId: null });
  }
  expect(parseWorkspaceAppPath("/workflows/id/edit/invalid")).toBeNull();
});
