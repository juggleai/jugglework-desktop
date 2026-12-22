import type { SettingsTab } from "../../app/types";
import { LEGACY_IDENTIFIERS } from "../../app/legacy-names";

export type WorkspaceAppPath =
  | { view: "cloud-docs"; workspaceId: null; tenantId: string }
  | { view: "jugglegame"; workspaceId: string }
  | { view: "jugglemotion"; workspaceId: string }
  | { view: "toon-factory"; workspaceId: string }
  | { view: "session"; workspaceId: string; sessionId: string | null }
  | { view: "settings"; workspaceId: string | null }
  | { view: "apps"; workspaceId: string | null }
  | { view: "chat"; workspaceId: string | null }
  | { view: "meetings"; workspaceId: null }
  | { view: "reviews"; workspaceId: string; reviewId: string | null }
  | { view: "tasks"; workspaceId: null; taskId: string | null }
  | { view: "automations"; workspaceId: null }
  | { view: "workflows"; workspaceId: null }
  | { view: "calendar"; workspaceId: null }
  | null;

function decodeRoutePart(value: string | undefined): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
}

export function parseWorkspaceAppPath(pathname: string): WorkspaceAppPath {
  if (/^\/meetings\/?$/.test(pathname)) return { view: "meetings", workspaceId: null };
  const docs = pathname.match(/^\/cloud-docs\/([^/]+)\/?$/);
  if (docs) return { view: "cloud-docs", workspaceId: null, tenantId: decodeRoutePart(docs[1]) };
  const motion = pathname.match(/^\/workspace\/([^/]+)\/jugglemotion\/?$/);
  if (motion) {
    const workspaceId = decodeRoutePart(motion[1]);
    return workspaceId ? { view: "jugglemotion", workspaceId } : null;
  }
  const game = pathname.match(/^\/workspace\/([^/]+)\/jugglegame\/?$/);
  if (game) {
    const workspaceId = decodeRoutePart(game[1]);
    return workspaceId ? { view: "jugglegame", workspaceId } : null;
  }
  const workspaceToonFactory = pathname.match(/^\/workspace\/([^/]+)\/toon-factory\/?$/);
  if (workspaceToonFactory) {
    const workspaceId = decodeRoutePart(workspaceToonFactory[1]);
    return workspaceId ? { view: "toon-factory", workspaceId } : null;
  }
  const modernSession = pathname.match(/^\/workspace\/([^/]+)\/session(?:\/([^/]+))?\/?$/);
  if (modernSession) {
    return {
      view: "session",
      workspaceId: decodeRoutePart(modernSession[1]),
      sessionId: decodeRoutePart(modernSession[2]) || null,
    };
  }

  const legacySession = pathname.match(/^\/session(?:\/([^/]+))?\/?$/);
  if (legacySession) {
    return {
      view: "session",
      workspaceId: "",
      sessionId: decodeRoutePart(legacySession[1]) || null,
    };
  }

  const workspaceSettings = pathname.match(/^\/workspace\/([^/]+)\/settings(?:\/.*)?$/);
  if (workspaceSettings) {
    return {
      view: "settings",
      workspaceId: decodeRoutePart(workspaceSettings[1]) || null,
    };
  }

  if (/^\/settings(?:\/.*)?$/.test(pathname)) {
    return { view: "settings", workspaceId: null };
  }

  const workspaceApps = pathname.match(/^\/workspace\/([^/]+)\/apps\/?$/);
  if (workspaceApps) {
    return {
      view: "apps",
      workspaceId: decodeRoutePart(workspaceApps[1]) || null,
    };
  }

  if (/^\/apps\/?$/.test(pathname)) {
    return { view: "apps", workspaceId: null };
  }

  const workspaceChat = pathname.match(/^\/workspace\/([^/]+)\/chat\/?$/);
  if (workspaceChat) {
    return {
      view: "chat",
      workspaceId: decodeRoutePart(workspaceChat[1]) || null,
    };
  }

  if (/^\/chat\/?$/.test(pathname)) {
    return { view: "chat", workspaceId: null };
  }

  const workspaceReviews = pathname.match(/^\/workspace\/([^/]+)\/reviews(?:\/([^/]+))?\/?$/);
  if (workspaceReviews) {
    return {
      view: "reviews",
      workspaceId: decodeRoutePart(workspaceReviews[1]),
      reviewId: decodeRoutePart(workspaceReviews[2]) || null,
    };
  }

  if (/^\/automations(?:\/.*)?$/.test(pathname)) {
    return { view: "automations", workspaceId: null };
  }

  if (/^\/workflows(?:\/[\w-]+(?:\/(?:edit|runs(?:\/[\w-]+)?))?)?\/?$/.test(pathname)) {
    return { view: "workflows", workspaceId: null };
  }

  const tasks = pathname.match(/^\/tasks(?:\/([^/]+))?\/?$/);
  if (tasks) {
    return { view: "tasks", workspaceId: null, taskId: decodeRoutePart(tasks[1]) || null };
  }

  if (/^\/calendar\/?$/.test(pathname)) {
    return { view: "calendar", workspaceId: null };
  }

  return null;
}

export function workspaceSessionRoute(workspaceId: string, sessionId?: string | null) {
  const workspace = encodeURIComponent(workspaceId.trim());
  const session = sessionId?.trim();
  return session
    ? `/workspace/${workspace}/session/${encodeURIComponent(session)}`
    : `/workspace/${workspace}/session`;
}

export function workspaceChatRoute(workspaceId?: string | null) {
  const workspace = workspaceId?.trim();
  return workspace ? `/workspace/${encodeURIComponent(workspace)}/chat` : "/chat";
}

export function workspaceAppsRoute(workspaceId?: string | null) {
  const workspace = workspaceId?.trim();
  return workspace ? `/workspace/${encodeURIComponent(workspace)}/apps` : "/apps";
}

export function workspaceReviewsRoute(workspaceId: string, reviewId?: string | null) {
  const workspace = encodeURIComponent(workspaceId.trim());
  const review = reviewId?.trim();
  return review
    ? `/workspace/${workspace}/reviews/${encodeURIComponent(review)}`
    : `/workspace/${workspace}/reviews`;
}

export function workspaceJuggleMotionRoute(workspaceId: string) {
  if (!workspaceId.trim()) throw new Error("workspaceId is required for JuggleMotion");
  return `/workspace/${encodeURIComponent(workspaceId.trim())}/jugglemotion`;
}

export function workspaceJuggleGameRoute(workspaceId: string) {
  if (!workspaceId.trim()) throw new Error("workspaceId is required for JuggleGame");
  return `/workspace/${encodeURIComponent(workspaceId.trim())}/jugglegame`;
}

/** Pre-rename game workshop path, kept so bookmarks and history entries still resolve. */
export function legacyJuggleGameWorkspaceId(pathname: string): string | null {
  const match = pathname.match(new RegExp(`^/workspace/([^/]+)/${LEGACY_IDENTIFIERS.routeSegment}/?$`));
  if (!match) return null;
  return decodeRoutePart(match[1]) || null;
}

export function workspaceToonFactoryRoute(workspaceId: string) {
  const workspace = workspaceId.trim();
  if (!workspace) throw new Error("workspaceId is required for the Toon Factory route");
  return `/workspace/${encodeURIComponent(workspace)}/toon-factory`;
}

export function settingsReturnRoute(
  selectedWorkspaceId?: string | null,
  navigationWorkspaceId?: string | null,
  navigationSessionId?: string | null,
  rememberedSessionId?: string | null,
) {
  const workspaceId = selectedWorkspaceId?.trim() ?? "";
  if (!workspaceId) return "/session";

  const originalWorkspaceId = navigationWorkspaceId?.trim() ?? "";
  const sessionId = workspaceId === originalWorkspaceId
    ? navigationSessionId?.trim() || rememberedSessionId?.trim() || null
    : rememberedSessionId?.trim() || null;
  return workspaceSessionRoute(workspaceId, sessionId);
}

/** 会话进入设置的导航状态：只继承同一会话的 exact 标记，不转存其他查询参数。 */
export function sessionSettingsNavigation(
  location: { pathname: string; search: string },
  workspaceId: string,
  sessionId: string | null,
  route = "/settings/preferences",
  embedded = false,
) {
  const tab = route.replace(/^\/settings\/?/, "").replace(/^\/+|\/+$/g, "") || "general";
  const source = parseWorkspaceAppPath(location.pathname);
  const exact = source?.view === "session" && source.workspaceId === workspaceId
    && source.sessionId === sessionId && Boolean(sessionId)
    && new URLSearchParams(location.search).get("exact") === "1";
  const returnPath = embedded ? "/automations" : (workspaceId
    ? workspaceSessionRoute(workspaceId, sessionId)
    : legacySessionRoute(sessionId)) + (exact ? "?exact=1" : "");
  return {
    to: workspaceId ? workspaceSettingsRoute(workspaceId, tab) : route,
    state: { workspaceId, sessionId, returnPath },
  };
}

export function workspaceSettingsRoute(
  workspaceId: string,
  tab: SettingsTab | "extensions/mcp" | "extensions/plugins" | string = "general",
) {
  return `/workspace/${encodeURIComponent(workspaceId.trim())}/settings/${tab}`;
}

export function globalSettingsRoute(tab: SettingsTab) {
  return `/settings/${tab}`;
}

export function sessionIdForLegacyWorkspaceInference(
  routeWorkspaceId?: string | null,
  routeSessionId?: string | null,
): string | null {
  if (routeWorkspaceId?.trim()) return null;
  const sessionId = routeSessionId?.trim();
  return sessionId || null;
}

export function mergeWorkspaceRouteSession<T extends { id: string }>(sessions: T[], session: T): T[] {
  const index = sessions.findIndex((item) => item.id === session.id);
  if (index < 0) return [session, ...sessions];
  if (sessions[index] === session) return sessions;
  const next = [...sessions];
  next[index] = session;
  return next;
}

/** Preserve renames received while a list request was in flight. */
export function reconcileWorkspaceSessionTitles<T extends { id: string; title: string }>(
  fetched: T[], started: T[], current: T[],
): T[] {
  const before = new Map(started.map((session) => [session.id, session.title]));
  const live = new Map(current.map((session) => [session.id, session]));
  return fetched.map((session) => {
    const latest = live.get(session.id);
    return latest && latest.title !== before.get(session.id)
      ? { ...session, title: latest.title }
      : session;
  });
}

export function preserveWorkspaceRouteSession<T extends { id: string }>(
  fetched: T[],
  current: T[],
  sessionId?: string | null,
): T[] {
  const id = sessionId?.trim();
  if (!id || fetched.some((session) => session.id === id)) return fetched;
  const session = current.find((item) => item.id === id);
  return session ? mergeWorkspaceRouteSession(fetched, session) : fetched;
}

export function removeWorkspaceRouteSession<T extends { id: string }>(sessions: T[], sessionId: string): T[] {
  const next = sessions.filter((session) => session.id !== sessionId);
  return next.length === sessions.length ? sessions : next;
}

export function legacySessionRoute(sessionId?: string | null) {
  const session = sessionId?.trim();
  return session ? `/session/${encodeURIComponent(session)}` : "/session";
}
