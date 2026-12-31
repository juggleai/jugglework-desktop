import { lookup } from "node:dns/promises";
import { request, Agent } from "node:https";
import { isIPv4 } from "node:net";
import { writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 512 * 1024;
const BLOCKED_PATH = /(?:^|[-_./])(?:api|auth|oauth\d*|sso|login|log[-_]?in|signin|sign[-_]?up|register|registration|account|accounts|admin|dashboard|console|password|reset|checkout|billing|pay|payment|captcha|token|keys?|wallet)(?=$|[-_./])/i;

export function publicPageUrl(raw) {
  // Only plain DNS hostnames and unescaped public page paths; no query data.
  if (typeof raw !== "string" || raw.length > 2048 || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(raw)) {
    throw new Error("只支持不带端口、查询参数或凭据的 HTTPS 公开页面地址");
  }
  const url = new URL(raw);
  const host = url.hostname;
  if (isIPv4(host) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:localhost|local|internal|lan|home|test|invalid|example|onion)$/.test(host) || host.endsWith(".home.arpa")) {
    throw new Error("只支持公网域名");
  }
  const pathStart = raw.indexOf("/", 8);
  if ((pathStart !== -1 && BLOCKED_PATH.test(raw.slice(pathStart))) || BLOCKED_PATH.test(url.pathname)) {
    throw new Error("不采集账号、管理、支付或 API 路径");
  }
  return url;
}

export function isPublicIPv4(address) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** @param {(host: string, options: import('node:dns').LookupAllOptions) => Promise<import('node:dns').LookupAddress[]>} [resolve] */
export async function planPublicRequest(raw, resolve = lookup, signal = AbortSignal.timeout(10_000)) {
  const url = publicPageUrl(raw);
  const addresses = await abortable(Promise.resolve().then(() => resolve(url.hostname, { family: 4, all: true })), signal);
  if (!addresses.length || addresses.some(({ address, family }) => family !== 4 || !isPublicIPv4(address))) {
    throw new Error("域名没有合规的公网 IPv4 解析结果");
  }
  const address = addresses[0].address;
  return { url, options: {
    method: "GET", family: 4, autoSelectFamily: false, signal,
    // Pin the actual socket lookup to the address already validated, retaining TLS hostname verification.
    lookup(host, options, done) {
      if (host !== url.hostname) return done(new Error("Unexpected DNS lookup"));
      if (options.all) return done(null, [{ address, family: 4 }]);
      done(null, address, 4);
    },
    headers: { Accept: "text/html", "Accept-Encoding": "identity", "User-Agent": "JuggleWork-PublicPage/1.0" },
  } };
}

/** @typedef {(url: URL, options: import('node:https').RequestOptions, receive: (res: import('node:http').IncomingMessage) => void) => {on: (event: 'error', listener: (error: Error) => void) => unknown, end: () => unknown}} PageSend */
/** @param {PageSend} [send] */
export function downloadHtml(plan, send = request) {
  return downloadPublicResource(plan, /^text\/html\b/i, MAX_BYTES, send);
}

/** @param {Awaited<ReturnType<typeof planPublicRequest>>} plan @param {PageSend} [send] */
export function downloadPublicResource(plan, allowedMime, limit, send = request) {
  const { url, options } = plan;
  // Explicit fresh direct agent: no shared cookies, proxy environment or socket reuse.
  const directOptions = { keepAlive: false, proxyEnv: {}, rejectUnauthorized: true };
  const agent = new Agent(directOptions);
  return new Promise((resolve, reject) => {
    const req = send(url, { ...options, agent, rejectUnauthorized: true }, (res) => {
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("HTML 响应中断")));
      const fail = (message) => { reject(new Error(message)); res.destroy(); };
      if (res.statusCode >= 300 && res.statusCode < 400) return fail("不跟随重定向，请提供最终的公开 HTTPS 地址");
      if (res.statusCode !== 200) return fail(`页面无法公开读取（HTTP ${res.statusCode}）`);
      const mime = res.headers["content-type"] ?? "";
      if (!allowedMime.test(mime) || (res.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity") {
        return fail("只支持未压缩的 HTML 响应");
      }
      if (Number(res.headers["content-length"]) > limit) return fail("响应超出采集大小限制");
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) return fail("响应超出采集大小限制");
        chunks.push(chunk);
      });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    req.end();
  }).finally(() => agent.destroy());
}

export class SpaShellError extends Error {}

export function publicEvidenceText(value, limit) {
  return value.replace(/<[^>]*>/g, " ").replace(/https?:\/\/[^\s<>]+/gi, " ")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

export function isSensitiveTitle(title) {
  return /^(?:(?:sign in|log in|login|sign up|register|checkout|payment|reset password|access denied|just a moment)(?:$|\s|[：:|—-])|登录|登陆|注册|找回密码|支付|验证)/i.test(title);
}

export function summarizePublicHtml(html) {
  // Conservative static heuristic, not an HTML sanitizer. Never return markup, URLs or scripts.
  const markup = html.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  if (/<\s*(?:form|input|textarea|iframe|object|embed)\b|<meta\b[^>]*http-equiv\s*=/i.test(markup)) {
    throw new Error("页面含表单、嵌入内容或跳转声明，不满足公开展示页采集边界");
  }
  const clean = publicEvidenceText;
  const body = markup.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1] ?? "";
  const text = clean(body, 4500);
  const title = clean(markup.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "", 180);
  if (!isSensitiveTitle(title) && !text && /^\s*<(?:div|main)\b[^>]*\bid\s*=\s*["'](?:app|root|__next|__nuxt)["'][^>]*>\s*<\/(?:div|main)>\s*$/i.test(body.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, " ")) &&
      /<script\b[^>]*\bsrc\s*=\s*["'][^"']+["']/i.test(html)) {
    throw new SpaShellError("检测到 SPA 空壳");
  }
  if (isSensitiveTitle(title) || !text || text.includes("\ufffd")) {
    throw new Error("未检测到受支持的公开静态正文；可改用用户提供的截图");
  }
  const headings = Array.from(body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi), (m) => ({ level: Number(m[1]), text: clean(m[2], 180) }))
    .filter((h) => h.text).slice(0, 30);
  return { title, headings, text };
}

export async function collectPublicPage(raw) {
  const plan = await planPublicRequest(raw);
  const evidence = summarizePublicHtml(await downloadHtml(plan));
  return { version: 1, source: plan.url.href, kind: "public-static-text", ...evidence };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [flag, url, ...extra] = process.argv.slice(2);
    const dir = process.env.JUGGLEWORK_ARTIFACT_DIR;
    if (flag !== "--url" || !url || extra.length || !dir || !isAbsolute(dir)) throw new Error("无效的采集参数或交付目录");
    const evidence = await collectPublicPage(url);
    await writeFile(join(dir, "website-evidence.json"), JSON.stringify(evidence, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    console.error(error instanceof Error ? error.message : "公开页面采集失败");
    process.exitCode = error instanceof SpaShellError ? 42 : 1;
  }
}
