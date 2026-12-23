import { randomUUID } from 'node:crypto';

const MIME = {
  script: /^(?:application|text)\/(?:javascript|ecmascript)(?:;|$)/i,
  stylesheet: /^text\/css(?:;|$)/i,
};

export function renderAssetUrl(raw, virtual, source, type) {
  const url = new URL(raw);
  const extension = type === 'script' ? /\.m?js$/i : /\.css$/i;
  if (!Object.hasOwn(MIME, type) || url.origin !== virtual || url.search || url.hash || !extension.test(url.pathname)) return null;
  return new URL(url.pathname, source).href;
}

// Execute in an isolated world so page scripts cannot replace the DOM APIs used for export.
function snapshot() {
  if (!document.body || document.querySelector('form, input, textarea, iframe, object, embed, meta[http-equiv="refresh" i]')) return null;
  const blocks = [];
  const nodes = document.querySelectorAll('header, nav, main, section, article, footer, h1, h2, h3, p, li, button');
  for (let i = 0; i < Math.min(nodes.length, 500) && blocks.length < 100; i++) {
    const e = nodes[i];
    if (!(e instanceof HTMLElement)) continue;
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    if (s.visibility !== 'visible' || s.display === 'none' || r.width <= 0 || r.height <= 0 || e.closest('[hidden],[aria-hidden="true"]')) continue;
    const tag = e.tagName.toLowerCase();
    blocks.push({ tag, text: /^(h[1-3]|p|li|button)$/.test(tag) ? e.innerText.slice(0, 300) : '',
      box: [r.x, r.y + scrollY, r.width, r.height].map(n => Math.round(n)),
      color: s.color, background: s.backgroundColor, fontSize: s.fontSize, fontWeight: s.fontWeight,
      lineHeight: s.lineHeight, display: s.display, gap: s.gap, maxWidth: s.maxWidth });
  }
  return { title: document.title.slice(0, 180), text: document.body.innerText.slice(0, 4500), blocks, viewport: [innerWidth, innerHeight] };
}

export async function renderPublicSpa({ raw, collector, electron, confirm, signal }) {
  const { publicPageUrl, planPublicRequest, downloadHtml, summarizePublicHtml, SpaShellError, downloadPublicResource, publicEvidenceText, isSensitiveTitle } = collector;
  const source = publicPageUrl(raw);
  // Recheck eligibility in the host. The caller cannot promote a refusal into a render request.
  const staticSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const html = await downloadHtml(await planPublicRequest(source.href, undefined, staticSignal));
  try { summarizePublicHtml(html); } catch (error) {
    if (!(error instanceof SpaShellError)) throw error;
    if (!await confirm(source.href)) throw new Error('用户未确认渲染采集');
    signal.throwIfAborted();
    return render(html);
  }
  throw new Error('只有明确的 SPA 空壳允许渲染采集');

  async function render(html) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    const id = randomUUID();
    const virtual = `https://${id}.web-clone.invalid`;
    const entry = `${virtual}${source.pathname}`;
    const isolated = electron.session.fromPartition(`web-clone-${id}`, { cache: false });
    const permits = new Map();
    let count = 0, bytes = 0;
    let contents, window;
    const onAbort = () => { if (contents && !contents.isDestroyed()) contents.close(); };
    const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    function response(body, mime, status = 200) {
      return new Response(body, { status, headers: { 'Content-Type': mime, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } });
    }
    try {
      // The synthetic origin is serviced by the protocol handler, never by Chromium sockets.
      await isolated.setProxy({ mode: 'fixed_servers', proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9', proxyBypassRules: '<-loopback>' });
      isolated.enableNetworkEmulation({ offline: true });
      isolated.setPermissionCheckHandler(() => false);
      isolated.setPermissionRequestHandler((_c, _p, cb) => cb(false));
      isolated.on('will-download', event => event.preventDefault());
      isolated.webRequest.onBeforeRequest((request, reply) => {
        const valid = !deadline.aborted && contents && request.webContentsId === contents.id && request.method === 'GET';
        if (valid && request.resourceType === 'mainFrame' && request.url === entry) return reply({ cancel: false });
        const asset = valid ? renderAssetUrl(request.url, virtual, source, request.resourceType) : null;
        if (!asset || count >= 48) return reply({ cancel: true });
        count++;
        permits.set(request.url, { asset, type: request.resourceType });
        reply({ cancel: false });
      });
      isolated.protocol.handle('https', async request => {
        if (deadline.aborted || request.method !== 'GET') return new Response(null, { status: 403 });
        if (request.url === entry) return response(html, 'text/html; charset=utf-8');
        const permit = permits.get(request.url);
        permits.delete(request.url);
        if (!permit) return new Response(null, { status: 403 });
        try {
          const body = await downloadPublicResource(await planPublicRequest(permit.asset, undefined, deadline), MIME[permit.type], 1024 * 1024);
          bytes += Buffer.byteLength(body);
          if (bytes > 12 * 1024 * 1024) return new Response(null, { status: 413 });
          return response(body, permit.type === 'script' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
        } catch { return new Response(null, { status: 404 }); }
      });
      window = new electron.BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true, webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        devTools: false, disableDialogs: true, backgroundThrottling: false, spellcheck: false,
      } });
      contents = window.webContents;
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) contents.on(name, event => event.preventDefault());
      deadline.addEventListener('abort', onAbort, { once: true });
      deadline.throwIfAborted();
      await contents.loadURL(entry);
      const desktop = await sample(1440, 900);
      window.setContentSize(390, 844);
      const narrow = await sample(390, 844);
      return { version: 1, kind: 'public-rendered-layout', source: source.href,
        ...desktop, samples: [desktop, narrow] };

      async function sample(width, height) {
        for (let i = 0; i < 12; i++) {
          deadline.throwIfAborted();
          const data = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `(${snapshot})()` }]);
          if (contents.getURL() !== entry || !data) throw new Error('渲染结果不满足公开展示页边界');
          if (data.blocks.some(block => /^h[1-3]$/.test(block.tag) && isSensitiveTitle(block.text.trim())) || isSensitiveTitle(data.title.trim())) throw new Error('不采集账号或支付页面');
          if (data.viewport[0] === width && data.viewport[1] === height && data.text.trim() && data.blocks.some(block => /^h[1-3]$/.test(block.tag))) {
            const blocks = data.blocks.map(block => ({ ...block, text: publicEvidenceText(block.text, 300) }));
            return { title: publicEvidenceText(data.title, 180), text: publicEvidenceText(data.text, 4500), viewport: data.viewport, blocks };
          }
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw new Error(`隔离渲染未获得 ${width}×${height} 的公开正文；页面可能依赖未允许的资源`);
      }
    } finally {
      deadline.removeEventListener('abort', onAbort);
      if (window && !window.isDestroyed()) window.destroy();
      await isolated.closeAllConnections();
      isolated.protocol.unhandle('https');
      await isolated.clearStorageData();
    }
  }
}
