import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import { downloadHtml, isPublicIPv4, planPublicRequest, publicPageUrl, SpaShellError, summarizePublicHtml } from "./web-clone-collector.mjs";
import { renderAssetUrl } from "./web-clone-render.mjs";

test("only plain public HTTPS page URLs are accepted", () => {
  assert.equal(publicPageUrl("https://tokenkey.dev").href, "https://tokenkey.dev/");
  assert.equal(publicPageUrl("https://www.example.com/about-us").pathname, "/about-us");
  for (const url of ["http://example.com", "file:///tmp/page", "https://localhost", "https://foo.internal", "https://127.0.0.1", "https://[::1]", "https://0x7f000001", "https://example.com:443", "https://user@example.com", "https://example.com/a?x=y", "https://example.com/a#b", "https://example.com/%6cogin", "https://example.com/login/../about", "https://example.com/en/reset-password", "https://example.com/api/v1", "https://example.com/p/billing"]) {
    assert.throws(() => publicPageUrl(url), undefined, url);
  }
});

test("special and private addresses fail closed; socket lookup uses only the approved address", async () => {
  const blocked = ["0.0.0.0", "10.0.0.2", "100.64.1.2", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.0.0.1", "192.0.2.5", "192.168.0.1", "198.18.0.1", "198.51.100.4", "203.0.113.2", "224.0.0.1", "255.255.255.255", "::ffff:127.0.0.1"];
  for (const address of blocked) assert.equal(isPublicIPv4(address), false, address);
  const url = "https://www.example.com/";
  const approved = { address: "93.184.216.34", family: 4 };
  await assert.rejects(planPublicRequest(url, async () => [approved, { address: "10.0.0.2", family: 4 }]), /公网 IPv4/);
  await assert.rejects(planPublicRequest(url, async () => []), /公网 IPv4/);
  await assert.rejects(planPublicRequest(url, () => new Promise(() => {}), AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  let lookups = 0;
  const plan = await planPublicRequest(url, async () => { lookups++; return [approved]; });
  plan.options.lookup("www.example.com", {}, (error, address, family) => { assert.ifError(error); assert.equal(address, approved.address); assert.equal(family, 4); });
  plan.options.lookup("other.example.com", {}, (error) => assert.ok(error));
  assert.equal(lookups, 1);
  assert.equal(plan.options.method, "GET");
  assert.equal(plan.options.headers.Cookie, undefined);
});

test("collects bounded text, not markup, source scripts, or form pages", () => {
  const html = '<title>About</title><body><h1>About</h1><script>secret script</script><img src="https://example.com/p.png"><p>Public text https://example.com/resource</p></body>';
  assert.deepEqual(summarizePublicHtml(html), { title: "About", headings: [{ level: 1, text: "About" }], text: "About Public text" });
  assert.equal(summarizePublicHtml(`<body>${"a".repeat(5000)}</body>`).text.length, 4500);
  for (const raw of ['<body><form><input type="password"></form></body>', '<body><iframe src="x"></iframe></body>', '<meta http-equiv="refresh"><body>Public</body>', '<title>登录账号</title><body>Example</body>', '<body><div id="app"></div></body>']) {
    assert.throws(() => summarizePublicHtml(raw));
  }
});

test("accepts one bounded HTML response and never follows redirects", async () => {
  const plan = { url: new URL("https://www.example.com/"), options: { method: "GET" } };
  let requests = 0;
  const reply = (statusCode, headers, chunks) => (url, options, receive) => {
    requests++;
    assert.equal(url.href, plan.url.href);
    assert.equal(options.rejectUnauthorized, true);
    return Object.assign(new EventEmitter(), { end: () => receive(Object.assign(Readable.from(chunks), { statusCode, headers })) });
  };
  const html = "<body><h1>Public exhibit</h1></body>";
  const contentType = { "content-type": "text/html" };
  assert.equal(summarizePublicHtml(await downloadHtml(plan, reply(200, contentType, [Buffer.from(html)]))).text, "Public exhibit");
  await assert.rejects(downloadHtml(plan, reply(302, { location: "https://elsewhere.example.com/" }, [])), /不跟随重定向/);
  await assert.rejects(downloadHtml(plan, reply(200, { "content-type": "application/json" }, [])), /只支持未压缩/);
  await assert.rejects(downloadHtml(plan, reply(200, { ...contentType, "content-encoding": "gzip" }, [])), /只支持未压缩/);
  await assert.rejects(downloadHtml(plan, reply(200, contentType, [Buffer.alloc(512 * 1024), Buffer.from("x")])), /大小限制/);
  assert.equal(requests, 5);
});

test("only an unambiguous SPA shell requests rendered collection", () => {
  const shell = '<body><div id="app"></div><script type="module" src="/app.js"></script></body>';
  assert.throws(() => summarizePublicHtml(shell), SpaShellError);
  for (const html of ['<body><div id="app"></div></body>', `<title>登录账号</title>${shell}`, shell.replace('</body>', '<input></body>')]) {
    assert.throws(() => summarizePublicHtml(html), error => !(error instanceof SpaShellError));
  }
});

test("only same-origin virtual JS and CSS requests map to source assets", () => {
  const origin = 'https://fixture.web-clone.invalid';
  const source = new URL('https://www.example.com/home');
  assert.equal(renderAssetUrl(`${origin}/assets/site.js`, origin, source, 'script'), 'https://www.example.com/assets/site.js');
  for (const [url, type] of [[`${origin}/assets/site.js`, 'xhr'], [`${origin}/home`, 'subFrame'], [`${origin}/site.css?x=1`, 'stylesheet'], ['https://www.example.com/assets/site.js', 'script']]) {
    assert.equal(renderAssetUrl(url, origin, source, type), null);
  }
});
