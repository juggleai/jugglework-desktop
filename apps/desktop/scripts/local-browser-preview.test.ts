import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalPreview } from "../electron/local-browser-preview.mjs";

test("preview serves scoped HTML, CSS and scripts, not hidden or out-of-scope files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jw-browser-preview-"));
  try {
    const root = join(directory, "project");
    const outside = join(directory, "outside.html");
    await mkdir(join(root, "assets"), { recursive: true });
    await writeFile(outside, "not authorized");
    const page = join(root, "index 中文.html");
    await writeFile(page, '<link rel="stylesheet" href="assets/site.css"><script src="assets/app.js"></script>');
    await writeFile(join(root, "assets", "site.css"), "body { color: green }");
    await writeFile(join(root, "assets", "app.js"), "document.title = 'Local';");
    await writeFile(join(root, ".hidden.js"), "hidden");
    await symlink(outside, join(root, "alias.html"), "file");
    const source = pathToFileURL(page).href;
    const preview = await createLocalPreview(source, [root]);
    expect(preview.display(preview.start)).toBe(source);
    expect((await preview.read(preview.start)).headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(await (await preview.read(preview.start)).text()).toContain("assets/app.js");
    expect((await preview.read(new URL("assets/site.css", preview.start).href)).headers.get("content-type")).toBe("text/css");
    expect(await (await preview.read(new URL("assets/app.js", preview.start).href)).text()).toContain("document.title");
    expect((await preview.read(new URL(".hidden.js", preview.start).href)).ok).toBe(false);
    expect((await preview.read(new URL("alias.html", preview.start).href)).ok).toBe(false);
    expect((await preview.read(preview.start, "POST")).ok).toBe(false);
    await expect(createLocalPreview(pathToFileURL(outside).href, [root])).rejects.toThrow();
    expect((await createLocalPreview(pathToFileURL(outside).href, [root, directory])).root).toEndWith(directory.split("/").at(-1)!);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
