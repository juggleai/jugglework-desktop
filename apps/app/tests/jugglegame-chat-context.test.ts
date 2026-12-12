/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { juggleGameChatContext, juggleGamePlaytestBadge, juggleGameToolNames } from "../src/react-app/shell/juggleGameHandoff";

const base = {
  id: "11111111-2222-4333-8444-555555555555",
  title: "躲障碍",
  revision: "a".repeat(64),
  remixOf: "arcade-2d",
  status: "draft",
};

test("handoff carries identity, brief, revision and both conclusions", () => {
  const context = juggleGameChatContext({
    ...base,
    brief: "做一个 30 秒躲障碍的小游戏\n竖屏，点击开始。",
    checks: {
      validate: { ok: false, errors: 2, warnings: 1, stale: false },
      playtest: { ok: true, stale: true },
    },
  }) ?? "";

  expect(context).toContain('"projectId":"' + base.id + '"');
  expect(context).toContain('"revision":"' + base.revision + '"');
  expect(context).toContain('"template":"arcade-2d"');
  // The brief keeps its intent but must not smuggle newlines into the system context.
  expect(context).toContain("brief: 做一个 30 秒躲障碍的小游戏 / 竖屏，点击开始。");
  expect(context).toContain("2 blocking and 1 advisory");
  expect(context).toContain("last automatic playtest: passed (stale, re-run playtest)");
});

test("an unchecked project says so instead of implying a pass", () => {
  const context = juggleGameChatContext(base) ?? "";
  expect(context).toContain("last validation: not run for this revision");
  expect(context).toContain("last automatic playtest: not run for this revision");
  expect(context).not.toContain("passed");
});

test("stale validation is labelled", () => {
  const context = juggleGameChatContext({ ...base, checks: { validate: { ok: true, errors: 0, warnings: 0, stale: true } } }) ?? "";
  expect(context).toContain("last validation: passed (stale, re-run validate)");
});

test("long briefs are clipped", () => {
  const context = juggleGameChatContext({ ...base, brief: "游".repeat(1200) }) ?? "";
  const line = context.split("\n").find(part => part.startsWith("brief: ")) ?? "";
  expect(line.endsWith("…")).toBe(true);
  expect(line.length <= "brief: ".length + 801).toBe(true);
});

test("the registered tool set is advertised by default, and only it", () => {
  const bare = juggleGameChatContext(base) ?? "";
  for (const name of juggleGameToolNames) expect(bare).toContain(name);
  // Nothing that ships, publishes or audits a game may appear here.
  expect(bare).not.toMatch(/publish|upload|community|audit/);
  expect(bare).not.toContain("OpenGame");

  // A build without the bridge passes an empty list and advertises no writing advice.
  const withoutBridge = juggleGameChatContext(base, { tools: [] }) ?? "";
  expect(withoutBridge).not.toContain("game tools available");
  expect(withoutBridge).not.toContain("jugglegame_write_files");

  const withRefs = juggleGameChatContext(base, { tools: ["jugglegame_validate"], skills: ["jugglegame-authoring"] }) ?? "";
  expect(withRefs).toContain("game tools available in this session: jugglegame_validate");
  expect(withRefs).not.toContain("jugglegame_list_games");
  expect(withRefs).toContain("authoring skills to follow: jugglegame-authoring");
});

test("the shipped authoring skill is named by default, and the game shape is stated", () => {
  const plain = juggleGameChatContext(base) ?? "";
  expect(plain).toContain("authoring skills to follow: jugglegame-authoring");
  expect(plain).toContain("game shape: no logic.js");
  expect(plain).not.toContain("logic.js, so keep");
  expect(plain).not.toContain("OpenGame");

  const rules = juggleGameChatContext({ ...base, logic: true }) ?? "";
  expect(rules).toContain("game shape: this project ships logic.js");
  expect(rules).toContain("single source of truth");
  expect(rules).not.toContain("game shape: no logic.js");

  // A caller that supplies its own skills keeps them; an empty list suppresses the line.
  expect(juggleGameChatContext(base, { skills: ["other"] }) ?? "").toContain("authoring skills to follow: other");
  expect(juggleGameChatContext(base, { skills: [] }) ?? "").not.toContain("authoring skills to follow");
});

test("handoff never leaks absolute paths or credentials", () => {
  const context = juggleGameChatContext({
    ...base,
    brief: "把文件放在 D:\\workspace\\secret 并带上 token sk-live-123",
  }) ?? "";
  // The brief is user text, so it may mention anything; what must never appear is a
  // resolved workspace path or a host credential injected by the app itself.
  expect(context).not.toContain("workspaceRoot");
  expect(context).not.toContain("hostToken");
  expect(context).not.toContain("juggleworkToken");
  expect(context).not.toContain("C:\\Users");
  expect(context).toContain("JuggleGame/games/<projectId>/");
});

test("no project means no context", () => {
  expect(juggleGameChatContext(undefined)).toBeUndefined();
});

test("an unverified run is never rendered as a pass", () => {
  // The environment produced no readable frame: the game was not judged, so the badge must say so
  // even though ok is false and even when a later edit has not happened yet.
  expect(juggleGamePlaytestBadge({ ok: false, verified: false, stale: false, failures: 1 })).toBe("unverified");
  // A stale unverified run still reads as stale: re-running is the only way to learn anything.
  expect(juggleGamePlaytestBadge({ ok: false, verified: false, stale: true, failures: 1 })).toBe("stale");
  expect(juggleGamePlaytestBadge({ ok: true, verified: true, stale: false, failures: 0 })).toBe("passed");
  expect(juggleGamePlaytestBadge({ ok: false, verified: true, stale: false, failures: 2 })).toBe("failed");
  expect(juggleGamePlaytestBadge(undefined)).toBeUndefined();
});

test("the handoff says out loud that an unverified run is not a verdict", () => {
  const context = juggleGameChatContext({
    ...base,
    checks: { playtest: { ok: false, verified: false, stale: false, failures: 1 } },
  }) ?? "";
  expect(context).toContain("unverified");
  expect(context).not.toContain("last automatic playtest: failed");
});
