import { useEffect, useRef, useState } from "react";
import type { MeetingScreenSource } from "@jugglework/types/desktop-ipc";
import { listMeetingScreenSources, chooseMeetingScreenSource } from "@/app/lib/desktop";
import { MeetingDialog } from "./meeting-page";
import { MeetingIcon as Icon } from "./meeting-icons";

import { MeetingPermissionNotice, MeetingPermissionRestart } from "./permission-notice";
import { ensureMeetingPermission } from "./media-permission";
import { useMeetingStore } from "./store";
import { MeetingDocPicker } from "./meeting-doc-picker";

async function listSharedScreens(requestId: string) {
  await ensureMeetingPermission("screen");
  return listMeetingScreenSources(requestId);
}

// The in-app whiteboard is offered next to native sources but never reaches
// the main process: choosing it cancels this capture and opens the stage board.
export const WHITEBOARD_SOURCE_ID = "jugglework:whiteboard";
type PickerSource = Omit<MeetingScreenSource, "kind"> & { kind: MeetingScreenSource["kind"] | "whiteboard" };
const WHITEBOARD_SOURCE: PickerSource = { id: WHITEBOARD_SOURCE_ID, kind: "whiteboard", name: "会议白板", thumbnail: "", appIcon: "", appKey: "" };
const FILTERS = [{ key: "all", name: "全部", icon: "grid" }, { key: "screen", name: "桌面", icon: "monitor" },
  { key: "whiteboard", name: "白板", icon: "whiteboard" }, { key: "window", name: "窗口", icon: "window" }] as const;

export function MeetingScreenPicker({ requestId, ownerDocument, onClose, onShareDoc, tab = "capture", onTabChange, onChooseWhiteboard,
  listSources = listSharedScreens, chooseSource = chooseMeetingScreenSource,
}: { requestId: string | null; ownerDocument?: Document; onClose: () => void;
  onShareDoc?: (workspaceId: string, docId: string) => Promise<void>;
  tab?: "capture" | "docs"; onTabChange?: (tab: "capture" | "docs", devices?: MediaDevices) => void;
  /** Present when the collaborative board is available; called after closing the picker. */
  onChooseWhiteboard?: () => void;
  listSources?: typeof listMeetingScreenSources; chooseSource?: typeof chooseMeetingScreenSource }) {
  const [sources, setSources] = useState<MeetingScreenSource[]>([]);
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const filtersRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState({ left: false, right: false });
  const hasWhiteboard = !!onChooseWhiteboard;
  useEffect(() => {
    const rail = filtersRef.current;
    if (!rail) return;
    const update = () => setScrollable({ left: rail.scrollLeft > 1, right: rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1 });
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    rail.addEventListener("scroll", update, { passive: true });
    update();
    return () => { observer.disconnect(); rail.removeEventListener("scroll", update); };
  }, [sources, tab, hasWhiteboard]);
  function scrollFilters(direction: number) {
    const rail = filtersRef.current;
    if (rail) rail.scrollBy({ left: direction * Math.max(144, rail.clientWidth * .75), behavior: "smooth" });
  }
  async function refresh() {
    if (!requestId) { setLoading(false); setSources([]); setSelected(""); setError(""); return; }
    const sequence = ++generation.current;
    setLoading(true); setError("");
    try {
      const next = await listSources(requestId);
      if (sequence !== generation.current) return;
      setSources(next);
      setSelected(previous => previous === WHITEBOARD_SOURCE_ID || next.some(source => source.id === previous) ? previous : "");
      setFilter(previous => ["all", "screen", "whiteboard", "window"].includes(previous) || next.some(source => source.appKey === previous) ? previous : "all");
    } catch (cause) {
      if (sequence === generation.current) {
        setSources([]);
        setSelected("");
        setError(cause instanceof Error ? cause.message : "无法获取共享画面，请重试。");
      }
    } finally { if (sequence === generation.current) setLoading(false); }
  }
  useEffect(() => {
    setSources([]); setSelected("");
    void refresh();
    return () => { generation.current++; };
  }, [requestId]);
  const nativeSources = requestId ? sources : [];
  const apps = [...new Map(nativeSources.filter(source => source.appKey).map(source => [source.appKey, source])).values()];
  // Desktops first, then the whiteboard, then windows.
  const ordered: PickerSource[] = onChooseWhiteboard
    ? [...nativeSources.filter(source => source.kind === "screen"), WHITEBOARD_SOURCE, ...nativeSources.filter(source => source.kind !== "screen")]
    : nativeSources;
  const activeFilter = !onChooseWhiteboard && filter === "whiteboard" ? "all" : filter;
  const visible = ordered.filter(source => activeFilter === "all" || source.kind === activeFilter || source.appKey === activeFilter);
  const filters = FILTERS.filter(item => item.key !== "whiteboard" || onChooseWhiteboard);
  const selection = visible.find(source => source.id === selected);
  function changeFilter(value: string) { setFilter(value); setSelected(""); }
  async function confirm() {
    if (!selection || submitting || (loading && selection.kind !== "whiteboard")) return;
    if (selection.kind === "whiteboard") {
      // Cancel the pending native capture first; the board opens in the stage.
      onClose();
      onChooseWhiteboard?.();
      return;
    }
    setSubmitting(true); setError("");
    try {
      if (requestId && await chooseSource(requestId, selection.id)) {
        useMeetingStore.setState({ sharingMainWindow: selection.isMainWindow === true });
        onClose();
      }
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法开始共享，请重试。"); }
    finally { setSubmitting(false); }
  }
  const captureLabel = onChooseWhiteboard ? "桌面、窗口与白板" : "桌面与窗口";
  const tabs = onTabChange ? <div className="segmented screen-share-tabs" role="group" aria-label="共享类型">
    <button disabled={submitting} aria-pressed={tab === "capture"} onClick={event => { if (tab !== "capture") onTabChange("capture", event.currentTarget.ownerDocument.defaultView?.navigator.mediaDevices); }}>{captureLabel}</button>
    <button disabled={submitting} aria-pressed={tab === "docs"} onClick={() => { if (tab !== "docs") onTabChange("docs"); }}>云文档</button>
  </div> : null;
  // 两个标签共用同一个对话框，切换只替换内容；重新挂载会重放进场动画和背景模糊，看起来像闪烁。
  return <MeetingDialog title={tabs ? "共享" : captureLabel} className="meeting-screen-dialog" ownerDocument={ownerDocument} onClose={onClose}>
    {tabs}
    {tab === "docs" ? <MeetingDocPicker onClose={onClose} onConfirm={onShareDoc} /> : <>
    <p className="screen-picker-hint">{onChooseWhiteboard ? "选择要共享的画面，或打开本次会议的协作白板" : "选择要共享的画面，其他参会者将只能看到你选择的内容"}</p>
    <div className="screen-filter-row">
      <button className="ghost icon-button screen-filter-nav" aria-label="向左浏览应用" disabled={!scrollable.left} onClick={() => scrollFilters(-1)}><Icon name="chevronLeft" /></button>
      <div className="screen-filters" ref={filtersRef} role="group" aria-label="共享内容筛选">
        {filters.map(item =>
          <button key={item.key} className="screen-filter" aria-pressed={activeFilter === item.key} onClick={() => changeFilter(item.key)}>
            <span className="screen-filter-icon"><Icon name={item.icon} /></span><span className="screen-filter-label">{item.name}</span>
          </button>)}
        {apps.map(app => {
          const label = sources.filter(source => source.appKey === app.appKey).map(source => source.name).join("、");
          return <button key={app.appKey} className="screen-filter app-filter" title={label} aria-label={`筛选窗口：${label}`}
            aria-pressed={activeFilter === app.appKey} onClick={() => changeFilter(app.appKey)}>
            <span className="screen-filter-icon"><img src={app.appIcon} alt="" /></span>
          </button>;
        })}
      </div>
      <button className="ghost icon-button screen-filter-nav" aria-label="向右浏览应用" disabled={!scrollable.right} onClick={() => scrollFilters(1)}><Icon name="chevronRight" /></button>
      <button className="ghost icon-button screen-filter-nav" aria-label="刷新共享列表" disabled={!requestId || loading || submitting} onClick={() => void refresh()}><Icon name="refresh" /></button>
    </div>
    <div className="screen-source-list" aria-busy={loading}>
      {requestId && loading && !nativeSources.length && !visible.length ? <div className="screen-picker-empty" role="status"><Icon name="monitor" /><span>正在获取可共享的画面…</span></div> :
        !requestId && !visible.length ? <div className="screen-picker-empty" role="status"><Icon name="monitor" /><span>共享选择已结束</span><button onClick={event => onTabChange?.("capture", event.currentTarget.ownerDocument.defaultView?.navigator.mediaDevices)}>重新获取</button></div> :
        !visible.length ? <div className="screen-picker-empty"><Icon name="window" /><span>{error ? "暂时无法获取画面" : "没有可共享的窗口"}</span><small>打开需要共享的窗口后，点击右上角刷新</small></div> :
        <div className="screen-source-grid" role="group" aria-label="选择共享画面">{visible.map(source =>
          <button key={source.id} className={`screen-source${source.kind === "whiteboard" ? " whiteboard-source" : ""}`} aria-pressed={selected === source.id}
            disabled={submitting || (loading && source.kind !== "whiteboard")}
            onClick={() => setSelected(source.id)} title={source.name}>
            <span className="screen-source-preview">
              {source.kind === "whiteboard" ? <span className="whiteboard-source-art"><Icon name="whiteboard" /><small>打开会议协作白板</small></span>
                : source.thumbnail ? <img className="screen-thumbnail" src={source.thumbnail} alt="" />
                : <span className="screen-preview-unavailable"><Icon name={source.kind === "screen" ? "monitor" : "window"} />预览不可用</span>}
              <span className="screen-source-badge">{source.appIcon ? <img src={source.appIcon} alt="" /> : <Icon name={source.kind === "screen" ? "monitor" : source.kind === "whiteboard" ? "whiteboard" : "window"} />}</span>
              <span className="screen-source-check"><Icon name="check" /></span>
            </span><span className="screen-source-name">{source.name}</span>
          </button>)}</div>}
    </div>
    {error ? <MeetingPermissionNotice message={error} onClose={() => setError("")} /> :
      <div className="screen-picker-status" role="status">{!requestId && visible.length && onTabChange ?
        <button onClick={event => onTabChange("capture", event.currentTarget.ownerDocument.defaultView?.navigator.mediaDevices)}>重新获取共享画面</button>
        : loading ? "正在刷新…" : ""}</div>}
    <MeetingPermissionRestart />
    <div className="modal-foot screen-picker-foot"><span title={selection?.name}>{selection ? `已选择：${selection.name}` : onChooseWhiteboard ? "请选择桌面、窗口或白板" : "请选择一个桌面或窗口"}</span>
      <button onClick={onClose}>取消</button><button className="primary" disabled={!selection || submitting || (loading && selection.kind !== "whiteboard")} onClick={() => void confirm()}>{submitting ? "正在共享…" : selection?.kind === "whiteboard" ? "打开白板" : "开始共享"}</button>
    </div>
    </>}
  </MeetingDialog>;
}
