import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSkillHubEntry } from "./skillhub-catalog.mjs";

test("旧版 Word 安装匹配目录后可离线展示，替换为同名本地技能时不能沿用缓存", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "skillhub-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "minimax-docx");
  const file = path.join(dir, "SKILL.md");
  await mkdir(dir);
  const content = '---\nname: minimax-docx\ndisplay_name: "minimax-docx"\nvisibility: "public"\nversion: 1.0.0\ndescription_zh: "Word 文档生成与编辑"\n---\n';
  await writeFile(file, content);
  const entry = {
    id: 152, slug: "minimax-docx", namespace: "global", displayName: "Word 文档生成", summary: "Word 文档生成与编辑",
    headlineVersion: { version: "1.0.0" },
    catalog: { icon: "https://openplatform-cdn.codebuddy.ai/word.svg", examples: ["生成项目方案"] },
  };
  const fetchMock = t.mock.method(globalThis, "fetch", async (url) => {
    if (url === entry.catalog.icon) return new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
    return Response.json({ data: entry });
  });
  const load = () => readSkillHubEntry(path.join(root, "cache"), "https://example.org", dir);
  const cached = await load();
  assert.equal(cached.displayName, entry.displayName);
  assert.match(cached.catalog.icon, /^data:image\/svg\+xml;base64,/);
  assert.deepEqual(await load(), cached);
  await writeFile(file, "---\nname: minimax-docx\n---\n");
  assert.equal(await load(), null);
  assert.equal(fetchMock.mock.callCount(), 2);
  await writeFile(file, content.replace("1.0.0", "0.9.0"));
  assert.equal(await load(), null);
});
