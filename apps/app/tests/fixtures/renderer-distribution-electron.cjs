const { app, BrowserWindow, session } = require("electron");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { pathToFileURL } = require("node:url");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// The exact faces selected by the v0.18.1 unicode-range declarations for the
// mixed fixture. Hashes are of the pinned upstream WOFF2 inputs (Arimo from
// its own pinned source). Any additional/unmatched shard fails the smoke.
const mixedFaces = [
  ["Xiaolai", "Xiaolai/Xiaolai-Regular-0facdf1ea213ba40261022f5d5ed4493.woff2", "4692019d3f011ff2b8c012ef4d5bcb9d649259bb3e68b8d5eded06fd5f6948ff", "板"],
  ["Xiaolai", "Xiaolai/Xiaolai-Regular-74e2263a91439c25b91d5132ce9f4d62.woff2", "322645e0e2737aed64e43e45e97276930f67ce5aa1bfe845eb6090b27b0acc29", "白"],
  ["Xiaolai", "Xiaolai/Xiaolai-Regular-145aa02cdd91946e67dc934e1acffe75.woff2", "96f696dd01f2534ceca68a6c9795f927c7c1dd276f7e97069cc7d76d85c9156c", "中文"],
  ["Excalifont", "Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2", "e4423b318e11432aff2e6e865e300b7ca270f92321a3f56632268fede01c1b48", "Offline "],
  ["Liberation Sans", "Arimo/Arimo-Regular.woff2", "e8bcd8a8d8686ccf4918fe42cfae32a207c8d5cbe9e2e470b452df7e50ddc79c", "Legacy naïve Ω └─ 123"],
];

function verifyCopiedSvg(svg, productionPath) {
  assert.match(svg, /^<svg\b/);
  assert.match(svg, /Offline 白板中文/);
  assert.match(svg, /Legacy naïve Ω └─ 123/);
  const style = svg.match(/<style[^>]*class="style-fonts"[^>]*>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(style, "missing exported font stylesheet");
  const rules = [...style.matchAll(/@font-face\s*\{\s*font-family:\s*"?([^";]+)"?;\s*src:\s*url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)\s*format\("woff2"\);\s*unicode-range:\s*([^;]+);[^}]*\}/g)];
  assert.equal(rules.length, (style.match(/@font-face/g) || []).length, "font rule without embedded WOFF2 and unicode range");
  assert.equal(rules.length, mixedFaces.length, "missing face or unused shard");
  assert.doesNotMatch(svg, /(?:file:\/\/|https?:\/\/[^\s"']+\.woff2)/);
  const embedded = rules.map(([, family, payload, range], index) => {
    const bytes = Buffer.from(payload, "base64");
    const [name, path, hash, chars] = mixedFaces[index];
    assert.equal(family, name);
    assert.equal(sha256(bytes), hash, path);
    assert.deepEqual(bytes, readFileSync(join(productionPath, "whiteboard-assets", "fonts", path)));
    const ranges = range.split(",").map((part) => part.trim().replace(/^U\+/i, "").split("-").map((v) => parseInt(v, 16)));
    assert.ok([...chars].every((c) => ranges.some(([a, b = a]) => c.codePointAt(0) >= a && c.codePointAt(0) <= b)), path);
    if (family !== "Liberation Sans") assert.notEqual(range, "U+0-10FFFF", path);
    return { family, path, sha256: hash, bytes: bytes.length };
  });
  return { bytes: Buffer.byteLength(svg), sha256: sha256(svg), embedded };
}
const profile = mkdtempSync(join(tmpdir(), "jw-distribution-renderer-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));

app.whenReady().then(async () => {
  const path = process.argv[2];
  const requests = [];
  const externals = [];
  const errors = [];
  const localDirs = [process.argv[2], process.argv[3]].filter(Boolean).map((dir) => pathToFileURL(`${dir}/`).href);
  session.defaultSession.webRequest.onBeforeRequest((detail, callback) => {
    requests.push(detail.url);
    const allowed = /^(data|blob):/.test(detail.url) || localDirs.some((prefix) => detail.url.startsWith(prefix));
    if (!allowed) externals.push(detail.url);
    callback({ cancel: !allowed });
  });
  const window = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { backgroundThrottling: false } });
  window.webContents.on("console-message", (event) => { if (event.level === "error") errors.push(event.message); });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  await window.loadFile(join(path, "tests/fixtures/renderer-distribution.html"));
  const run = (code) => window.webContents.executeJavaScript(code, true);
  await run(`new Promise((resolve, reject) => { let ticks=0; const timer=setInterval(() => {
    if (document.querySelector('.excalidraw canvas')) { clearInterval(timer); resolve(); }
    if (++ticks > 100) { clearInterval(timer); reject(new Error('whiteboard did not mount')); }
  }, 100); })`);
  const board = await run(`(async()=>{ for(let n=0;n<30;n++){const result=await distributionFixture.board();if(result)return result;await new Promise(r=>setTimeout(r,100));} throw Error('scene never restored'); })()`);
  assert.deepEqual(board.families, [1, 2, 3, 5, 6, 7, 8, 9]);
  assert.deepEqual(board.reopened, board.families);
  assert.deepEqual(board.png, [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(board.cjk > 0);
  assert.deepEqual(board.faces.map(([name, state]) => [name.replace(/^"|"$/g, ""), state]), [["Liberation Sans", "loaded"]]);
  assert.ok(process.argv[3], "production renderer path required");
  const production = await run(`(async () => {
    const src = ${JSON.stringify(pathToFileURL(join(process.argv[3], "whiteboard.html")).href)};
    const wait = async (test) => { for (let n=0;n<120;n++) { if (test()) return; await new Promise(r=>setTimeout(r,50)); } throw Error('production iframe timed out'); };
    async function open(scene) {
      const output = {};
      const iframe = document.createElement('iframe');
      iframe.__juggleworkWhiteboard = { context: { whiteboardId: 'fixture', title: 'Fixture', theme: 'light', mode: 'local', scene },
        save: async () => {}, publish() { output.ready = true; }, fail(message) { throw Error(message); }, setFlush() {},
        async exportFile(kind, data) { output[kind] = data; return { saved: true }; } };
      iframe.width = '900'; iframe.height = '700'; iframe.src = src;
      document.body.append(iframe);
      await wait(() => output.ready && iframe.contentDocument.querySelector('.excalidraw canvas'));
      const doc = iframe.contentDocument;
      const [png, source] = doc.querySelectorAll('.whiteboard-bar button');
      await wait(() => { if (output.excalidraw && JSON.parse(output.excalidraw).elements.length) return true; source.click(); return false; });
      return { iframe, doc, png, output };
    }
    const first = await open(distributionFixture.initialScene);
    first.png.click(); await wait(() => !!first.output.png);
    const png = new Uint8Array(Array.from(atob(first.output.png), c=>c.charCodeAt(0)));
    const image = await createImageBitmap(new Blob([png], {type:'image/png'}));
    const dimensions = [image.width, image.height]; image.close();
    first.iframe.remove();
    const reopened = await open(first.output.excalidraw);
    const faces = await reopened.doc.fonts.load('24px "Liberation Sans"', 'Legacy naïve Ω');
    const elements = output => JSON.parse(output.excalidraw).elements.map(({id,fontFamily,text}) => ({id,fontFamily,text}));
    const reopenedElements = elements(reopened.output);
    reopened.iframe.remove();
    const mixed = await open(distributionFixture.mixedScene);
    const mixedWindow = mixed.iframe.contentWindow;
    let svg;
    // Exercise the actual menu action in production. Intercept only the OS
    // clipboard boundary so the active user's clipboard is not touched.
    Object.defineProperty(mixedWindow.navigator.clipboard, 'writeText', { value: async text => { svg = text; } });
    const canvas = mixed.doc.querySelector('.excalidraw canvas.interactive') || mixed.doc.querySelector('.excalidraw canvas');
    canvas.dispatchEvent(new mixedWindow.MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:380, clientY:300, button:2 }));
    const menuItem = () => [...mixed.doc.querySelectorAll('button, [role="menuitem"]')].find(el => /复制为 SVG 到剪贴板|Copy.*as SVG/i.test(el.textContent));
    await wait(menuItem); menuItem().click(); await wait(() => !!svg);
    mixed.iframe.remove();
    return { first: elements(first.output), reopened: reopenedElements, png: Array.from(png.slice(0,8)),
      pngDimensions: dimensions, legacyFace: faces[0]?.status, svg };
  })()`);
  assert.deepEqual(production.first.map(({ fontFamily }) => fontFamily), board.families);
  assert.deepEqual(production.reopened, production.first);
  assert.deepEqual(production.png, board.png);
  assert.ok(production.pngDimensions.every((n) => n > 0));
  assert.equal(production.legacyFace, "loaded");
  const svgCopy = verifyCopiedSvg(production.svg, process.argv[3]);
  delete production.svg;
  await run("distributionFixture.chat()");
  await run(`new Promise((resolve, reject) => { let ticks=0; const timer=setInterval(() => {
    if (document.querySelector('#root > div')?.shadowRoot?.querySelector('.tyn-toolbar-icon')) { clearInterval(timer); resolve(); }
    if (++ticks > 100) { clearInterval(timer); reject(new Error('chat did not mount')); }
  }, 100); })`);
  const chat = await run(`(async () => {
    const scope=document.querySelector('#root > div').shadowRoot;
    const emoji=scope.querySelector('button[aria-label="表情"]'), attach=scope.querySelector('button[aria-label="发送文件"]');
    const retry=scope.querySelector('button[aria-label="发送失败，点击重试"]');
    let choseFile=0; scope.querySelector('input[type=file]').addEventListener('click', (event)=>{event.preventDefault();choseFile++;});
    const visible=(el)=>{const svg=el?.querySelector('svg');return !!svg && svg.getBoundingClientRect().width>0 && svg.getAttribute('aria-hidden')==='true';};
    emoji.focus(); emoji.click(); attach.click(); retry.click();
    await new Promise(r=>requestAnimationFrame(r));
    return {emoji:visible(emoji),attach:visible(attach),focused:scope.activeElement===emoji,opened:emoji.getAttribute('aria-expanded'),choseFile,
      retry:visible(retry),resent:distributionFixture.calls.includes('resend'),read:visible(scope.querySelector('[role="img"][aria-label="已读"]'))};
  })()`);
  assert.deepEqual(chat, { emoji: true, attach: true, focused: true, opened: "true", choseFile: 1, retry: true, resent: true, read: true });
  const extraChat = await run(`(async () => {
    const frame = () => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const scope = document.querySelector('#root > div').shadowRoot;
    scope.querySelector('.jw-im-message').dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, composed:true, clientX:250, clientY:180 }));
    await frame();
    const reply = scope.querySelector('.jw-im-message-menu svg.lucide-reply');
    if (!reply) throw Error('message menu reply missing');
    const replyIcon = reply.getBoundingClientRect().width > 0 && reply.getAttribute('aria-hidden') === 'true';
    reply.closest('button').click();
    await frame();
    const replied = distributionFixture.calls.includes('reply') && scope.querySelector('.jw-im-composer-message-panels').textContent.includes('fixture message');
    distributionFixture.contacts(); await frame();
    const add = scope.querySelector('.jw-im-list-add');
    if (!add) throw Error('contact add button missing');
    add.click(); await frame();
    const create = scope.querySelector('.jw-im-list-add-menu button');
    if (!create) throw Error('create group action missing');
    create.click(); await frame();
    const contact = scope.querySelector('button.jw-im-create-group-contact');
    if (!contact) throw Error('group contact missing: ' + scope.textContent.slice(-500));
    const empty = contact.querySelector('.jw-im-checkbox-empty').getBoundingClientRect().width === 18 && contact.getAttribute('aria-pressed') === 'false';
    contact.click(); await frame();
    const checked = contact.querySelector('.jw-im-checkbox-checked').getBoundingClientRect().width === 18 && contact.getAttribute('aria-pressed') === 'true';
    return { replyIcon, replied, empty, checked };
  })()`);
  assert.deepEqual(extraChat, { replyIcon: true, replied: true, empty: true, checked: true });
  assert.ok(requests.some((url) => url.endsWith("/Arimo/Arimo-Regular.woff2")));
  assert.ok(!requests.some((url) => /LiberationSans-Regular|iconfont|4376445|subset-(?:worker|shared)\.chunk/i.test(url)));
  assert.deepEqual(externals, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ families: board.families, localCjkFaces: board.cjk, production, svgCopy, chat: { ...chat, ...extraChat }, requests: requests.length, externals, errors }, null, 2));
  app.quit();
}).catch((error) => { console.error(error); rmSync(profile, { recursive: true, force: true }); app.exit(1); });
