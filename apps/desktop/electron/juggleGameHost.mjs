/**
 * The agent reaches the workshop over a loopback channel and only knows the workspace path it is
 * bound to. Turning that into a workspace id is a small, testable decision — and one that must
 * refuse rather than guess, because an id it invented could point at a workspace nobody opened.
 */
import path from "node:path";

// Export is here because it also needs the host: the artifact is written beside the workspace
// layout by the host itself, so an agent never names an arbitrary path.
const observations = new Set(["playtest", "simulate", "cover", "export"]);

export function observationAction(value) {
  if (typeof value !== "string" || !observations.has(value)) {
    const error = new Error("未知的游戏观测动作：" + (value ? String(value).slice(0, 32) : "(none)"));
    error.code = "GAME_UNKNOWN_ACTION";
    throw error;
  }
  return value;
}

export function observationProjectId(input) {
  const projectId = input?.projectId;
  if (typeof projectId !== "string" || !projectId.trim()) {
    const error = new Error("请指明要观测哪个游戏工程");
    error.code = "GAME_PROJECT_NOT_BOUND";
    throw error;
  }
  return projectId;
}

/** Only local workspaces can host games, and the comparison is on resolved absolute paths. */
export function workspaceIdForRoot(workspaces, root) {
  if (typeof root !== "string" || !root.trim() || !path.isAbsolute(root)) {
    const error = new Error("没有找到这次观测所属的工作区");
    error.code = "GAME_WORKSPACE_UNAVAILABLE";
    throw error;
  }
  const wanted = path.resolve(root);
  const match = Array.isArray(workspaces)
    ? workspaces.find(item => item && item.workspaceType === "local" && typeof item.path === "string" && path.resolve(item.path) === wanted)
    : undefined;
  if (!match || typeof match.id !== "string" || !match.id) {
    const error = new Error("该目录不是本机的游戏工作区");
    error.code = "GAME_WORKSPACE_UNAVAILABLE";
    throw error;
  }
  return match.id;
}
