import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const chrome = process.argv[2];
if (!chrome) throw new Error("Usage: node apps/app/scripts/meeting-annotation-toolbar-hit-test.mjs /path/to/chrome");
const css = readFileSync(new URL("../src/react-app/domains/meeting/meeting.css", import.meta.url), "utf8");
const drawButtons = [["pen", "P"], ["highlighter", "H"], ["ellipse", "E"], ["rectangle", "R"], ["arrow", "A"]];
const colors = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#a855f7"];
const fixture = (focus, drawing) => `<!doctype html><meta charset="utf-8">
  <style>${css}</style>
  <body style="margin:0;height:100vh">
    <div class="meeting-ui meeting-room-ui">
      <section class="room">
        <header id="titlebar" class="header">
          <div class="row"><strong>Synthetic meeting</strong><span class="pill live">Live</span></div>
          <div class="row room-header-tools"><button id="layout">Layout</button></div>
        </header>
        <div class="room-main"><div class="stage-area"><div class="stage${focus ? " stage-focus" : ""}">
          <div class="tile share-stage" data-focused="${focus}">
            <video id="share-video"></video>
            <div id="drawing-layer" class="annotation-stage" data-drawing="${drawing}"></div>
            <div class="annotation-stage-tools">
              ${drawing ? `<div class="annotation-toolbar" role="toolbar">
                <div class="tools">${drawButtons.map(([id, label]) => `<button id="${id}">${label}</button>`).join("")}</div>
                <span class="sep"></span>
                <div class="colors">${colors.map((color, index) =>
                  `<button id="color-${index}" class="swatch" aria-checked="${index === 0}"><span class="fill" style="background:${color}"></span></button>`).join("")}</div>
                <span class="sep"></span><div class="tools"><button id="eraser">E</button></div>
                <button id="undo">Undo</button><span class="sep"></span><button id="exit" class="close">X</button>
              </div>` : `<button id="enter" class="annotation-stage-toggle">Annotate</button>`}
            </div>
            <span class="tile-label">Synthetic share</span>
          </div><div class="tile"><span class="tile-label">Participant</span></div>
        </div></div></div>
        <footer class="room-bottom"><button class="control">Mic</button></footer>
      </section>
    </div>
  </body>`;

const cases = [[1200, 800, false, false], [1200, 800, false, true], [720, 540, true, false], [720, 540, true, true]];
const tmp = mkdtempSync(join(tmpdir(), "jw-annotation-toolbar-"));
try {
  const frames = cases.map(([width, height, focus, drawing]) => {
    const srcdoc = fixture(focus, drawing).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    return `<iframe title="${width}x${height} ${focus ? "focus" : "grid"} ${drawing ? "drawing" : "idle"}" data-drawing="${drawing}" srcdoc="${srcdoc}" width="${width}" height="${height}" style="display:block;border:0"></iframe>`;
  });
  const page = join(tmp, "index.html");
  writeFileSync(page, `<!doctype html><meta charset="utf-8">${frames.join("")}
    <pre id="result">pending</pre>
    <script>
      addEventListener("load", () => {
        const failures = [];
        for (const frame of document.querySelectorAll("iframe")) {
          const doc = frame.contentDocument;
          const drawing = frame.dataset.drawing === "true";
          const titlebar = doc.getElementById("titlebar").getBoundingClientRect();
          if (titlebar.bottom > doc.querySelector(".room-main").getBoundingClientRect().top) {
            failures.push(frame.title + ": title bar overlaps the meeting stage");
          }
          const buttons = drawing ? ["pen", "highlighter", "ellipse", "rectangle", "arrow", "color-0", "color-1", "color-2", "color-3", "color-4", "eraser", "undo", "exit"] : ["enter"];
          for (const id of [...buttons, "layout", drawing ? "drawing-layer" : "share-video"]) {
            const target = doc.getElementById(id);
            if (!target || target.disabled) {
              failures.push(frame.title + " / " + id + " missing or disabled");
              continue;
            }
            const box = target.getBoundingClientRect();
            const fractions = buttons.includes(id) ? [.25, .75] : [.5];
            for (const fraction of fractions) {
              const hit = doc.elementFromPoint((box.left + box.right) / 2, box.top + box.height * fraction);
              if (!target.contains(hit)) failures.push(frame.title + " / " + id + " at " + fraction + ": hit " +
                (hit?.closest("button, header")?.id || hit?.className || "nothing"));
            }
          }
        }
        document.getElementById("result").textContent = failures.length ? failures.join("\\n") : "PASS";
      });
    </script>`);
  const output = execFileSync(chrome, [
    "--headless", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run",
    `--user-data-dir=${join(tmp, "profile")}`, "--dump-dom", pathToFileURL(page).href,
  ], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
  const result = output.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(result === "PASS", result ?? "Chrome did not return a hit-test result");
  console.log(`Toolbar hit testing passed: ${cases.length} meeting layouts/states`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
