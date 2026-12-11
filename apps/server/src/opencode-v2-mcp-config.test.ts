import { expect, test } from "bun:test";
import { mapOpencodeV2McpConfig } from "./opencode-v2-mcp-config.js";

const url = "http://127.0.0.1:43123/mcp";
const disabledUrl = "http://127.0.0.1:43123/disabled-mcp";
const allowed = new Map([["isolation_probe", url], ["disabled_probe", disabledUrl]]);
const entry = { type: "remote", url, enabled: true, oauth: false };
const invalid = "Unsupported OpenCode v2 candidate MCP configuration";

test("maps only the supplied host-owned loopback fixtures, preserving explicit disablement", () => {
  const input = Object.freeze({ isolation_probe: Object.freeze(entry),
    disabled_probe: Object.freeze({ ...entry, url: disabledUrl, enabled: false }) });
  expect(mapOpencodeV2McpConfig(input, allowed)).toEqual({ mcp: { servers: {
    isolation_probe: { type: "remote", url, disabled: false, oauth: false, protocol: "legacy", pool: false, codemode: false },
    disabled_probe: { type: "remote", url: disabledUrl, disabled: true, oauth: false, protocol: "legacy", pool: false, codemode: false },
  } } });
  expect(mapOpencodeV2McpConfig({}, allowed)).toEqual({ mcp: { servers: {} } });
});

test("rejects unapproved names and per-name endpoint substitutions even when disabled", () => {
  expect(() => mapOpencodeV2McpConfig({ renamed: entry }, allowed)).toThrow(invalid);
  expect(() => mapOpencodeV2McpConfig({ isolation_probe: { ...entry, url: disabledUrl, enabled: false } }, allowed)).toThrow(invalid);
});

test.each([
  "http://127.0.0.2:43123/mcp",
  "http://localhost:43123/mcp",
  "http://127.1:43123/mcp",
  "https://127.0.0.1:43123/mcp",
  "http://127.0.0.1/mcp",
  "http://127.0.0.1:0/mcp",
  "http://127.0.0.1:43123/mcp?token=synthetic-secret",
  "http://127.0.0.1:43123/mcp#",
  "http://user:synthetic-secret@127.0.0.1:43123/mcp",
  "http://127.0.0.1:43123/other/../mcp",
  "http://127.0.0.1:43123/%6dcp",
  "http://127.0.0.1:43123/mcp\n",
])("rejects an out-of-scope endpoint even if allowlisted: %j", (url) => {
  expect(() => mapOpencodeV2McpConfig({ isolation_probe: { ...entry, url } }, new Map([["isolation_probe", url]]))).toThrow(invalid);
});

test("rejects the full mapping for any unsupported v1 entry or v2 override", () => {
  for (const unsupported of [
    { enabled: false },
    { type: "local", command: ["fixture"], enabled: false },
    { type: "remote", url: disabledUrl, enabled: false }, // implicit OAuth
    { type: "remote", url: disabledUrl, oauth: false }, // implicit enablement
    { ...entry, url: disabledUrl, enabled: "false" },
    { ...entry, url: disabledUrl, oauth: { clientSecret: "synthetic-secret" } },
    { ...entry, url: disabledUrl, headers: { Authorization: "synthetic-secret" } },
    ...["disabled", "protocol", "pool", "codemode", "__proto__", "constructor"].map(key => ({ ...entry, url: disabledUrl, [key]: false })),
  ]) expect(() => mapOpencodeV2McpConfig({ isolation_probe: entry, disabled_probe: unsupported }, allowed)).toThrow(invalid);
});

test("rejects reserved names and ill-shaped maps", () => {
  for (const name of ["__proto__", "constructor", "toString", "-flag", "bad\n"]) {
    const input = { [name]: entry };
    expect(() => mapOpencodeV2McpConfig(input, new Map([[name, url]]))).toThrow(invalid);
  }
  for (const input of [null, [], undefined, "{}", { servers: {} }]) {
    expect(() => mapOpencodeV2McpConfig(input, allowed)).toThrow(invalid);
  }
});
