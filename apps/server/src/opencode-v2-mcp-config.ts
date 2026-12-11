import { z } from "zod";

const legacyEntry = z.strictObject({
  type: z.literal("remote"),
  url: z.string().max(512),
  enabled: z.boolean(),
  oauth: z.literal(false),
});

type CandidateMcpServer = {
  type: "remote";
  url: string;
  disabled: boolean;
  oauth: false;
  protocol: "legacy";
  pool: false;
  codemode: false;
};

function unsupportedConfig(): never {
  throw new Error("Unsupported OpenCode v2 candidate MCP configuration");
}

function isCandidateEndpoint(value: string): boolean {
  const url = URL.parse(value);
  return !!url && url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) > 0
    && /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(url.pathname)
    && value === url.origin + url.pathname;
}

/** Translate a decoded v1 `mcp` map for an isolated candidate. The host owns
 * the per-name endpoint allowlist; it must not derive it from the input map.
 * This only builds config. The candidate's network sandbox, default tool deny,
 * and approval checks must stay in force independently of this mapping.
 */
export function mapOpencodeV2McpConfig(
  legacyMcp: unknown,
  allowedEndpoints: ReadonlyMap<string, string>,
): { mcp: { servers: Record<string, CandidateMcpServer> } } {
  if (legacyMcp === null || typeof legacyMcp !== "object" || Object.getPrototypeOf(legacyMcp) !== Object.prototype) {
    return unsupportedConfig();
  }
  const entries = Object.entries(legacyMcp);
  if (entries.length > 64) return unsupportedConfig();

  const servers: Record<string, CandidateMcpServer> = {};
  for (const [name, value] of entries) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name) || Object.hasOwn(Object.prototype, name)) {
      return unsupportedConfig();
    }
    const entry = legacyEntry.safeParse(value);
    const url = allowedEndpoints.get(name);
    if (!entry.success || url !== entry.data.url || !isCandidateEndpoint(url)) return unsupportedConfig();

    // The pinned v2.5.0 isolation probe used this remote legacy transport
    // shape. Never let input opt into pooling, code mode or implicit OAuth.
    servers[name] = { type: "remote", url, disabled: !entry.data.enabled, oauth: false,
      protocol: "legacy", pool: false, codemode: false };
  }
  return { mcp: { servers } };
}
