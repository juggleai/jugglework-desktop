import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { observationAction, observationProjectId, workspaceIdForRoot } from "./juggleGameHost.mjs";

const workspaces = [
  { id: "local-a", workspaceType: "local", path: path.resolve("/tmp/a") },
  { id: "remote-b", workspaceType: "remote", path: path.resolve("/tmp/b") },
];

test("a workspace path becomes its id, and anything else is refused", () => {
  assert.equal(workspaceIdForRoot(workspaces, "/tmp/a"), "local-a");
  // Trailing separators and relative spellings must still resolve to the same workspace.
  assert.equal(workspaceIdForRoot(workspaces, path.resolve("/tmp/a/")), "local-a");
  // A remote workspace cannot host a game, even if someone passes its path.
  assert.throws(() => workspaceIdForRoot(workspaces, "/tmp/b"), /不是本机/);
  assert.throws(() => workspaceIdForRoot(workspaces, "/tmp/elsewhere"), /不是本机/);
  // Guessing is never allowed: a relative path or an empty one has no id to resolve.
  for (const bad of ["", "tmp/a", undefined, null, 42]) {
    assert.throws(() => workspaceIdForRoot(workspaces, bad), /没有找到/);
  }
  assert.throws(() => workspaceIdForRoot(undefined, "/tmp/a"), /不是本机/);
});

test("only the observation actions exist, and export is one of them", () => {
  for (const action of ["playtest", "simulate", "cover", "export"]) assert.equal(observationAction(action), action);
  for (const bad of ["publish", "", "Playtest", undefined]) {
    assert.throws(() => observationAction(bad), error => error.code === "GAME_UNKNOWN_ACTION");
  }
});

test("an observation without a project is refused before anything is opened", () => {
  assert.equal(observationProjectId({ projectId: "abc" }), "abc");
  for (const bad of [{}, { projectId: "   " }, { projectId: 7 }, null]) {
    assert.throws(() => observationProjectId(bad), error => error.code === "GAME_PROJECT_NOT_BOUND");
  }
});
