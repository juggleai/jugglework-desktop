/**
 * The workshop's file panel is a reader, not an editor: it shows the files the preview actually
 * ships, in the order a person scans them. Kept pure so the tree and the default selection are
 * testable without a window or a service.
 */

export type JuggleGameFileEntry = { name: string; bytes: number };

export type JuggleGameTreeFile = { kind: "file"; name: string; path: string; bytes: number };
export type JuggleGameTreeDir = { kind: "dir"; name: string; path: string; children: JuggleGameTreeNode[] };
export type JuggleGameTreeNode = JuggleGameTreeFile | JuggleGameTreeDir;

export type JuggleGameFileLanguage = "html" | "css" | "javascript" | "json" | "markdown" | "text";

const human = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

/**
 * A project ships relative paths, but a tree is drawn from strings: an absolute path, a drive letter
 * or an empty segment is not something to render, so it is dropped rather than guessed at.
 */
function usable(name: unknown): string {
  if (typeof name !== "string" || !name || name.startsWith("/") || name.includes("\\")) return "";
  const parts = name.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return "";
  return name;
}

/** Nested paths become folders; folders come first, then files, both in human order. */
export function juggleGameFileTree(entries: readonly JuggleGameFileEntry[]): JuggleGameTreeNode[] {
  const files = new Map<string, number>();
  for (const entry of entries ?? []) {
    const name = usable(entry?.name);
    if (!name) continue;
    // The same path twice is one row: the larger size is the one that was actually read.
    files.set(name, Math.max(files.get(name) ?? 0, Number(entry.bytes) || 0));
  }

  const childrenOf = (prefix: string): JuggleGameTreeNode[] => {
    const dirs = new Map<string, JuggleGameTreeNode[]>();
    const leafs: JuggleGameTreeFile[] = [];
    for (const [name, bytes] of files) {
      if (prefix && !name.startsWith(`${prefix}/`)) continue;
      const rest = prefix ? name.slice(prefix.length + 1) : name;
      const cut = rest.indexOf("/");
      if (cut === -1) {
        leafs.push({ kind: "file", name: rest, path: name, bytes });
        continue;
      }
      const dir = rest.slice(0, cut);
      const bucket = dirs.get(dir) ?? [];
      bucket.push({ kind: "file", name: rest, path: name, bytes });
      dirs.set(dir, bucket);
    }
    const folders: JuggleGameTreeDir[] = [...dirs.keys()].sort(human).map(dir => ({
      kind: "dir",
      name: dir,
      path: prefix ? `${prefix}/${dir}` : dir,
      children: childrenOf(prefix ? `${prefix}/${dir}` : dir),
    }));
    return [...folders, ...leafs.sort((a, b) => human(a.name, b.name))];
  };

  return childrenOf("");
}

/** What the file name says about how to colour it; an unknown name is still shown as text. */
export function juggleGameFileLanguage(name: string): JuggleGameFileLanguage {
  const extension = String(name ?? "").toLowerCase().split(".").pop() ?? "";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "css") return "css";
  if (["js", "mjs", "cjs", "jsx"].includes(extension)) return "javascript";
  if (extension === "json") return "json";
  if (["md", "mdx"].includes(extension)) return "markdown";
  return "text";
}

/** The entry page is what someone came to read; with no entry page the first file will do. */
export function juggleGameDefaultFile(entries: readonly JuggleGameFileEntry[]): string {
  const names = (entries ?? []).map(entry => usable(entry?.name)).filter(name => name !== "");
  if (!names.length) return "";
  if (names.includes("index.html")) return "index.html";
  const entry = names.find(name => name.endsWith(".html"));
  return entry ?? [...names].sort(human)[0]!;
}
