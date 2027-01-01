import { randomUUID } from "node:crypto";
import { app, session, WebContentsView } from "electron";

// Static program only. The encoded file arrives as a binary response from the
// private session, never as source text, HTML, a filesystem path or a data URL.
const decodeFrame = `
(async () => {
  const response = await fetch('/input', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error();
  const type = response.headers.get('Content-Type');
  const decoder = new ImageDecoder({ type, data: await response.arrayBuffer() });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    if (!track || track.animated || track.frameCount !== 1) throw new Error();
    const { image, complete } = await decoder.decode({ frameIndex: 0, completeFramesOnly: true });
    try {
      if (!complete) throw new Error();
      return { format: type.slice(6), width: image.codedWidth, height: image.codedHeight };
    } finally { image.close(); }
  } finally { decoder.close(); }
})()`;

/** Electron main-process callback for readThreeDImage, after its container and dimension checks. */
export async function decodeThreeDImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 6 * 1024 * 1024) throw new Error("invalid_3d_image");
  const data = Buffer.from(bytes);
  const type = data.toString("hex", 0, 8) === "89504e470d0a1a0a" ? "image/png"
    : data.toString("hex", 0, 3) === "ffd8ff" ? "image/jpeg"
    : data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : null;
  if (!type) throw new Error("invalid_3d_image");

  await app.whenReady();
  const isolated = session.fromPartition(`three-d-image-${randomUUID()}`, { cache: false });
  const origin = "https://three-d-image.invalid";
  const allowed = ({ url, method }) => method === "GET" && (url === `${origin}/` || url === `${origin}/input`);
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !allowed(details) }));
  isolated.protocol.handle("https", request => {
    if (!allowed(request)) return new Response(null, { status: 403 });
    const input = request.url === `${origin}/input`;
    return new Response(input ? data : "<!doctype html><title>Decode</title>", { headers: {
      "Content-Type": input ? type : "text/html",
      "Content-Security-Policy": "default-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
    } });
  });
  let view, timer;
  try {
    view = new WebContentsView({ webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, webviewTag: false, disableDialogs: true, spellcheck: false,
    } });
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    const failed = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error()), 15000);
      contents.once("render-process-gone", () => reject(new Error()));
    });
    const decode = async () => {
      await contents.loadURL(`${origin}/`);
      return contents.executeJavaScript(decodeFrame);
    };
    const result = await Promise.race([decode(), failed]);
    if (result?.format !== type.slice(6) || ![result.width, result.height].every(n => Number.isInteger(n) && n >= 128 && n <= 5000)) {
      throw new Error();
    }
    return result;
  } catch {
    throw new Error("invalid_3d_image");
  } finally {
    clearTimeout(timer);
    try {
      if (view && !view.webContents.isDestroyed()) {
        await new Promise((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error("3d_decoder_close_timeout")), 2000);
          view.webContents.once("destroyed", () => { clearTimeout(deadline); resolve(); });
          view.webContents.close();
        });
      }
    } finally {
      isolated.protocol.unhandle("https");
    }
  }
}
