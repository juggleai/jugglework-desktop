import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { useQuery, useQueryClient, useMutation, useIsMutating } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/sonner";
import { JuggleWorkServerError, type JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { cn, formatFileSize } from "@/lib/utils";
import { currentLocale, t } from "@/i18n";
import { useWorkspaceDir } from "../session/files/use-workspace-tree";
import { useSessionSurfaceVisible } from "../session/session-surface-visibility";
import { isWorkshopId, useDesktopPluginAvailability } from "../../shell/desktop-plugin-catalog";
import { mediaServices, nativeServices } from "../../shell/workshop-services";

export type Project = { id: string; title: string };
export type SongDelivery = {
  card: Project;
  apply(command: unknown, signal: AbortSignal): number | void;
  fromText?(text: string, signal: AbortSignal): {
    title: string; automatic: boolean;
    preview: { labels: readonly [string, string]; text: string }[];
    importLyrics(signal: AbortSignal): number;
  }[];
};
export type ProjectAction = "new" | "switch" | "rename";
export type Workspace = { workspaceId: string; sessionId: string; workspaceRoot: string; activePath?: string;
  tree: Parameters<typeof useWorkspaceDir>[0]; client: JuggleWorkServerClient };
type ScopedWorkspace = Omit<Workspace, "client"> & { client: ReturnType<typeof mediaServices> };
type PreviewProps = Pick<ScopedWorkspace, "workspaceId" | "client"> & { path: string };
type Extension = {
  Studio: React.ComponentType<{ workspaceId: string; sessionId: string; full?: ScopedWorkspace; sample: boolean; startSample: boolean; projectScope?: string }>;
  title?: () => string; description?: () => string;
  ProjectPicker?: React.ComponentType<{ workspace: string; session: string; action?: ProjectAction; close(): void; open(card: Project): void }>;
  projectActions?: readonly ProjectAction[];
  chatProject?: {
    instruction: string;
    creationInstruction?(text: string): string;
    prepareSong?(text: string): {
      instruction: string;
      start(workspace: string, session: string): SongDelivery;
    } | undefined;
    advice?(text: string): boolean;
    create(workspace: string, session: string, description: string): Project;
    image?(workspace: string, session: string, project: string | undefined, caption: string, image: Blob): Project;
    prepare?(workspace: string, session: string, project: string, text: string): {
      instruction: string;
      readOnly?: boolean;
      admitted?(): void;
      apply(command: unknown, signal: AbortSignal): string | Promise<string>;
    };
  };
  snapshot?: (workspace: string) => string | null | undefined;
  projects?: (raw: string | null | undefined) => { projects: Project[]; sessions: Record<string, string> } | null;
  subscribe?: (notify: () => void) => () => void;
  Preview?: React.ComponentType<PreviewProps>; extensions?: string[];
  Assets?: React.ComponentType<Pick<ScopedWorkspace, "client" | "workspaceId" | "activePath"> & { onOpen(file: { path: string; name: string }): void }>;
  dispose?: () => void;
};
type Identity = { id: string; name: string; version: string; capabilities?: readonly string[] };
export type Workshop = Identity & { api: Extension; label: string; description: string };
const keyOf = ({ id, version }: Pick<Identity, "id" | "version">) => `${id}@${version}`;
const bindings = Object.freeze({
  react: React, "react/jsx-runtime": jsx, "@tanstack/react-query": { useQuery, useQueryClient, useMutation, useIsMutating },
  "@/components/ui/button": { Button }, "@/components/ui/sonner": { toast },
  "@/app/lib/jugglework-server": { JuggleWorkServerError }, "@/lib/utils": { cn, formatFileSize },
  "@/i18n": { t, currentLocale }, "../../../i18n": { t, currentLocale }, "../session/files/use-workspace-tree": { useWorkspaceDir },
  "../session/session-surface-visibility": { useSessionSurfaceVisible },
});

// Portals live outside the studio's DOM subtree. Mark the actual popup, not
// document.body or the shared portal container used by other dialogs.
function scopedBindings(scope: string) {
  function ScopedDialog(props: React.ComponentProps<typeof DialogContent>) {
    return <DialogContent {...props} data-workshop-scope={scope} />;
  }
  function ScopedPopover(props: React.ComponentProps<typeof PopoverContent>) {
    return <PopoverContent {...props} data-workshop-scope={scope} />;
  }
  return Object.freeze({ ...bindings,
    "@/components/ui/dialog": { Dialog, DialogContent: ScopedDialog, DialogDescription, DialogTitle },
    "@/components/ui/popover": { Popover, PopoverContent: ScopedPopover, PopoverTrigger },
  });
}

async function moduleUrl({ id, version }: Identity, name: "studio.mjs" | "parser.mjs") {
  if (!isWorkshopId(id)) throw Error("invalid_id");
  const url = await window.__JUGGLEWORK_ELECTRON__?.workshopModule?.(id, version, name);
  if (!url || !new RegExp(`^jw-workshop://${id}/[0-9a-f-]{36}/${name.replace('.', '[.]')}$`).test(url)) throw Error("invalid_module");
  return url;
}

async function parser(identity: Identity) {
  const { default: Bootstrap } = await import("../../shell/plugin-module.worker?worker");
  const url = await moduleUrl(identity, "parser.mjs");
  return new Promise<Worker>((resolve, reject) => {
    const worker = new Bootstrap();
    const timer = setTimeout(fail, 10000);
    function fail() { clearTimeout(timer); worker.terminate(); reject(Error("parser_unavailable")); }
    worker.onerror = fail;
    worker.onmessage = event => {
      if (event.data !== true) return fail();
      clearTimeout(timer); worker.onerror = worker.onmessage = null;
      resolve(worker);
    };
    worker.postMessage(url);
  });
}

async function activate(identity: Identity, signal: AbortSignal) {
  const { id, version } = identity;
  const url = await moduleUrl(identity, "studio.mjs");
  signal.throwIfAborted();
  const entry = await import(/* @vite-ignore */ url);
  signal.throwIfAborted();
  if (entry.abi !== 1 || entry.version !== version) throw Error("incompatible_plugin");
  const scope = keyOf(identity);
  const api: Extension = entry.activate(scopedBindings(scope), async () => {
    signal.throwIfAborted();
    const worker = await parser(identity);
    if (signal.aborted) { worker.terminate(); throw Error("workshop_closed"); }
    const stop = worker.terminate.bind(worker);
    worker.terminate = () => { signal.removeEventListener("abort", stop); stop(); };
    signal.addEventListener("abort", stop, { once: true });
    return worker;
  }, nativeServices(identity, signal));
  if (typeof api?.Studio !== "function") throw Error("invalid_studio");
  for (const key of ["title", "description", "ProjectPicker", "snapshot", "subscribe", "projects", "Assets", "Preview", "dispose"] as const) {
    if (api[key] !== undefined && typeof api[key] !== "function") throw Error("invalid_plugin");
  }
  if (api.ProjectPicker && !(api.projects && api.snapshot && api.subscribe)) throw Error("invalid_projects");
  if (api.projectActions !== undefined && (!api.ProjectPicker || !Array.isArray(api.projectActions) ||
    !api.projectActions.every(action => ["new", "switch", "rename"].includes(action)))) throw Error("invalid_project_actions");
  if (api.chatProject !== undefined && (!api.ProjectPicker || typeof api.chatProject?.create !== "function" ||
    typeof api.chatProject.instruction !== "string" || !api.chatProject.instruction.trim() ||
    (api.chatProject.creationInstruction !== undefined && typeof api.chatProject.creationInstruction !== "function") ||
    (api.chatProject.prepareSong !== undefined && typeof api.chatProject.prepareSong !== "function") ||
    (api.chatProject.advice !== undefined && typeof api.chatProject.advice !== "function") ||
    (api.chatProject.prepare !== undefined && typeof api.chatProject.prepare !== "function") ||
    (api.chatProject.image !== undefined && typeof api.chatProject.image !== "function"))) throw Error("invalid_chat_project");
  if (api.Preview && (!Array.isArray(api.extensions) || !api.extensions.every(ext => /^[a-z0-9]{1,16}$/.test(ext)))) throw Error("invalid_preview");
  const style = document.createElement("style");
  style.dataset.workshopId = id;
  style.dataset.workshopVersion = version;
  // ABI 1 packages may contain a second Tailwind utilities layer. Inserting it
  // globally would let e.g. .hidden override the host's responsive md:block.
  // Native scope preserves nested @layer, @container and dark-mode selectors.
  const css = typeof entry.styles === "string" ? entry.styles : "";
  style.textContent = `@scope ([data-workshop-scope="${CSS.escape(scope)}"]) to ([data-workshop-scope]) {\n${css}\n}`;
  document.head.append(style);
  signal.addEventListener("abort", () => { style.remove(); api.dispose?.(); }, { once: true });
  return api;
}

// A version change unmounts the previous components. A subsequent install
// must obtain a fresh ticket rather than reusing the old module URL.
type Load = { promise: ReturnType<typeof activate>; refs: number; controller: AbortController };
const loads = new Map<string, Load>();
if (import.meta.hot) import.meta.hot.dispose(() => {
  for (const load of loads.values()) load.controller.abort();
  loads.clear();
});
const empty: Identity[] = [];
export function useWorkshops(active: boolean) {
  const { workshops, pending, localWorkshopSample } = useDesktopPluginAvailability();
  const requested = active ? workshops : empty;
  const [state, setState] = React.useState<Map<string, Extension | null>>(() => new Map());
  React.useEffect(() => {
    let live = true;
    const held = requested.map(identity => {
      const key = keyOf(identity);
      let load = loads.get(key);
      if (!load) {
        const controller = new AbortController();
        load = { promise: activate(identity, controller.signal), refs: 0, controller };
        loads.set(key, load);
      }
      load.refs++;
      const update = (api: Extension | null) => {
        if (live) setState(old => new Map(old).set(key, api));
      };
      load.promise.then(update, () => {
        if (loads.get(key) === load) { loads.delete(key); load.controller.abort(); }
        update(null);
      });
      return { key, load };
    });
    setState(old => new Map([...old].filter(([key]) => held.some(h => h.key === key))));
    return () => {
      live = false;
      // React first removes all effects on catalog refresh. Let unaffected
      // consumers reacquire their leases before disposing the last reference.
      for (const { key, load } of held) {
        load.refs--;
        queueMicrotask(() => {
          if (load.refs || loads.get(key) !== load) return;
          loads.delete(key); load.controller.abort();
        });
      }
    };
  }, [requested]);
  const items = React.useMemo(() => requested.flatMap(identity => {
    const api = state.get(keyOf(identity));
    return api ? [{ ...identity, api, label: api.title?.() || identity.name, description: api.description?.() || identity.name }] : [];
  }), [requested, state, currentLocale()]);
  return { items, sample: localWorkshopSample, loading: pending || requested.some(w => !state.has(keyOf(w))) };
}

export function WorkshopNotice({ loading }: { loading: boolean }) {
  return <p role="status" className="m-auto p-4 text-sm text-muted-foreground">{t(loading ? "common.loading" : "desktop_plugins.workshop_needed")}</p>;
}

export function WorkshopPreview({ workshop, client, workspaceId, path }: Pick<Workspace, "client" | "workspaceId"> & { path: string; workshop?: Workshop }) {
  const Preview = workshop?.api.Preview;
  return workshop && Preview ? <WorkshopBoundary workshop={workshop} key={`${workshop.id}:${workshop.version}`}>
    <Preview client={mediaServices(workshop, client, workspaceId)} workspaceId={workspaceId} path={path} />
  </WorkshopBoundary> : <WorkshopNotice loading={false} />;
}

export class WorkshopBoundary extends React.Component<React.PropsWithChildren<{ workshop: Identity }>, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <WorkshopNotice loading={false} /> : (
      <div data-workshop-scope={keyOf(this.props.workshop)} style={{ display: "contents" }}>{this.props.children}</div>
    );
  }
}
