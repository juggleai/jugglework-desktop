import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Resolver } from "node:dns/promises";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { Readable, PassThrough } from "node:stream";
import { openReferenceUrl } from "./ingest-url.js";

const url = "https://media.example/clip?token=private-query";
const error = "motion_reference_url_unavailable";
const sizeLimit = 64 * 1024 * 1024;
const mp4 = Buffer.from("000000146674797069736f6d000000006d703432000000086d646174", "hex");
const signal = () => new AbortController().signal;
const ipv4 = "93.184.215.14";
const ipv6 = "2606:4700::1111";

function body(chunks: Buffer[] = [mp4], headers: IncomingMessage["headers"] = { "content-type": "video/mp4" }, statusCode = 200) {
  return Object.assign(Readable.from(chunks), { headers, statusCode });
}

function stalled() {
  return Object.assign(new PassThrough(), { headers: { "content-type": "video/mp4" }, statusCode: 200 });
}

let steps: Array<Readable | Error | null>;
let calls: https.RequestOptions[];
let destroyed: number;
let a: ReturnType<typeof mockA>;
let aaaa: ReturnType<typeof mockAAAA>;
let cancelDns: ReturnType<typeof mockDnsCancel>;
let request: ReturnType<typeof mockRequest>;

// The importer uses only the no-TTL overloads.
const dns = Resolver.prototype as { resolve4(hostname: string): Promise<string[]>; resolve6(hostname: string): Promise<string[]> };
const mockA = () => spyOn(dns, "resolve4").mockImplementation(async () => [ipv4]);
const mockAAAA = () => spyOn(dns, "resolve6").mockImplementation(async () => []);
const mockDnsCancel = () => spyOn(Resolver.prototype, "cancel").mockImplementation(() => {});
const mockRequest = () => spyOn(https, "request").mockImplementation(((options: https.RequestOptions, deliver: (response: IncomingMessage) => void) => {
  calls.push(options);
  const result = steps.shift();
  return Object.assign(new EventEmitter(), {
    end(this: EventEmitter) {
      if (result instanceof Error) this.emit("error", result);
      else if (result) deliver(result as unknown as IncomingMessage);
      return this;
    },
    destroy() { destroyed++; },
  });
}) as typeof https.request);

beforeEach(() => {
  steps = [];
  calls = [];
  destroyed = 0;
  a = mockA();
  aaaa = mockAAAA();
  cancelDns = mockDnsCancel();
  request = mockRequest();
});

afterEach(() => {
  a.mockRestore();
  aaaa.mockRestore();
  cancelDns.mockRestore();
  request.mockRestore();
});

test("connects each redirect to its checked literal, with original Host and TLS identity and no credentials or proxy", async () => {
  a.mockImplementation(async (name) => name === "media.example." ? [ipv4] : []);
  aaaa.mockImplementation(async (name) => name === "cdn.example." ? [ipv6] : []);
  const redirect = body([], { location: "https://cdn.example:8443/final", "set-cookie": ["sid=ignored"] }, 302);
  steps.push(redirect, body([mp4.subarray(0, 5), mp4.subarray(5)], { "content-type": "application/octet-stream" }));
  const result = await openReferenceUrl(url, signal());
  expect(Buffer.from(await new Response(result).arrayBuffer())).toEqual(mp4);
  expect(redirect.destroyed).toBe(true);
  expect(destroyed).toBe(2);
  expect(a.mock.calls).toEqual([["media.example."], ["cdn.example."]]);
  expect(calls).toMatchObject([
    { hostname: ipv4, family: 4, servername: "media.example", rejectUnauthorized: true, path: "/clip?token=private-query", headers: { Host: "media.example" } },
    { hostname: ipv6, family: 6, servername: "cdn.example", rejectUnauthorized: true, port: "8443", path: "/final", headers: { Host: "cdn.example:8443" } },
  ]);
  expect(calls[0]?.agent).not.toBe(https.globalAgent);
  expect(calls[0]?.agent).not.toBe(calls[1]?.agent);
  for (const call of calls) {
    expect((call.agent as https.Agent & { options: { proxyEnv: object } }).options.proxyEnv).toEqual({});
    expect(call.auth).toBeUndefined();
    expect(Object.keys(call.headers ?? {}).map((name) => name.toLowerCase()).sort()).toEqual(["accept", "accept-encoding", "connection", "host"]);
  }
});

test.each([
  "http://media.example/clip", "https://user:pass@media.example/clip",
  "https://localhost./clip", "https://127.0.0.1/clip", "https://[::1]/clip",
  "https://[::ffff:127.0.0.1]/clip", "https://169.254.169.254/clip", "https://168.63.129.16/clip",
  "https://[64:ff9b::7f00:1]/clip", "https://192.0.2.9/clip", "https://[2001:db8::1]/clip",
])("rejects an unsafe URL before dialing: %s", async (input) => {
  await expect(openReferenceUrl(input, signal())).rejects.toThrow(error);
  expect(calls).toHaveLength(0);
});

test("rechecks even a relative redirect and rejects mixed DNS answers", async () => {
  a.mockResolvedValueOnce([ipv4]).mockResolvedValueOnce([ipv4, "10.0.0.4"]);
  const redirect = body([], { location: "/next" }, 307);
  steps.push(redirect);
  await expect(openReferenceUrl(url, signal())).rejects.toThrow(error);
  expect(a).toHaveBeenCalledTimes(2);
  expect(calls).toHaveLength(1);
  expect(redirect.destroyed).toBe(true);
});

test.each(["http://cdn.example/a", "https://user@cdn.example/a", "https://[fc00::2]/a", ""])(
  "rejects a disallowed redirect and discards its body: %s", async (location) => {
    const redirect = body([], { location }, 302);
    steps.push(redirect);
    await expect(openReferenceUrl(url, signal())).rejects.toThrow(error);
    expect(calls).toHaveLength(1);
    expect(redirect.destroyed).toBe(true);
  },
);

test("stops after five redirects and destroys every hop", async () => {
  steps.push(...Array.from({ length: 7 }, () => body([], { location: "/again" }, 308)));
  await expect(openReferenceUrl(url, signal())).rejects.toThrow(error);
  expect(calls).toHaveLength(6);
  expect(destroyed).toBe(6);
});

test.each([
  { payload: mp4, headers: { "content-type": "text/html" } },
  { payload: mp4, headers: { "content-type": "application/vnd.apple.mpegurl" } },
  { payload: Buffer.from("<!DOCTYPE html><html>not a video"), headers: { "content-type": "video/mp4" } },
  { payload: Buffer.from("#EXTM3U\n#EXTINF:5\nsegment.mp4"), headers: {} },
  { payload: Buffer.from("<MPD><Period/></MPD>"), headers: {} },
  { payload: mp4.subarray(0, 17), headers: {} },
  { payload: mp4, headers: { "content-encoding": "gzip" } },
  { payload: mp4, headers: { "content-length": String(sizeLimit + 1) } },
  { payload: mp4, headers: { "content-range": "bytes 0-27/100" }, status: 206 },
])("rejects an invalid or non-MP4 response before returning a stream ($headers)", async ({ payload, headers, status }) => {
  const response = body([payload], headers, status);
  steps.push(response);
  await expect(openReferenceUrl(url, signal())).rejects.toThrow(error);
  expect(response.destroyed).toBe(true);
  expect(destroyed).toBe(1);
});

test.each([0, 1])("enforces 64 MiB against actual body bytes without Content-Length (overage %i)", async (overage) => {
  const chunk = Buffer.alloc(1024 * 1024);
  const chunks = [mp4, ...Array<Buffer>(63).fill(chunk), chunk.subarray(0, chunk.length - mp4.length)];
  if (overage) chunks.push(Buffer.alloc(overage));
  steps.push(body(chunks));
  const reader = (await openReferenceUrl(url, signal())).getReader();
  let total = 0;
  while (total < sizeLimit) total += (await reader.read()).value!.byteLength;
  expect(total).toBe(sizeLimit);
  if (overage) await expect(reader.read()).rejects.toThrow(error);
  else expect((await reader.read()).done).toBe(true);
  expect(destroyed).toBe(1);
});

test("rejects a truncated response with a declared length", async () => {
  steps.push(body([mp4], { "content-length": String(mp4.length + 10) }));
  const stream = await openReferenceUrl(url, signal());
  await expect(new Response(stream).arrayBuffer()).rejects.toThrow(error);
  expect(destroyed).toBe(1);
});

test("aborts stalled DNS and preserves no caller or network error details", async () => {
  const controller = new AbortController();
  a.mockImplementation(() => new Promise(() => {}));
  const pending = openReferenceUrl(url, controller.signal);
  controller.abort(new Error(url));
  await expect(pending).rejects.toEqual(new Error(error));
  expect(cancelDns).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(0);
});

test("a request failure exposes only the generic error", async () => {
  steps.push(new Error(url));
  await expect(openReferenceUrl(url, signal())).rejects.toEqual(new Error(error));
  expect(destroyed).toBe(1);
});

test("aborts a request waiting for headers after closing the previous hop", async () => {
  const controller = new AbortController();
  const redirect = body([], { location: "/next" }, 301);
  steps.push(redirect, null);
  const pending = openReferenceUrl(url, controller.signal);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(calls).toHaveLength(2);
  controller.abort();
  await expect(pending).rejects.toThrow(error);
  expect(redirect.destroyed).toBe(true);
  expect(destroyed).toBe(2);
});

test.each(["abort", "cancel", "timeout", "body error"])("cleans up a stalled body on %s", async (mode) => {
  const controller = new AbortController();
  const response = stalled();
  response.write(mp4);
  steps.push(response);
  let expire: (() => void) | undefined;
  const schedule = globalThis.setTimeout;
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => {
    if (ms === 60_000) expire = callback;
    return schedule(callback, ms);
  }) as typeof setTimeout);
  try {
    const reader = (await openReferenceUrl(url, controller.signal)).getReader();
    expect(Buffer.from((await reader.read()).value!)).toEqual(mp4);
    const pending = reader.read();
    if (mode === "cancel") {
      await reader.cancel(url);
      expect((await pending).done).toBe(true);
    } else {
      if (mode === "abort") controller.abort(new Error(url));
      else if (mode === "timeout") expire!();
      else response.destroy(new Error(url));
      await expect(pending).rejects.toEqual(new Error(error));
    }
    expect(response.destroyed).toBe(true);
    expect(destroyed).toBe(1);
  } finally {
    timer.mockRestore();
  }
});
