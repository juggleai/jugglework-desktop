/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { ChevronRight, File as FileIcon, Folder, X } from "lucide-react";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { JuggleGameCodeView } from "./jugglegameCodeView";
import { juggleGameDefaultFile, juggleGameFileTree, type JuggleGameFileEntry, type JuggleGameTreeNode } from "./jugglegameFiles";

export type JuggleGameFileRead = { name?: string; text?: string; base64?: string; binary?: boolean };

export type JuggleGameFilePanelProps = {
  projectId: string;
  /** A new revision is new content, so the panel re-lists and re-reads instead of showing old bytes. */
  revision: string;
  /** The transport is injected so the panel is testable and the page owns the lease. */
  listFiles: () => Promise<{ listing?: JuggleGameFileEntry[] }>;
  readFile: (path: string) => Promise<JuggleGameFileRead>;
  onClose?: () => void;
  className?: string;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Tree(props: {
  nodes: JuggleGameTreeNode[];
  selected: string;
  busy: boolean;
  depth?: number;
  onSelect: (path: string) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {props.nodes.map(node => (
        <li key={node.path}>
          {node.kind === "dir" ? (
            <>
              <span
                className="flex min-w-0 items-center gap-1 px-2 py-1 text-xs font-medium text-dls-secondary"
                style={{ paddingLeft: 8 + (props.depth ?? 0) * 12 }}
              >
                <Folder className="size-3.5 shrink-0" aria-hidden />{node.name}
              </span>
              <Tree nodes={node.children} selected={props.selected} busy={props.busy} depth={(props.depth ?? 0) + 1} onSelect={props.onSelect} />
            </>
          ) : (
            <button
              type="button"
              aria-current={props.selected === node.path ? "true" : undefined}
              data-testid={`jugglegame-file-${node.path}`}
              className={cn(
                "flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs",
                props.selected === node.path ? "bg-dls-active text-dls-text" : "text-dls-text hover:bg-dls-hover",
              )}
              style={{ paddingLeft: 8 + (props.depth ?? 0) * 12 }}
              disabled={props.busy}
              onClick={() => props.onSelect(node.path)}
            >
              <FileIcon className="size-3.5 shrink-0 text-dls-secondary" aria-hidden />
              <span className="truncate">{node.name}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Read-only files of one project: what the preview ships, named and sized, with the selected file
 * opened beside it. Nothing here writes, so there is no draft state to keep in step with a revision.
 */
export function JuggleGameFilePanel(props: JuggleGameFilePanelProps) {
  const [listing, setListing] = useState<JuggleGameFileEntry[] | null>(null);
  const [path, setPath] = useState("");
  const [file, setFile] = useState<(JuggleGameFileRead & { path: string }) | null>(null);
  const [error, setError] = useState("");
  // The transport arrives as a fresh closure on every render of the page, so it is read from a ref:
  // the effects are about the project and its revision, not about function identity.
  const listRef = useRef(props.listFiles);
  const readRef = useRef(props.readFile);
  listRef.current = props.listFiles;
  readRef.current = props.readFile;

  useEffect(() => {
    let live = true;
    setError("");
    setListing(null);
    void Promise.resolve()
      .then(() => listRef.current())
      .then(result => {
        if (!live) return;
        const next = result?.listing ?? [];
        setListing(next);
        // Whatever was open stays open when it still exists; otherwise the entry page opens.
        setPath(current => (current && next.some(entry => entry.name === current) ? current : juggleGameDefaultFile(next)));
      })
      .catch(cause => {
        if (!live) return;
        setListing([]);
        setError(message(cause));
      });
    return () => { live = false; };
  }, [props.projectId, props.revision]);

  useEffect(() => {
    if (!path) {
      setFile(null);
      return;
    }
    let live = true;
    void Promise.resolve()
      .then(() => readRef.current(path))
      .then(result => {
        if (!live) return;
        setFile({ ...result, path });
        setError("");
      })
      .catch(cause => {
        // A failed read is not an empty file: what was open before stays readable.
        if (live) setError(message(cause));
      });
    return () => { live = false; };
  }, [path, props.projectId, props.revision]);

  const tree = juggleGameFileTree(listing ?? []);
  // The last file that actually read stays on screen while another one loads or fails: a selection
  // is not content, and an empty editor would claim the file is empty.
  const open = file;

  return (
    <section
      id="jugglegame-files"
      aria-label={t("jugglegame.files")}
      data-testid="jugglegame-files"
      className={cn("flex min-h-0 flex-col overflow-hidden border-dls-border bg-background", props.className)}
    >
      <div className="flex h-[40px] shrink-0 items-center gap-2 border-b border-dls-border px-3">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wide text-dls-secondary">{t("jugglegame.files")}</h3>
        {props.onClose && (
          <button type="button" className="inline-flex size-6 items-center justify-center rounded-md text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
            aria-label={t("jugglegame.close")} title={t("jugglegame.close")} onClick={props.onClose}>
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {error && <p role="alert" data-testid="jugglegame-files-error" className="px-3 py-2 text-xs text-destructive">{error}</p>}
      {listing && listing.length === 0 && !error && (
        <p data-testid="jugglegame-files-empty" className="px-3 py-2 text-xs text-dls-secondary">{t("jugglegame.files_empty")}</p>
      )}
      {tree.length > 0 && (
        <div className="max-h-[45%] shrink-0 overflow-auto py-1" data-testid="jugglegame-file-tree">
          <Tree nodes={tree} selected={path} busy={false} onSelect={setPath} />
        </div>
      )}
      {path !== "" && <p className="flex shrink-0 items-center gap-1 border-y border-dls-border px-3 py-1 text-[11px] text-dls-secondary">
        <ChevronRight className="size-3 shrink-0" aria-hidden />{path}
      </p>}
      <div className="min-h-0 flex-1 overflow-hidden">
        {open && <JuggleGameCodeView filename={open.path} value={open.text ?? open.base64 ?? ""} binary={open.binary === true || open.text === undefined} />}
      </div>
    </section>
  );
}
