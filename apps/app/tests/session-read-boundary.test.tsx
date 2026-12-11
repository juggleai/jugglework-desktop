import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SessionReadBoundary } from "../src/react-app/shell/session-read-boundary";

const defaultOrigin = "http://127.0.0.1:54321";
const capabilityPath = "/workspace/candidate/session-read-capabilities";
const snapshotPath = "/workspace/candidate/sessions/current/snapshot?limit=100";
const capability = () => Response.json({ mode: "product-snapshot" });

function snapshot(id: string, text: string, type: "busy" | "idle") {
  return Response.json({ item: {
    session: { id, title: `Session ${id}` },
    status: { type },
    messages: [{
      info: { id: "reply", sessionID: id, role: "assistant" },
      parts: [{ id: "p", messageID: "reply", sessionID: id, type: "text", text }],
    }],
    todos: [],
    messagePage: { hasOlder: true, olderCursor: "opaque" },
  } });
}

let tree: ReactTestRenderer | undefined;
let previousWindow: PropertyDescriptor | undefined;
let previousAct: PropertyDescriptor | undefined;
let events: EventTarget;
let desktopCalls: string[];
let requests: Request[];
let legacyMounts: number;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let respond: (request: Request) => Promise<Response> | Response;
let info: () => unknown;

function Legacy() {
  useEffect(() => { legacyMounts += 1; }, []);
  return <p>legacy session</p>;
}

beforeEach(() => {
  previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  events = new EventTarget();
  desktopCalls = [];
  requests = [];
  legacyMounts = 0;
  info = () => ({ running: true, baseUrl: defaultOrigin, clientToken: "fixture-client", hostToken: "unused-host" });
  respond = () => { throw new Error("Unexpected request"); };
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(events, {
    __JUGGLEWORK_ELECTRON__: {
      async invokeDesktop(command: string) {
        desktopCalls.push(command);
        if (command !== "juggleworkServerInfo") throw new Error(`Unexpected IPC: ${command}`);
        return info();
      },
    },
    // These can influence navigation elsewhere, but never this transport or mode.
    location: { search: "?mode=product-snapshot&server=http://remote.invalid" },
    localStorage: { getItem: () => "http://127.0.0.1:56789" },
  }) });
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return respond(request);
  });
});

function restoreGlobal(name: string, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}

afterEach(async () => {
  try {
    await act(async () => tree?.unmount());
  } finally {
    tree = undefined;
    jest.useRealTimers();
    fetchMock.mockRestore();
    restoreGlobal("window", previousWindow);
    restoreGlobal("IS_REACT_ACT_ENVIRONMENT", previousAct);
  }
});

async function render(id = "candidate", sessionId: string | null = "current", visible = true, type: "local" | "remote" = "local") {
  await act(async () => {
    const element = <SessionReadBoundary workspace={{ id, workspaceType: type }} sessionId={sessionId} visible={visible} legacy={() => <Legacy />} />;
    if (tree) tree.update(element);
    else tree = create(element);
  });
}

function content() {
  return JSON.stringify(tree?.toJSON());
}

function paths() {
  return requests.map(({ url }) => url.slice(defaultOrigin.length));
}

async function advance(ms: number) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}

test("candidate recovers busy to idle over authenticated single-flight GETs, including after snapshot 404 and invalid payload", async () => {
  jest.useFakeTimers();
  const waiting = Promise.withResolvers<Response>();
  let reads = 0;
  respond = (request) => {
    if (request.url.endsWith(capabilityPath)) return capability();
    switch (++reads) {
      case 1: return snapshot("current", "partial answer", "busy");
      case 2: return waiting.promise;
      case 3: return snapshot("wrong-session", "must not render", "idle");
      default: return snapshot("current", "final answer", "idle");
    }
  };
  await render();
  expect(content()).toContain("partial answer");
  expect(content()).toContain("busy");
  expect(content()).toContain("Older history is not loaded");
  expect(tree!.root.findAllByType("button")).toHaveLength(0);
  await advance(3_000);
  await advance(9_000);
  expect(paths()).toEqual([capabilityPath, snapshotPath, snapshotPath]);
  await act(async () => { waiting.resolve(new Response(null, { status: 404 })); });
  expect(content()).toContain("Could not refresh");
  expect(content()).not.toContain("partial answer");
  await advance(6_000);
  expect(content()).not.toContain("must not render");
  expect(content()).toContain("Could not refresh");
  await advance(12_000);
  expect(content()).toContain("idle");
  expect(content()).not.toContain("Could not refresh");
  expect(tree!.root.findAllByProps({ children: "final answer" })).toHaveLength(1);
  expect(legacyMounts).toBe(0);
  expect(desktopCalls).toEqual(["juggleworkServerInfo"]);
  expect(paths()).toEqual([capabilityPath, ...Array(4).fill(snapshotPath)]);
  for (const request of requests) {
    expect(request.method).toBe("GET");
    expect(request.headers.get("authorization")).toBe("Bearer fixture-client");
    expect(request.headers.has("x-jugglework-host-token")).toBe(false);
    expect(request.redirect).toBe("error");
    expect(request.cache).toBe("no-store");
  }
});

test("switching session or workspace, hiding, and pagehide abort reads and ignore even late responses", async () => {
  jest.useFakeTimers();
  const pending = Array.from({ length: 4 }, () => Promise.withResolvers<Response>());
  let reads = 0;
  respond = (request) => request.url.endsWith("/session-read-capabilities") ? capability() : pending[reads++]!.promise;

  await render();
  await render("candidate", "second");
  expect(requests[1]?.signal.aborted).toBe(true);
  await act(async () => { pending[0]!.resolve(snapshot("current", "stale A", "idle")); });
  expect(content()).not.toContain("stale A");
  expect(paths()).toEqual([capabilityPath, snapshotPath, "/workspace/candidate/sessions/second/snapshot?limit=100"]);

  await render("other", "second");
  expect(requests[2]?.signal.aborted).toBe(true);
  await act(async () => { pending[1]!.resolve(snapshot("second", "stale workspace", "idle")); });
  expect(content()).not.toContain("stale workspace");
  expect(paths().slice(3)).toEqual(["/workspace/other/session-read-capabilities", "/workspace/other/sessions/second/snapshot?limit=100"]);

  await render("other", "second", false);
  expect(requests[4]?.signal.aborted).toBe(true);
  expect(tree?.toJSON()).toBeNull();
  await render("other", "second");
  await act(async () => {
    events.dispatchEvent(new Event("pagehide"));
    pending[2]!.resolve(snapshot("second", "stale hidden", "idle"));
    pending[3]!.resolve(snapshot("second", "stale closed", "idle"));
  });
  expect(requests[5]?.signal.aborted).toBe(true);
  expect(content()).not.toContain("stale");
  await advance(60_000);
  expect(requests).toHaveLength(6);
  expect(legacyMounts).toBe(0);
});

test("a late discovery after unmount cannot start a snapshot or the v1 tree", async () => {
  const pending = Promise.withResolvers<Response>();
  respond = () => pending.promise;
  await render();
  expect(paths()).toEqual([capabilityPath]);
  await act(async () => { tree!.unmount(); });
  tree = undefined;
  expect(requests[0]?.signal.aborted).toBe(true);
  await act(async () => { pending.resolve(capability()); });
  expect(paths()).toEqual([capabilityPath]);
  expect(legacyMounts).toBe(0);
});

test("a stale discovery 404 on session switch cannot activate the v1 tree", async () => {
  const pending = Promise.withResolvers<Response>();
  respond = () => pending.promise;
  await render();
  respond = (request) => request.url.endsWith(capabilityPath) ? capability() : snapshot("second", "current scope", "idle");
  await render("candidate", "second");
  expect(requests[0]?.signal.aborted).toBe(true);
  await act(async () => { pending.resolve(new Response(null, { status: 404 })); });
  expect(paths()).toEqual([capabilityPath, capabilityPath, "/workspace/candidate/sessions/second/snapshot?limit=100"]);
  expect(content()).toContain("current scope");
  expect(legacyMounts).toBe(0);
});

test("snapshot authorization loss drops the last transcript and stops polling without mounting v1", async () => {
  jest.useFakeTimers();
  respond = (request) => request.url.endsWith(capabilityPath) ? capability() : snapshot("current", "authorized transcript", "busy");
  await render();
  expect(content()).toContain("authorized transcript");
  respond = () => new Response(null, { status: 403 });
  await advance(3_000);
  expect(content()).toContain("Could not refresh");
  expect(content()).not.toContain("authorized transcript");
  await advance(60_000);
  expect(paths()).toEqual([capabilityPath, snapshotPath, snapshotPath]);
  expect(legacyMounts).toBe(0);
});

test("only discovery 404 takes the v1 branch; remote workspaces do not probe even with a bridge", async () => {
  respond = () => new Response("Not found", { status: 404 });
  await render("legacy");
  expect(content()).toContain("legacy session");
  expect(legacyMounts).toBe(1);
  await render("legacy", "second", false);
  expect(legacyMounts).toBe(1);
  await render("remote", "current", true, "remote");
  expect(content()).toContain("legacy session");
  expect(paths()).toEqual(["/workspace/legacy/session-read-capabilities"]);
  expect(desktopCalls).toEqual(["juggleworkServerInfo"]);
});

test("an unavailable bridge origin, denied discovery, or an unknown capability fails closed", async () => {
  info = () => ({ running: true, baseUrl: "https://remote.invalid", clientToken: "fixture-client" });
  await render();
  expect(content()).toContain("Could not verify");
  expect(requests).toHaveLength(0);

  info = () => ({ running: true, connectUrl: defaultOrigin, clientToken: "fixture-client" });
  await render("missing-live-base");
  expect(content()).toContain("Could not verify");
  expect(requests).toHaveLength(0);

  info = () => ({ running: true, baseUrl: defaultOrigin, clientToken: "fixture-client" });
  respond = () => new Response(null, { status: 403 });
  await render("denied");
  expect(content()).toContain("Could not verify");
  respond = () => Response.json({ mode: "unknown" });
  await render("bad-mode");
  expect(content()).toContain("Could not verify");
  expect(paths()).toEqual(["/workspace/denied/session-read-capabilities", "/workspace/bad-mode/session-read-capabilities"]);
  expect(legacyMounts).toBe(0);
});

test("real loopback HTTP discovery and snapshot share credentials, and refuse redirects", async () => {
  fetchMock.mockRestore();
  const received: Array<[string, string, string | null]> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = request.url.slice(server.url.origin.length);
    received.push([request.method, path, request.headers.get("authorization")]);
    if (path === capabilityPath) return capability();
    if (path === snapshotPath) return snapshot("current", "HTTP fixture answer", "idle");
    if (path === "/workspace/candidate/sessions/redirect/snapshot?limit=100") {
      return Response.redirect(`${server.url.origin}/unexpected`, 302);
    }
    return new Response(null, { status: 404 });
  } });
  info = () => ({ running: true, baseUrl: server.url.origin, clientToken: "fixture-client" });
  const waitForContent = async (value: string) => {
    for (let i = 0; i < 100 && !content().includes(value); i++) {
      await act(async () => { await Bun.sleep(10); });
    }
    expect(content()).toContain(value);
  };
  try {
    await render();
    await waitForContent("HTTP fixture answer");
    await render("candidate", "redirect");
    await waitForContent("Could not refresh");
    expect(received).toEqual([
      ["GET", capabilityPath, "Bearer fixture-client"],
      ["GET", snapshotPath, "Bearer fixture-client"],
      ["GET", "/workspace/candidate/sessions/redirect/snapshot?limit=100", "Bearer fixture-client"],
    ]);
    expect(legacyMounts).toBe(0);
  } finally {
    await act(async () => tree?.unmount());
    tree = undefined;
    await server.stop(true);
  }
});
