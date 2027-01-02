import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { usePanelTabStore, type PanelTab } from "../session/panel/panel-tab-store";
import { GLOBAL_VOICE_SIDE_PANEL_KEY, useUiStateStore } from "../../shell/ui-state-store";
import { useWorkshops, WorkshopBoundary, type Project, type SongDelivery, type Workshop } from "./runtime";
import { awaitWorkshopTurn, observeWorkshopTurn, musicId, workshopCreation, workshopTurn, type ReadSnapshot } from "./chat-turn";
import { LyricResultContext, type LyricResult } from "./lyric-result";

type Action = { id: string; label: string; description: string; launch(): void; project?: boolean };
const Context = createContext<Action[]>([]);
export const useWorkshopActions = () => useContext(Context);
export type WorkshopEditTurn = { messageID: string; instruction: string; accepted(read: ReadSnapshot): Promise<void> };
type Chat = {
  id: string; label: string; exit(): void; instruction?: string; accepted(description: string): void;
  editing: boolean; pending: boolean; cancel(): void; feedback?: string;
  pickProject?(): void;
  creationInstruction?(text: string): string;
  advice?(text: string): boolean;
  prepare?(text: string): WorkshopEditTurn | undefined;
  prepareImage?(caption: string, image: Blob): { accepted(): boolean };
};
const ChatContext = createContext<Chat | null>(null);
export const useWorkshopChat = () => useContext(ChatContext);
const MusicEditContext = createContext<Chat | null>(null);
export const useMusicEdit = () => useContext(MusicEditContext);
const projectKey = (workspace: string, card?: Project) => card && JSON.stringify([workspace, card.id]);
const tabLabel = (item: Workshop, card?: Project) => card ? `${item.label} · ${card.title}` : item.label;
const noSubscription = () => () => {};

function boundCard(item: Workshop, workspace: string, session: string) {
  const library = item.api.projects?.(item.api.snapshot?.(workspace));
  return library?.projects.find(p => p.id === library.sessions[session]);
}

function visibleMusicKey(session: string) {
  const { sidePanelState } = useUiStateStore.getState();
  if (sidePanelState[session] !== "panel" || sidePanelState[GLOBAL_VOICE_SIDE_PANEL_KEY] === "voice") return;
  const panel = usePanelTabStore.getState().sessions[session];
  const tab = panel?.tabs.find(t => t.id === panel.activeTabId);
  if (tab?.type === "workshop" && tab.workshopId === musicId) return tab.projectKey;
}
function watchPanel(notify: () => void) {
  const offTabs = usePanelTabStore.subscribe(notify);
  const offUi = useUiStateStore.subscribe(notify);
  return () => { offTabs(); offUi(); };
}

export function openWorkshopTab(item: Workshop, workspace: string, session: string, card?: Project, launcher?: string) {
  const store = usePanelTabStore.getState();
  const tab = { type: "workshop" as const, workshopId: item.id, id: `workshop:${JSON.stringify([item.id, workspace, session])}`,
    label: tabLabel(item, card), projectKey: projectKey(workspace, card) };
  if (launcher && store.sessions[session]?.tabs.some(t => t.id === launcher && t.type === "launcher")) {
    store.replaceLauncher(session, launcher, tab);
  } else store.openTab(session, tab);
  const ui = useUiStateStore.getState();
  ui.setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, null);
  ui.setSidePanelState(session, "panel");
}

export type PanelWorkshop = Workshop & { scope?: string; current?: Project };
export function workshopForTab(items: PanelWorkshop[], tab?: PanelTab | null) {
  return tab?.type === "workshop" ? items.find(w => w.id === tab.workshopId && tab.projectKey === w.scope) : undefined;
}

// Each provider owns its persistence and session bindings. Keep one stable
// subscription across a variable number of installed providers, never hooks in a loop.
export function useSessionWorkshops(workspace?: string | null, session?: string | null) {
  const { items, loading, sample } = useWorkshops(Boolean(workspace && session));
  const source = useMemo(() => {
    let snapshots: (string | null | undefined)[] = [];
    return {
      read() {
        const next = items.map(({ api }) => workspace && api.ProjectPicker ? api.snapshot?.(workspace) : null);
        if (next.length !== snapshots.length || next.some((value, i) => value !== snapshots[i])) snapshots = next;
        return snapshots;
      },
      subscribe(notify: () => void) {
        const off = items.map(({ api }) => api.subscribe?.(notify));
        return () => off.forEach(fn => fn?.());
      },
    };
  }, [items, workspace]);
  const values = useSyncExternalStore(source.subscribe, source.read, source.read);
  const libraries = useMemo(() => items.map((item, index) => ({ item, library: item.api.projects?.(values[index]) })), [items, values]);
  useEffect(() => {
    if (!workspace) return;
    const labels = new Map<string, string>();
    for (const { item, library } of libraries) for (const card of library?.projects ?? []) {
      labels.set(`${item.id}:${projectKey(workspace, card)}`, tabLabel(item, card));
    }
    if (!labels.size) return;
    const { sessions } = usePanelTabStore.getState();
    const updates: typeof sessions = {};
    for (const [id, panel] of Object.entries(sessions)) {
      const tabs = panel.tabs.map(tab => {
        const label = tab.type === "workshop" && labels.get(`${tab.workshopId}:${tab.projectKey}`);
        return label && tab.label !== label ? { ...tab, label } : tab;
      });
      if (tabs.some((tab, i) => tab !== panel.tabs[i])) updates[id] = { ...panel, tabs };
    }
    if (Object.keys(updates).length) usePanelTabStore.setState({ sessions: { ...sessions, ...updates } });
  }, [workspace, libraries]);
  const panels = useMemo((): PanelWorkshop[] => !workspace || !session ? [] : libraries.flatMap(({ item, library }) => {
    const current = library?.projects.find(p => p.id === library.sessions[session]);
    if (item.api.ProjectPicker && !current) return [];
    return [{ ...item, current, scope: projectKey(workspace, current) }];
  }), [libraries, workspace, session]);
  const tools = useCallback((launcher?: string) => panels.map(item => ({ id: item.id, label: item.label,
    open: () => openWorkshopTab(item, workspace!, session!, item.current, launcher) })), [panels, workspace, session]);
  return { items, panels, tools, sample, loading };
}

export function SessionWorkshops({ workspace, session, enabled, children }: {
  workspace: string; session: string; enabled: boolean; children: ReactNode;
}) {
  const [dialog, setDialog] = useState<string>();
  const { items } = useWorkshops(enabled && !!workspace && !!session);
  // Selection is local UI state, not an executable token in pasted text or history.
  const [choice, choose] = useState<{ workspace: string; session: string; item: Workshop; card?: Project }>();
  const [pending, setPending] = useState(false);
  const [feedback, report] = useState<string>();
  const active = useRef<AbortController | null>(null);
  // First-song delivery crosses the selection -> visible project transition.
  // Hand it off once to that exact panel, not to any future tab or session.
  const song = useRef<SongDelivery & {
    workspace: string; session: string; item: Workshop;
    request: ReturnType<typeof workshopTurn>; read: ReadSnapshot;
  } | null>(null);
  const applying = useRef<AbortController | null>(null);
  const imageEpoch = useRef(0);
  const cancel = useCallback(() => { song.current = null; imageEpoch.current++; active.current?.abort(); active.current = null; setPending(false); }, []);
  // The composer chip is one-shot. A visible project supplies a separate edit
  // target; it never locks the ordinary composer, queue, attachments or menus.
  const music = !choice && enabled ? items.find(item => item.id === musicId && item.api.chatProject?.prepare) : undefined;
  const visibleKey = useSyncExternalStore(music ? watchPanel : noSubscription, () => music && visibleMusicKey(session), () => undefined);
  const musicIndex = useSyncExternalStore(music?.api.subscribe ?? noSubscription, () => music?.api.snapshot?.(workspace), () => null);
  const musicApi = music?.api;
  const continuation = useMemo(() => {
    if (!music || !visibleKey) return;
    const card = boundCard(music, workspace, session);
    if (card && visibleKey === projectKey(workspace, card)) return { workspace, session, item: music, card };
  }, [workspace, session, musicApi, musicIndex, visibleKey]);
  const current = choice?.workspace === workspace && choice.session === session ? choice : continuation;
  const [receipt, setReceipt] = useState<{ owner: typeof continuation; result: LyricResult }>();
  const available = current && items.find(item => item.api === current.item.api && item.id === current.item.id && item.version === current.item.version);
  // Sound and Music are text-only. Image workshops must retain their blocked selection so
  // a private reference cannot silently become an ordinary chat attachment.
  const textWorkshopUnavailable = !available && (current?.item.id === "workshop-sound" || current?.item.id === "workshop-music");
  const live = useRef<typeof choice>(undefined);
  const api = available?.api;
  useLayoutEffect(() => {
    if (choice && (!current || textWorkshopUnavailable)) {
      choose(undefined);
      report(undefined);
      if (textWorkshopUnavailable) toast.info(t(choice.item.id === "workshop-music" ? "composer.music_unavailable" : "composer.sound_unavailable"));
    }
    live.current = api ? current : undefined;
    setReceipt(undefined);
    setPending(false);
    return () => { imageEpoch.current++; live.current = undefined; active.current?.abort(); active.current = null; };
  }, [choice, current, api, textWorkshopUnavailable]);
  useEffect(() => {
    const job = song.current;
    if (!job) return;
    song.current = null;
    if (!continuation || !available || workspace !== job.workspace || session !== job.session ||
        available.api !== job.item.api || available.version !== job.item.version || continuation.card.id !== job.card.id) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]);
    const valid = () => live.current === continuation && !controller.signal.aborted &&
      visibleMusicKey(session) === projectKey(workspace, job.card) && boundCard(available, workspace, session)?.id === job.card.id;
    const turnId = job.request.messageID;
    const done = (count: number | void) => {
      if (count) setReceipt({ owner: continuation, result: { turnId, count } });
      toast.info(t("composer.music_song_ready"));
    };
    void awaitWorkshopTurn(job.read, session, job.request, signal).then(result => {
      if (!valid() || active.current !== controller) return;
      signal.throwIfAborted();
      if (result.kind === "plan") return done(job.apply(result.value, signal));
      const reply = result.reply;
      const options = reply && job.fromText?.(reply.text, signal);
      if (!reply || !options?.length) { toast.info(t("composer.music_no_song")); return; }
      if (options.length === 1 && options[0].automatic) return done(options[0].importLyrics(signal));
      let used = false;
      setReceipt({ owner: continuation, result: {
        turnId, choices: options.map(({ title, preview, automatic }) => ({ title, preview, automatic })),
        async choose(index) {
          if (used || !valid() || active.current || !options[index]) return;
          used = true;
          const check = new AbortController();
          active.current = check;
          const verifying = AbortSignal.any([check.signal, AbortSignal.timeout(15000)]);
          try {
            // Reject a reverted, superseded or edited reply even while the UI
            // is still showing the old candidate. No second model request.
            const latest = observeWorkshopTurn(await job.read(verifying), session, job.request);
            verifying.throwIfAborted();
            if (!valid() || active.current !== check) return;
            if (latest?.kind !== "discussion" || latest.reply?.messageID !== reply.messageID || latest.reply.text !== reply.text) throw Error("stale_reply");
            done(options[index].importLyrics(verifying));
          } catch {
            if (valid()) { setReceipt(undefined); toast.warning(t("composer.music_no_song")); }
          } finally { if (active.current === check) active.current = null; }
        },
      } });
    }).catch(() => {
      if (!controller.signal.aborted && valid()) toast.warning(t("composer.music_no_song"));
    }).finally(() => {
      if (active.current === controller) { active.current = null; setPending(false); }
    });
  }, [continuation, api, workspace, session, choice]);
  function exit() { cancel(); live.current = undefined; choose(undefined); report(undefined); }
  const bound = (item: Workshop) => boundCard(item, workspace, session);
  // Panel actions run outside the composer subtree. Reflect only confirmed changes
  // to this workshop's binding; never turn a normal chat into a workshop chat.
  const raw = useSyncExternalStore(api?.subscribe ?? noSubscription, () => api?.snapshot?.(workspace), () => null);
  useLayoutEffect(() => {
    // A chat command can publish its own new binding before apply() resolves.
    // Let the originating turn open the tab and report success before reconciling.
    if (!available || !current || available.id === musicId || !api?.chatProject?.prepare || !api.subscribe || applying.current) return;
    const card = boundCard(available, workspace, session);
    if (!card || (card.id === current.card?.id && card.title === current.card.title)) return;
    cancel();
    report(undefined);
    choose({ ...current, card });
  }, [raw, available, current, api, workspace, session, cancel, pending]);
  const scope = (item: Workshop) => JSON.stringify([item.id, item.version, workspace, session]);
  function enter(item: Workshop, card?: Project) {
    exit();
    if (card) openWorkshopTab(item, workspace, session, card);
    if (!card || (item.id !== musicId && item.api.chatProject?.prepare)) choose({ workspace, session, item, card });
  }
  const chat: Chat | null = current && !textWorkshopUnavailable ? {
    id: current.item.id, label: tabLabel(current.item, current.card), exit,
    editing: !!current.card, pending, cancel, feedback,
    pickProject: available?.api.ProjectPicker && available.id !== musicId ? () => setDialog(scope(available)) : undefined,
    instruction: available?.api.chatProject?.instruction,
    creationInstruction: available?.id === musicId ? api?.chatProject?.creationInstruction : undefined,
    advice: available?.id === musicId ? api?.chatProject?.advice : undefined,
    prepareImage: available && api?.chatProject?.image ? (caption, image) => {
      const deliver = available.api.chatProject!.image!;
      const id = current.card?.id ?? (!api.chatProject?.prepare ? bound(available)?.id : undefined);
      const valid = () => live.current === current && !active.current && bound(available)?.id === id;
      if (!valid()) throw Error("stale_project");
      const epoch = ++imageEpoch.current;
      return { accepted() {
        if (epoch !== imageEpoch.current || !valid()) return false;
        imageEpoch.current++;
        const card = deliver(workspace, session, id, caption, image);
        enter(available, card);
        return true;
      } };
    } : undefined,
    prepare: current.card ? (text) => {
      const card = current.card!;
      const valid = () => live.current === current && !!available && bound(available)?.id === card.id &&
        (available.id !== musicId || visibleMusicKey(session) === projectKey(workspace, card));
      if (!available || !api?.chatProject?.prepare || active.current || !valid()) throw Error("stale_project");
      const edit = api.chatProject.prepare(workspace, session, card.id, text);
      const request = workshopTurn(edit.instruction, available.id);
      // Use the existing tool-free workshop envelope for read-only consultations.
      // This is still an existing-project turn; no creation callback is invoked.
      const readOnly = available.id === musicId && edit.readOnly;
      if (readOnly) request.instruction = workshopCreation(musicId, edit.instruction);
      let consumed = false;
      return { ...request, async accepted(read) {
        if (consumed || active.current || !valid()) return;
        consumed = true;
        edit.admitted?.();
        if (readOnly) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
        active.current = controller;
        setPending(true);
        report(undefined);
        try {
          const result = await awaitWorkshopTurn(read, session, request, signal);
          if (!valid()) throw Error("stale_project");
          if (result.kind === "discussion") { report(t("composer.workshop_unchanged")); return; }
          signal.throwIfAborted();
          applying.current = controller;
          const message = await edit.apply(result.value, signal);
          signal.throwIfAborted();
          const next = bound(available);
          if (!next || live.current !== current) return;
          if (next.id !== card.id || next.title !== card.title) enter(available, next);
          if (available.id === musicId) toast.info(message);
          else report(message);
        } catch {
          if (!controller.signal.aborted) {
            if (available.id === musicId) toast.warning(t("composer.workshop_edit_failed"));
            else report(t("composer.workshop_edit_failed"));
          }
        } finally {
          if (applying.current === controller) applying.current = null;
          if (active.current === controller) { active.current = null; setPending(false); }
        }
      } };
    } : available?.id === musicId && api?.chatProject?.prepareSong ? text => {
      const plan = api.chatProject!.prepareSong!(text);
      if (!plan) return;
      const request = workshopTurn(plan.instruction, musicId);
      request.songText = true;
      let consumed = false;
      return { ...request, async accepted(read) {
        if (consumed || live.current !== current || active.current) return;
        consumed = true;
        try {
          const delivery = plan.start(workspace, session);
          enter(available, delivery.card);
          song.current = { ...delivery, workspace, session, item: available, read, request };
        } catch { toast.error(t("composer.workshop_create_failed")); }
      } };
    } : undefined,
    accepted(description) {
      if (current.card || live.current !== current || !available?.api.chatProject || !description.trim()) return;
      exit();
      try {
        const card = available.api.chatProject.create(workspace, session, description.trim());
        enter(available, card);
      } catch { toast.error(t("composer.workshop_create_failed")); }
    },
  } : null;
  const selected = items.find(item => dialog === scope(item));
  const Picker = selected?.api.ProjectPicker;
  useEffect(() => { if (!selected) setDialog(undefined); }, [selected]);
  const actions = items.map((item): Action => {
    const base = { id: item.id, label: item.label, description: item.description };
    if (item.api.chatProject) return { ...base, project: true, launch: () => {
      if (item.id === musicId) { enter(item); return; }
      const card = item.api.chatProject?.prepare ? bound(item) : undefined;
      if (current?.item.api === item.api) {
        if (card) openWorkshopTab(item, workspace, session, card);
        return;
      }
      enter(item, card);
    } };
    // Picker-only packages still work through the same single menu entry.
    return { ...base, launch: item.api.ProjectPicker ? () => setDialog(scope(item)) : () => openWorkshopTab(item, workspace, session) };
  });
  return <Context.Provider value={actions}>
    <ChatContext.Provider value={continuation ? null : chat}>
      <MusicEditContext.Provider value={continuation ? chat : null}>
        <LyricResultContext.Provider value={receipt && receipt.owner === continuation ? receipt.result : null}>{children}</LyricResultContext.Provider>
      </MusicEditContext.Provider>
    </ChatContext.Provider>
    {selected && Picker && <WorkshopBoundary workshop={selected} key={dialog}><Picker workspace={workspace} session={session}
      open={card => enter(selected, card)} close={() => setDialog(undefined)} /></WorkshopBoundary>}
  </Context.Provider>;
}
