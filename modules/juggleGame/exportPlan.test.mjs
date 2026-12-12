import assert from "node:assert/strict";
import { test } from "node:test";
import {
  exportIssues, hasModuleImports, inlinePlayable, localTarget, mimeFor, playableLimitBytes,
  projectHas, referenceKind, referencesOf,
} from "./exportPlan.mjs";

const read = files => name => (name in files ? Buffer.from(files[name]) : null);

test("a reference is local, external, inline or an anchor", () => {
  assert.equal(referenceKind("src/game.js"), "local");
  assert.equal(referenceKind("./a.png"), "local");
  assert.equal(referenceKind("/abs.png"), "local");
  assert.equal(referenceKind("https://cdn.example.com/x.js"), "external");
  assert.equal(referenceKind("//cdn.example.com/x.js"), "external");
  assert.equal(referenceKind("data:image/png;base64,AA"), "inline");
  assert.equal(referenceKind("#top"), "anchor");
  assert.equal(referenceKind("mailto:a@b.c"), "scheme");
  assert.equal(referenceKind(""), "empty");
  assert.equal(localTarget("./a.png?v=2#x"), "a.png");
  assert.equal(localTarget("/abs/b.css"), "abs/b.css");
});

test("the entry page is read as references, not as text", () => {
  const source = [
    '<script src="a.js"></script>',
    '<link rel="stylesheet" href="./b.css">',
    '<img src="c.webp">',
    '<a href="#top">skip</a>',
    '<p>src="not-a-reference.js"</p>',
  ].join("");
  assert.deepEqual(
    referencesOf(source).map(item => [item.tag, item.reference]),
    [["script", "a.js"], ["link", "./b.css"], ["img", "c.webp"]],
  );
});

test("a missing local file blocks the export and names the file", () => {
  const issues = exportIssues({
    names: ["index.html"], entry: "index.html", source: '<script src="missing.js"></script>',
    card: { title: "t" }, hasPlan: true, hasCover: true,
  });
  assert.deepEqual(issues, [
    { level: "error", code: "GAME_ASSET_MISSING", message: "入口页引用的文件不存在", file: "missing.js" },
  ]);
});

test("an external reference warns for a package and blocks a playable", () => {
  const base = { names: ["index.html"], entry: "index.html", source: '<script src="https://cdn.example.com/x.js"></script>', card: { title: "t" }, hasPlan: true, hasCover: true };
  const zip = exportIssues(base);
  assert.equal(zip.length, 1);
  assert.equal(zip[0].code, "GAME_EXTERNAL_REFERENCE");
  assert.equal(zip[0].level, "warning");
  const playable = exportIssues({ ...base, format: "playable" });
  assert.equal(playable.length, 1);
  assert.equal(playable[0].code, "GAME_PLAYABLE_CDN");
  assert.equal(playable[0].level, "error");
});

test("warnings alone let the export continue", () => {
  const issues = exportIssues({
    names: ["index.html", "a.js"], entry: "index.html", source: '<script src="a.js"></script>',
    card: { title: "t" }, hasPlan: false, hasCover: false,
  });
  assert.deepEqual(issues.map(issue => issue.code), ["GAME_PLAN_MISSING", "GAME_COVER_MISSING"]);
  assert.ok(issues.every(issue => issue.level === "warning"));
});

test("a playable cannot inline media tags and reports the reason", () => {
  const issues = exportIssues({
    names: ["index.html", "clip.mp4"], entry: "index.html", source: '<video src="clip.mp4"></video>',
    card: { title: "t" }, hasPlan: true, hasCover: true, format: "playable",
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "GAME_PLAYABLE_MEDIA");
});

test("the single-file limit is reported with the measured size", () => {
  const issues = exportIssues({
    names: ["index.html"], entry: "index.html", source: "<canvas></canvas>", card: { title: "t" },
    hasPlan: true, hasCover: true, format: "playable", bytes: playableLimitBytes + 1,
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "GAME_PLAYABLE_TOO_LARGE");
  assert.match(issues[0].message, new RegExp(String(playableLimitBytes + 1)));
});

test("a backup is never blocked by the entry page, only warned about", () => {
  const issues = exportIssues({ artifact: "backup", names: [], entry: null, card: null });
  assert.ok(issues.length > 0);
  assert.ok(issues.every(issue => issue.level === "warning"));
  assert.equal(exportIssues({ artifact: "backup", names: ["index.html"], entry: "index.html", card: { title: "ok" } }).length, 0);
});

test("plan and cover come from the whole tree, including files that never ship", () => {
  assert.equal(projectHas(["design/PLAN.md"], /(?:^|\/)DESIGN\.md$|^design\//), true);
  assert.equal(projectHas(["DESIGN.md"], /(?:^|\/)DESIGN\.md$|^design\//), true);
  assert.equal(projectHas(["game.json"], /(?:^|\/)DESIGN\.md$|^design\//), false);
  assert.equal(mimeFor("a.WEBP"), "image/webp");
  assert.equal(mimeFor("a.txt"), null);
});

test("scripts, styles and images are inlined into one document", () => {
  const files = {
    "index.html": '<script src="a.js"></script><link rel="stylesheet" href="b.css"><img src="c.png">',
    "a.js": "window.ready = true;",
    "b.css": "body{background:url(d.png)}",
    "c.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    "d.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  };
  const result = inlinePlayable({ entry: "index.html", source: files["index.html"], names: Object.keys(files), read: read(files) });
  assert.ok(!/src="a\.js"/.test(result.html), "the script tag must lose its src");
  assert.match(result.html, /<script>window\.ready = true;<\/script>/);
  assert.match(result.html, /<style>body\{background:url\(data:image\/png;base64,/);
  assert.match(result.html, /<img src="data:image\/png;base64,/);
  assert.deepEqual(result.inlined.sort(), ["a.js", "b.css", "c.png", "d.png"]);
  assert.deepEqual(result.unsupported, []);
});

test("a closing tag inside a script cannot end the inlined document early", () => {
  const files = { "index.html": '<script src="a.js"></script>', "a.js": 'const s = "</script>";' };
  const result = inlinePlayable({ entry: "index.html", source: files["index.html"], names: Object.keys(files), read: read(files) });
  assert.equal(result.html.match(/<\/script>/g)?.length, 1);
  assert.match(result.html, /<\\\/script>/);
});

test("what cannot be inlined is reported instead of silently dropped", () => {
  const files = {
    "index.html": '<script src="mod.js"></script><img src="c.gif"><img src="x.psd">',
    "mod.js": 'import { a } from "./a.js";',
    "c.gif": Buffer.from([0x47, 0x49, 0x46]),
    "x.psd": Buffer.from([0x38, 0x42, 0x50, 0x53]),
  };
  const result = inlinePlayable({ entry: "index.html", source: files["index.html"], names: Object.keys(files), read: read(files) });
  assert.deepEqual(result.unsupported.map(item => item.reason), ["module-import", "unsupported-type"]);
  assert.equal(hasModuleImports('import x from "./y.js"'), true);
  assert.equal(hasModuleImports('import("./y.js")'), true);
  assert.equal(hasModuleImports("export const speed = 2;"), false);
  assert.equal(hasModuleImports("const a = 1; // import nothing"), false);
});

test("an inline module script that imports a local file is refused, not half-inlined", () => {
  const files = {
    "index.html": '<canvas></canvas><script type="module">import { tick } from "./logic.js"; tick();</script>',
    "logic.js": "export function tick() {}",
  };
  const result = inlinePlayable({ entry: "index.html", source: files["index.html"], names: Object.keys(files), read: read(files) });
  assert.deepEqual(result.unsupported, [{ reference: "logic.js", reason: "module-import" }]);
});
