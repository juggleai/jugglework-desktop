import { Resolver } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { isPublicMediaAddress } from "../protected-media-fetch.js";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TOTAL_TIMEOUT_MS = 60_000;
const MAX_FILE_TYPE_BOX = 4096;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MP4_TYPES = new Set(["video/mp4", "application/mp4", "application/octet-stream"]);
const MP4_BRAND = /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV)$/;

function failed(): Error {
  // Never expose URL parser, network, or caller-supplied abort details.
  return new Error("motion_reference_url_unavailable");
}

function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(failed());
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then(
      (value) => { signal.removeEventListener("abort", abort); resolve(value); },
      (error) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}

async function resolvePublic(hostname: string, signal: AbortSignal): Promise<string> {
  let addresses = [hostname];
  if (!isIP(hostname)) {
    if (!hostname.includes(".") || /(?:^|\.)(localhost|local|internal|home\.arpa)$/i.test(hostname)) throw failed();
    const resolver = new Resolver();
    const absent = (error: NodeJS.ErrnoException) => {
      if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
      throw error;
    };
    try {
      const answers = await waitFor(Promise.all([
        resolver.resolve4(`${hostname}.`).catch(absent), resolver.resolve6(`${hostname}.`).catch(absent),
      ]), signal);
      addresses = answers.flat();
    } finally {
      resolver.cancel();
    }
  }
  if (addresses.length === 0 || addresses.some((address) => {
    if (!isIP(address) || address.includes("%")) return true;
    const canonical = isIP(address) === 6 ? new URL(`https://[${address}]/`).hostname.slice(1, -1) : address;
    // Azure's platform virtual IP is not in an IANA private-use range.
    return canonical === "168.63.129.16" || !isPublicMediaAddress(canonical);
  })) throw failed();
  return addresses[0]!;
}

function pinnedRequest(url: URL, hostname: string, address: string) {
  // A fresh agent has no proxy environment or pooled connections. The socket
  // dials only the validated literal; TLS still verifies the URL's identity.
  const direct = { keepAlive: false, proxyEnv: {} };
  const agent = new https.Agent(direct);
  let request: ReturnType<typeof https.request> | undefined;
  let message: IncomingMessage | undefined;
  let closed = false;
  const destroy = () => {
    closed = true;
    message?.destroy();
    request?.destroy();
    agent.destroy();
  };
  const response = new Promise<IncomingMessage>((resolve, reject) => {
    request = https.request({
      agent, hostname: address, family: isIP(address), port: url.port || 443,
      servername: isIP(hostname) ? "" : hostname, rejectUnauthorized: true,
      checkServerIdentity: (_, certificate) => checkServerIdentity(hostname, certificate),
      method: "GET", path: `${url.pathname}${url.search}`,
      headers: { Host: url.host, Accept: "video/mp4", "Accept-Encoding": "identity", Connection: "close" },
    }, (incoming) => {
      // Handle errors even before the consumer starts to iterate the body.
      incoming.on("error", () => {});
      if (closed) {
        incoming.destroy();
        return;
      }
      message = incoming;
      resolve(incoming);
    });
    request.on("error", () => {
      message?.destroy(failed());
      reject(failed());
    });
    request.once("close", () => reject(failed()));
    request.end();
  });
  return { response, destroy };
}

function verifyHeaders(response: IncomingMessage): number | undefined {
  const { headers } = response;
  const mime = headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (response.statusCode !== 200 || headers["content-range"] !== undefined ||
      (mime !== undefined && !MP4_TYPES.has(mime)) ||
      (headers["content-encoding"] !== undefined && headers["content-encoding"].trim().toLowerCase() !== "identity")) {
    throw failed();
  }
  const raw = headers["content-length"];
  if (raw === undefined) return undefined;
  const length = Number(raw);
  if (!/^\d+$/.test(raw) || length < 16 || length > MAX_BYTES) throw failed();
  return length;
}

export async function openReferenceUrl(input: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const lifetime = new AbortController();
  const timer = setTimeout(() => lifetime.abort(), TOTAL_TIMEOUT_MS);
  const operation = AbortSignal.any([signal, lifetime.signal]);
  let destroy: (() => void) | undefined;
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const finish = () => {
    clearTimeout(timer);
    operation.removeEventListener("abort", abort);
    lifetime.abort();
    output = undefined;
    const cleanup = destroy;
    destroy = undefined;
    cleanup?.();
  };
  const abort = () => {
    output?.error(failed());
    finish();
  };
  operation.addEventListener("abort", abort, { once: true });

  try {
    let url = new URL(input);
    let response: IncomingMessage;
    for (let redirects = 0; ; redirects++) {
      operation.throwIfAborted();
      if (url.protocol !== "https:" || url.username || url.password || url.port === "0") throw failed();
      const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
      const address = await resolvePublic(hostname, operation);
      operation.throwIfAborted();
      const hop = pinnedRequest(url, hostname, address);
      destroy = hop.destroy;
      response = await waitFor(hop.response, operation);
      if (!REDIRECT_CODES.has(response.statusCode ?? 0)) break;
      const location = response.headers.location;
      destroy();
      destroy = undefined;
      if (!location || redirects === MAX_REDIRECTS) throw failed();
      url = new URL(location, url);
    }

    const length = verifyHeaders(response);
    const iterator = response[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
    let received = 0;
    const next = async () => {
      operation.throwIfAborted();
      const item = await waitFor(iterator.next(), operation);
      operation.throwIfAborted();
      if (item.done) {
        if (length !== undefined && received !== length) throw failed();
        return undefined;
      }
      received += item.value.byteLength;
      if (received > MAX_BYTES || (length !== undefined && received > length)) throw failed();
      return item.value;
    };

    // Sniff a bounded ISO BMFF file-type box before exposing any bytes. A
    // MIME label alone does not distinguish a direct file from a share page.
    const prefix = Buffer.alloc(MAX_FILE_TYPE_BOX);
    let filled = 0;
    let target = 8;
    let tail: Uint8Array | undefined;
    while (filled < target) {
      const chunk = await next();
      if (!chunk) throw failed();
      const take = Math.min(chunk.byteLength, prefix.length - filled);
      prefix.set(chunk.subarray(0, take), filled);
      filled += take;
      if (filled >= 8) {
        target = prefix.readUInt32BE(0);
        if (target < 16 || target > MAX_FILE_TYPE_BOX || target % 4 !== 0 ||
            prefix.toString("latin1", 4, 8) !== "ftyp") throw failed();
      }
      if (take < chunk.byteLength) tail = chunk.subarray(take);
    }
    let mp4 = MP4_BRAND.test(prefix.toString("latin1", 8, 12));
    for (let i = 16; !mp4 && i < target; i += 4) mp4 = MP4_BRAND.test(prefix.toString("latin1", i, i + 4));
    if (!mp4) throw failed();
    operation.throwIfAborted();

    let first: Uint8Array | undefined = prefix.subarray(0, filled);
    return new ReadableStream<Uint8Array>({
      start(controller) { output = controller; },
      async pull(controller) {
        try {
          if (first) {
            controller.enqueue(first);
            first = undefined;
          } else if (tail) {
            controller.enqueue(tail);
            tail = undefined;
          } else {
            const chunk = await next();
            if (operation.aborted) return; // The stream was cancelled or already errored.
            if (chunk) controller.enqueue(chunk);
            else { controller.close(); finish(); }
          }
        } catch {
          if (!operation.aborted) controller.error(failed());
          finish();
        }
      },
      cancel() { finish(); },
    }, { highWaterMark: 0 });
  } catch {
    finish();
    throw failed();
  }
}
