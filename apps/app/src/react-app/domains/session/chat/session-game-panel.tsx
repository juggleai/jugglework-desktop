/** @jsxImportSource react */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RotateCw, X } from "lucide-react";
import type { JuggleGameAction, JuggleGameProject } from "@jugglework/types/desktop-ipc";
import { juggleGameAction, juggleGameClose, juggleGameLayout, juggleGameOpen } from "@/app/lib/desktop";
import { denSessionUpdatedEvent } from "@/app/lib/den-session-events";
import { isDenCredentialAuthorityChange } from "@/app/lib/toon-factory-auth-lifecycle";
import { t } from "@/i18n";
import { hasCloudDocsOccluder } from "../../cloud-docs/cloud-docs-visibility";
import { JUGGLEGAME_DEVICE_CHIPS, juggleGameDeviceById, juggleGameStageRect, type JuggleGameDeviceId } from "../../../shell/jugglegameDevice";
import { juggleGameOccluded } from "../../../shell/jugglegameLayout";
import { juggleGameBytes } from "../../../shell/juggleGameHandoff";
import { finishGameBinding, usePendingGameBindings } from "./game-session-bindings";

const JuggleGameCheckPanel = lazy(async () => ({ default: (await import("../../../shell/jugglegamePanel")).JuggleGameCheckPanel }));

export function sessionGameProjectId(workspace?: { workspaceType?: string; projectType?: string; gameProjectId?: string }) {
  if (workspace?.workspaceType !== "local" || workspace.projectType !== "game") return;
  return workspace.gameProjectId?.trim() || undefined;
}

type Device = "fit" | JuggleGameDeviceId;

function GameStage({ lease, device }: { lease: string; device: Device }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    let last = "";
    const update = () => {
      const area = element.getBoundingClientRect();
      const { width, height } = juggleGameStageRect(area, juggleGameDeviceById(device));
      const x = area.left + (area.width - width) / 2;
      const y = area.top + (area.height - height) / 2;
      const rect = new DOMRect(x, y, width, height);
      const overlays = Array.from(document.querySelectorAll("[data-app-rail-tooltip], [data-jugglework-toast], [data-files-fullscreen-surface], [data-browser-fullscreen-surface], [role=tooltip]"))
        .filter(node => !node.contains(element)).map(node => node.getBoundingClientRect());
      const covered = document.hidden || !width || !height || hasCloudDocsOccluder(rect) || juggleGameOccluded(rect, overlays);
      const bounds = covered ? null : { x, y, width, height };
      const key = JSON.stringify(bounds);
      if (last === key) return;
      last = key;
      void juggleGameLayout(lease, bounds).catch(() => { last = ""; });
    };
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const mutations = new MutationObserver(update);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["style", "class", "data-state", "hidden", "open", "aria-hidden"] });
    document.addEventListener("visibilitychange", update);
    window.addEventListener("resize", update);
    update();
    return () => {
      resize.disconnect();
      mutations.disconnect();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("resize", update);
      void juggleGameLayout(lease, null).catch(() => {});
    };
  }, [lease, device]);
  return <div ref={host} className="min-h-0 flex-1 bg-muted" data-session-game-stage />;
}

const button = "inline-flex items-center justify-center rounded-md px-2 py-1 text-xs hover:bg-dls-hover aria-pressed:bg-dls-active disabled:opacity-50";
type Props = { workspaceId: string; projectId: string; sessionBusy?: boolean; onClose?: () => void };

// Explicitly created sessions still need a card binding when no preview is mounted.
export function PendingGameBinding({ workspaceId, projectId }: Pick<Props, "workspaceId" | "projectId">) {
  const binding = usePendingGameBindings(items => items.find(item =>
    item.workspaceId === workspaceId && item.gameProjectId === projectId));
  useEffect(() => {
    if (!binding) return;
    const lease = crypto.randomUUID();
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      void juggleGameClose(lease).catch(() => {});
    };
    const revoke = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (isDenCredentialAuthorityChange(event.detail)) release();
    };
    window.addEventListener(denSessionUpdatedEvent, revoke);
    void (async () => {
      await juggleGameOpen(workspaceId, lease);
      if (!active) return;
      const { project } = await juggleGameAction(lease, { kind: "files", id: projectId });
      if (!active || !usePendingGameBindings.getState().includes(binding) || project?.id !== projectId || !project.revision) return;
      const { sessionId } = binding;
      if (project.sessionId !== sessionId && !project.sessionIds?.includes(sessionId)) {
        const result = await juggleGameAction(lease, { kind: "bind", id: projectId, revision: project.revision, sessionId });
        if (!active || result.project?.id !== projectId) return;
      }
      finishGameBinding(binding);
    })().catch(() => { /* Keep the binding queued for the next explicit preview. */ }).finally(release);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, revoke);
      release();
    };
  }, [binding, workspaceId, projectId]);
  return null;
}

export function SessionGamePanel({ workspaceId, projectId, sessionBusy = false, onClose }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [device, setDevice] = useState<Device>("fit");
  const [preview, setPreview] = useState<{ lease: string; project: JuggleGameProject }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [checks, setChecks] = useState(false);
  const current = useRef("");
  const loadedRevision = useRef("");
  const pendingRefresh = useRef(false);
  const binding = usePendingGameBindings(items => items.find(item =>
    item.workspaceId === workspaceId && item.gameProjectId === projectId));

  useEffect(() => {
    const lease = crypto.randomUUID();
    current.current = lease;
    pendingRefresh.current = false;
    setPreview(undefined);
    setError(""); setNotice(""); setBusy(true); setChecks(false);
    const release = () => {
      if (current.current !== lease) return;
      current.current = "";
      void juggleGameClose(lease).catch(() => {});
    };
    const fail = (message: string) => {
      if (current.current !== lease) return;
      release();
      setPreview(undefined); setBusy(false); setError(message);
    };
    const revoke = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (isDenCredentialAuthorityChange(event.detail)) fail(t("jugglegame.account_changed"));
    };
    window.addEventListener(denSessionUpdatedEvent, revoke);
    void juggleGameOpen(workspaceId, lease).then(async () => {
      if (current.current !== lease) return;
      // The open action loads the snapshot into Electron's isolated preview view.
      const { project } = await juggleGameAction(lease, { kind: "open", id: projectId });
      if (current.current !== lease) return;
      if (!project || project.id !== projectId) throw new Error(t("jugglegame.trial_failed"));
      loadedRevision.current = project.revision;
      setPreview({ lease, project });
      setBusy(false);
    }).catch(reason => fail(String(reason?.message ?? reason)));
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, revoke);
      release();
    };
  }, [workspaceId, projectId, attempt]);

  useEffect(() => {
    // Remember the turn even if it ends during open, bind, validate or export.
    if (sessionBusy) pendingRefresh.current = true;
    const refresh = !sessionBusy && pendingRefresh.current;
    if ((!refresh && (!binding || error)) || busy || !preview || current.current !== preview.lease) return;
    if (refresh) pendingRefresh.current = false;
    const { lease } = preview;
    setBusy(true);
    void (async () => {
      // Share one card read with binding; a metadata-only bind must not restart play.
      let { project } = await juggleGameAction(lease, { kind: "files", id: projectId });
      if (current.current !== lease) return;
      if (project?.id !== projectId || !project.revision) throw new Error(t("jugglegame.trial_failed"));
      const changed = project.revision !== loadedRevision.current;
      if (binding && usePendingGameBindings.getState().includes(binding)) {
        const { sessionId } = binding;
        if (project.sessionId !== sessionId && !project.sessionIds?.includes(sessionId)) {
          ({ project } = await juggleGameAction(lease, { kind: "bind", id: projectId, revision: project.revision, sessionId }));
          if (current.current !== lease) return;
          if (project?.id !== projectId) throw new Error(t("jugglegame.session_unbound"));
          if (!changed) loadedRevision.current = project.revision;
        }
        finishGameBinding(binding);
      }
      if (changed && !sessionBusy) {
        ({ project } = await juggleGameAction(lease, { kind: "open", id: projectId }));
        if (current.current !== lease) return;
        if (project?.id !== projectId) throw new Error(t("jugglegame.trial_failed"));
        loadedRevision.current = project.revision;
        setError(""); setNotice("");
      }
      setPreview({ lease, project });
    })().catch(reason => {
      if (current.current === lease) setError(String(reason?.message ?? reason));
    }).finally(() => {
      if (current.current === lease) setBusy(false);
    });
  }, [binding, busy, error, preview, projectId, sessionBusy]);

  async function run(action: Extract<JuggleGameAction, { kind: "validate" | "export" }>) {
    if (!preview || busy || current.current !== preview.lease) return;
    const { lease } = preview;
    setBusy(true); setNotice(""); setError("");
    try {
      const result = await juggleGameAction(lease, action);
      if (current.current !== lease) return;
      if (action.kind === "validate") {
        // validate returns fresh issues, but the router's indexed card may still have old checks.
        if (result.issues) {
          const errors = result.issues.filter(issue => issue.level === "error").length;
          const validate = { ok: !errors, errors, warnings: result.issues.length - errors, stale: false };
          setPreview({ lease, project: { ...preview.project, checks: { ...preview.project.checks, validate } } });
        }
        setChecks(true);
        const issues = result.issues?.map(issue => [issue.file, issue.message].filter(Boolean).join(": "));
        setNotice(issues?.join("\n") || (issues ? t("jugglegame.validated") : t("jugglegame.check_none")));
      } else if (result.canceled) setNotice(t("jugglegame.export_cancelled"));
      else if (result.exported) {
        setNotice([t("jugglegame.export_summary", { files: result.files ?? 0, size: juggleGameBytes(result.bytes ?? 0),
          revision: result.revision?.slice(0, 7) ?? "", path: result.path ?? "" }),
          result.revisionChanged && t("jugglegame.export_updated"), result.artifact === "backup" && t("jugglegame.export_backup_note")].filter(Boolean).join("\n"));
      }
    } catch (reason) {
      if (current.current === lease) setError(String(reason instanceof Error ? reason.message : reason));
    } finally {
      if (current.current === lease) setBusy(false);
    }
  }

  const project = preview?.project;
  const exportGame = (format: "zip" | "playable" | "backup") => {
    if (!project) return;
    const external = project.externalEdit === true && format !== "backup";
    if (external && !window.confirm(`${t("jugglegame.external_edit")} · ${t(format === "zip" ? "jugglegame.export_package" : "jugglegame.export_playable")}`)) return;
    void run({ kind: "export", id: project.id, revision: project.revision, confirmExternal: external,
      ...(format === "backup" ? { artifact: "backup" } : { format }) });
  };
  const refresh = t(error && !preview ? "jugglegame.retry" : "jugglegame.refresh");
  return (
    <aside aria-label={t("jugglegame.game_preview")} className="flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <header className="flex items-center border-b border-dls-border px-2 py-2">
        <span className="flex-1 truncate px-1 text-sm font-medium">{project?.title || t("jugglegame.game_preview")}</span>
        <button type="button" className={button} disabled={busy} onClick={() => setAttempt(n => n + 1)} title={refresh} aria-label={refresh}><RotateCw size={15} /></button>
        {onClose && <button type="button" className={button} onClick={onClose} title={t("jugglegame.close")} aria-label={t("jugglegame.close")}><X size={16} /></button>}
      </header>
      <div className="max-h-[50%] overflow-y-auto">
        {project && <>
          {project.starterUnchanged && project.remixOf && project.starterTitle?.trim() && <p className="break-words px-3 pt-2 text-xs text-dls-secondary">
            {t("jugglegame.starter_title", { title: project.starterTitle })}
          </p>}
          <div className="flex flex-wrap gap-1 p-2" role="group" aria-label={t("jugglegame.device")}>
            {JUGGLEGAME_DEVICE_CHIPS.map(chip => <button key={chip.id} type="button" className={button} aria-pressed={chip.id === device} onClick={() => setDevice(chip.id)}>{t(chip.label)}</button>)}
          </div>
          <div className="flex flex-wrap gap-1 px-2 pb-2">
            <button type="button" className={button} disabled={busy} onClick={() => void run({ kind: "validate", id: projectId })}>{t("jugglegame.validate")}</button>
            <button type="button" className={button} aria-pressed={checks} onClick={() => setChecks(!checks)}>{t("jugglegame.checks_title")}</button>
            <button type="button" className={button} disabled={busy} onClick={() => exportGame("zip")}>{t("jugglegame.export_package")}</button>
            <button type="button" className={button} disabled={busy} onClick={() => exportGame("playable")}>{t("jugglegame.export_playable")}</button>
            <button type="button" className={button} disabled={busy} onClick={() => exportGame("backup")}>{t("jugglegame.export_backup")}</button>
          </div>
        </>}
        {busy && !preview && <p role="status" className="p-3 text-sm">{t("jugglegame.trial_loading")}</p>}
        {error && <p role="alert" className="break-words p-3 text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="whitespace-pre-wrap break-all p-3 text-xs">{notice}</p>}
        {checks && project && <Suspense fallback={null}><JuggleGameCheckPanel project={project} checks={project.checks} /></Suspense>}
      </div>
      {preview && <GameStage lease={preview.lease} device={device} />}
    </aside>
  );
}
