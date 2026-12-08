import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const appRoot = join(import.meta.dir, "..");
const allowed = join("src", "react-app", "domains", "meeting", "whiteboard") + sep;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx|mts|js|mjs|jsx)$/.test(name) ? [full] : [];
  });
}

test("only the meeting whiteboard adapter imports Excalidraw", () => {
  const offenders = sources(join(appRoot, "src"))
    .map((file) => relative(appRoot, file))
    .filter((file) => !file.startsWith(allowed))
    .filter((file) => /["']@excalidraw\/excalidraw(?:\/[^"']*)?["']/.test(readFileSync(join(appRoot, file), "utf8")));
  expect(offenders).toEqual([]);
});

test("the meeting room only exposes collaborative whiteboard through the screen picker", () => {
  const meeting = join(appRoot, "src", "react-app", "domains", "meeting");
  const room = readFileSync(join(meeting, "meeting-room.tsx"), "utf8");
  const store = readFileSync(join(meeting, "store.ts"), "utf8");
  expect(room).not.toMatch(/\.shareWhiteboard\(/);
  expect(room).not.toMatch(/<Icon name="whiteboard"/);
  expect(room).toMatch(/onChooseWhiteboard=\{collabWhiteboard \? chooseWhiteboard : undefined\}/);
  expect(store).not.toMatch(/\bopenMeetingWhiteboard\(/);
});
