import { Buffer } from "node:buffer";
import { z } from "zod";
import type { HyperFramesProjectStore, ProjectScope } from "./project-store.js";
import { sourceSnapshotLimits, type SourceSnapshotManifest } from "./snapshot.js";

const projectId = z.uuidv4(); // The store issues UUIDs, never filesystem paths.
const revision = z.number().int().min(1);
const path = z.string().max(240)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*(?![\s\S])/)
  .refine(value => value.split("/").every(part => part.length <= 80 && !part.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)));
const content = z.string().max(sourceSnapshotLimits.fileBytes)
  .refine(value => !/[\uD800-\uDFFF]/u.test(value) && Buffer.byteLength(value, "utf8") <= sourceSnapshotLimits.fileBytes);
const files = z.array(z.strictObject({ path, content })).min(1).max(sourceSnapshotLimits.files)
  .refine(value => value.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0) <= sourceSnapshotLimits.totalBytes);

/** Agent argument schemas for host registration. The service always validates again at dispatch. */
export const hyperFramesSourceToolSchemas = Object.freeze({
  hf_create: z.strictObject({ files }).describe("Create a project from a complete UTF-8 source tree."),
  hf_read: z.strictObject({ projectId, revision: revision.optional(), path: path.optional() })
    .describe("Read a revision manifest and optionally the exact UTF-8 text of one file. Omit revision for the head."),
  hf_write_files: z.strictObject({ projectId, expectedRevision: revision.max(Number.MAX_SAFE_INTEGER - 1), files })
    .describe("Atomically replace the entire source tree if expectedRevision is still the head. Omitted files are removed from the new revision."),
});

export type HyperFramesSourceToolName = keyof typeof hyperFramesSourceToolSchemas;
type Awaitable<T> = T | Promise<T>;
type SourceStore = Pick<HyperFramesProjectStore, "create" | "read" | "write">;

export type HyperFramesSourceToolAuthority = Readonly<{
  /** Resolve from authenticated host context for this invocation, never from Agent arguments. */
  resolveAuthenticatedScope?: () => Awaitable<ProjectScope | null | undefined>;
  /** Consult current host policy for this scope and operation; only literal true grants access. */
  allow?: (scope: ProjectScope, tool: HyperFramesSourceToolName) => Awaitable<boolean>;
}>;

export type HyperFramesSourceToolError = "unknown-tool" | "denied" | "invalid-arguments" | "invalid-source" |
  "project-not-found" | "revision-not-found" | "revision-conflict" | "file-not-found" | "file-not-utf8" | "storage-failure";
export type HyperFramesSourceToolResult = Readonly<
  | { ok: false; error: HyperFramesSourceToolError }
  | { ok: true; projectId: string; revision: number; manifest: SourceSnapshotManifest;
      file?: Readonly<{ path: string; content: string }> }
>;

const failure = (error: HyperFramesSourceToolError): HyperFramesSourceToolResult => ({ ok: false, error });
const success = ({ projectId, revision, manifest }: ReturnType<SourceStore["create"]>) =>
  ({ ok: true as const, projectId, revision, manifest });
const encode = (input: z.infer<typeof files>) => input.map(({ path, content }) => ({ path, bytes: Buffer.from(content, "utf8") }));

export function parseHyperFramesSourceTree(raw: unknown) {
  const parsed = hyperFramesSourceToolSchemas.hf_create.parse(raw);
  return encode(parsed.files);
}
const validId = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0;

function storeFailure(error: unknown): HyperFramesSourceToolResult {
  switch (error instanceof Error ? error.message : undefined) {
    case "hyperframes_project_not_found": return failure("project-not-found");
    case "hyperframes_revision_not_found": return failure("revision-not-found");
    case "hyperframes_revision_conflict": return failure("revision-conflict");
    case "Invalid source path":
    case "Conflicting source path":
    case "Invalid source file count":
    case "Invalid source file size":
    case "Source snapshot too large":
    case "Missing nonempty index.html entry": return failure("invalid-source");
    default: return failure("storage-failure");
  }
}

/**
 * Host-only factory. Bind authority to authenticated request/session context and forward only
 * the tool name and decoded JSON arguments to execute. Do not expose the store or authority
 * callbacks to the Agent. The service stores opaque source; it never resolves paths on disk or
 * loads source into a runtime. Host registration and transport body limits are integration work.
 */
export function createHyperFramesSourceToolService(
  store: SourceStore,
  { resolveAuthenticatedScope, allow }: HyperFramesSourceToolAuthority = {},
) {
  return {
    async execute(tool: unknown, rawArgs: unknown): Promise<HyperFramesSourceToolResult> {
      if (tool !== "hf_create" && tool !== "hf_read" && tool !== "hf_write_files") return failure("unknown-tool");

      let scope: ProjectScope;
      try {
        if (!allow || !resolveAuthenticatedScope) return failure("denied");
        const resolved = await resolveAuthenticatedScope();
        const workspaceId = resolved?.workspaceId;
        const sessionId = resolved?.sessionId;
        if (!validId(workspaceId) || !validId(sessionId)) return failure("denied");
        scope = Object.freeze({ workspaceId, sessionId });
        if (await allow(scope, tool) !== true) return failure("denied");
      } catch {
        return failure("denied");
      }

      try {
        switch (tool) {
          case "hf_create": {
            const args = hyperFramesSourceToolSchemas.hf_create.safeParse(rawArgs);
            if (!args.success) return failure("invalid-arguments");
            return success(store.create(scope, encode(args.data.files)));
          }
          case "hf_write_files": {
            const args = hyperFramesSourceToolSchemas.hf_write_files.safeParse(rawArgs);
            if (!args.success) return failure("invalid-arguments");
            return success(store.write(scope, args.data.projectId, args.data.expectedRevision, encode(args.data.files)));
          }
          case "hf_read": {
            const args = hyperFramesSourceToolSchemas.hf_read.safeParse(rawArgs);
            if (!args.success) return failure("invalid-arguments");
            const stored = store.read(scope, args.data.projectId, args.data.revision);
            const metadata = success(stored);
            if (args.data.path === undefined) return metadata;
            const file = stored.files.find(item => item.path === args.data.path);
            if (!file) return failure("file-not-found");
            let content: string;
            try {
              // Fatal decoding rejects lossy reads; ignoreBOM preserves the original BOM as text.
              content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes);
            } catch {
              return failure("file-not-utf8");
            }
            return { ...metadata, file: { path: file.path, content } };
          }
        }
      } catch (error) {
        return storeFailure(error);
      }
    },
  };
}
