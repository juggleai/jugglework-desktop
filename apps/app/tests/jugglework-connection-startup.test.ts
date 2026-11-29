import { beforeEach, describe, expect, mock, test } from "bun:test";

type ServerInfo = {
  running?: boolean;
  baseUrl?: string | null;
  ownerToken?: string | null;
  clientToken?: string | null;
  hostToken?: string | null;
};

let serverInfo: ServerInfo | Error = { running: false };
const storage = new Map<string, string>();

const desktop = await import("../src/app/lib/desktop");
mock.module("../src/app/lib/desktop", () => ({
  ...desktop,
  juggleworkServerInfo: async () => {
    if (serverInfo instanceof Error) throw serverInfo;
    return serverInfo;
  },
}));

const { resolveJuggleWorkConnection } = await import("../src/react-app/shell/jugglework-connection");

function setup(options: { desktop: boolean; stored?: Record<string, string> }) {
  storage.clear();
  for (const [key, value] of Object.entries(options.stored ?? {})) storage.set(key, value);
  Object.assign(globalThis, {
    window: {
      __JUGGLEWORK_ELECTRON__: options.desktop ? {} : undefined,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    },
  });
}

const stored = (url: string) => ({
  "jugglework.server.urlOverride": url,
  "jugglework.server.token": "stale-token",
  "jugglework.server.hostToken": "stale-host-token",
});

beforeEach(() => {
  serverInfo = { running: false };
});

describe("resolveJuggleWorkConnection at desktop startup", () => {
  test("uses the live runtime once the local server is running", async () => {
    setup({ desktop: true, stored: stored("http://127.0.0.1:52524") });
    serverInfo = { running: true, baseUrl: "http://127.0.0.1:60000", ownerToken: "live", hostToken: "live-host" };
    const connection = await resolveJuggleWorkConnection();
    expect(connection).toMatchObject({ source: "desktop-runtime", normalizedBaseUrl: "http://127.0.0.1:60000", resolvedToken: "live" });
  });

  test("does not fall back to a stored loopback address before the local server is ready", async () => {
    setup({ desktop: true, stored: stored("http://127.0.0.1:52524") });
    serverInfo = { running: false, baseUrl: null };
    const connection = await resolveJuggleWorkConnection();
    expect(connection).toMatchObject({ source: "empty", normalizedBaseUrl: "", resolvedToken: "", resolvedHostToken: "" });
  });

  test("does not fall back to a stored loopback address when the runtime bridge throws", async () => {
    setup({ desktop: true, stored: stored("http://localhost:52524") });
    serverInfo = new Error("bridge unavailable");
    const connection = await resolveJuggleWorkConnection();
    expect(connection.source).toBe("empty");
    expect(connection.normalizedBaseUrl).toBe("");
  });

  test("keeps a manually configured remote server on desktop", async () => {
    setup({ desktop: true, stored: stored("https://worker.example.com") });
    serverInfo = { running: false };
    const connection = await resolveJuggleWorkConnection();
    expect(connection).toMatchObject({ source: "stored-settings", normalizedBaseUrl: "https://worker.example.com", resolvedToken: "stale-token" });
    expect(connection.resolvedHostToken).toBe("");
  });

  test("outside the desktop app a stored loopback address is still used", async () => {
    setup({ desktop: false, stored: stored("http://127.0.0.1:52524") });
    const connection = await resolveJuggleWorkConnection();
    expect(connection).toMatchObject({ source: "stored-settings", normalizedBaseUrl: "http://127.0.0.1:52524", resolvedHostToken: "stale-host-token" });
  });
});
