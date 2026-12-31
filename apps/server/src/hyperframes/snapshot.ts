import { createHash } from "node:crypto";

export const sourceSnapshotLimits = Object.freeze({
  files: 256,
  fileBytes: 16 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
});

export type SourceFile = Readonly<{ path: string; bytes: Uint8Array }>;
export type SourceSnapshotManifest = Readonly<{
  version: 1;
  id: string;
  files: readonly Readonly<{ path: string; size: number; sha256: string }>[];
}>;

function digest(bytes: string | Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

// A deliberately narrow portable namespace. Display names are not file paths.
function validatePath(path: string) {
  if (typeof path !== "string" || path.length > 240) throw new Error("Invalid source path");
  const parts = path.split("/");
  for (const part of parts) {
    if (part.length > 80 || !/^[A-Za-z0-9_-]/.test(part) || /[^A-Za-z0-9._-]/.test(part) || part.endsWith(".") ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)) {
      throw new Error("Invalid source path");
    }
  }
  return parts;
}

/** Copies an authorized byte set; performs no IO, policy check, or source evaluation. */
export function createSourceSnapshot(input: readonly SourceFile[]): {
  manifest: SourceSnapshotManifest;
  files: readonly SourceFile[];
} {
  if (!Array.isArray(input) || input.length === 0 || input.length > sourceSnapshotLimits.files) {
    throw new Error("Invalid source file count");
  }
  const paths = new Map<string, { spelling: string; file: boolean }>();
  let totalBytes = 0;
  const files: SourceFile[] = [];
  for (const { path, bytes } of input) {
    const parts = validatePath(path);
    let spelling = "";
    for (const [index, part] of parts.entries()) {
      spelling = index === 0 ? part : `${spelling}/${part}`;
      const key = spelling.toLowerCase();
      const file = index === parts.length - 1;
      const previous = paths.get(key);
      if (previous && (previous.spelling !== spelling || previous.file || file)) {
        throw new Error("Conflicting source path");
      }
      paths.set(key, { spelling, file });
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > sourceSnapshotLimits.fileBytes) {
      throw new Error("Invalid source file size");
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > sourceSnapshotLimits.totalBytes) throw new Error("Source snapshot too large");
    files.push(Object.freeze({ path, bytes: Uint8Array.from(bytes) }));
  }
  if (!files.some(file => file.path === "index.html" && file.bytes.length > 0)) {
    throw new Error("Missing nonempty index.html entry");
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const entries = Object.freeze(files.map(({ path, bytes }) => Object.freeze({
    path,
    size: bytes.length,
    sha256: digest(bytes),
  })));
  const version = 1;
  return {
    manifest: Object.freeze({ version, id: digest(JSON.stringify({ version, files: entries })), files: entries }),
    files: Object.freeze(files),
  };
}

/** Re-seal bytes against a trusted manifest. Consumers must use the returned copies. */
export function verifySourceSnapshot(manifest: SourceSnapshotManifest, files: readonly SourceFile[]) {
  const sealed = createSourceSnapshot(files);
  const expected = sealed.manifest;
  if (manifest.version !== expected.version || manifest.id !== expected.id ||
      manifest.files.length !== expected.files.length || expected.files.some((entry, index) => {
        const supplied = manifest.files[index];
        return !supplied || supplied.path !== entry.path || supplied.size !== entry.size ||
          supplied.sha256 !== entry.sha256;
      })) {
    throw new Error("Source snapshot manifest mismatch");
  }
  return sealed;
}
