import { useEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "@/app/lib/desktop";
import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { parseMotionProject, type MotionProject } from "../chat/motion-project";
import { savedStoryboards, storyboardKey } from "@/app/lib/session-storyboards";
import { pinAnimation, animationAsset, type AnimationAssetClient, type AnimationExport } from "./animation-clip";
import type { StudioValue } from "./hyperframes-project";
export type ShotTarget = { workspaceId: string; sessionId: string; insert?: boolean; key: string; projectId: string; sceneId: string; revision: number };
type Client = AnimationAssetClient & Pick<JuggleWorkServerClient, "motionProject">;
export type StoryboardProps = { client?: Client | null; workspaces?: readonly WorkspaceInfo[] };

export function StoryboardImport({ client, workspaces, value, render, initial, onApplied }: {
  client: Client; workspaces: readonly WorkspaceInfo[]; value: StudioValue; render: () => Promise<AnimationExport | undefined>;
  initial?: ShotTarget; onApplied?: (shot: ShotTarget) => void;
}) {
  const targets = workspaces.filter(w => w.workspaceType === "local" && !w.hidden &&
    w.projectType === "motion" && w.motionProjectId).map(w => ({
      id: w.id, key: w.id, scope: undefined as string | undefined, motionProjectId: w.motionProjectId, name: w.name || w.path,
    }));
  const ids = savedStoryboards(storyboardKey(value.workspaceId, value.sessionId));
  ids.forEach((id, index) => targets.push({ id: value.workspaceId, key: "project:" + id, scope: id,
    motionProjectId: id, name: `本会话分镜 ${ids.length - index} · ${id.slice(0, 8)}` }));
  if (initial && initial.key === "project:" + initial.projectId && !targets.some(t => t.key === initial.key) &&
      workspaces.some(w => w.id === initial.workspaceId && w.workspaceType === "local" && !w.hidden)) {
    targets.push({ key: initial.key, id: initial.workspaceId, scope: initial.projectId, motionProjectId: initial.projectId,
      name: "原分镜 · " + initial.projectId.slice(0, 8) });
  }
  const [targetId, select] = useState(initial?.key ?? "");
  const target = targets.find(w => w.key === targetId);
  const [project, setProject] = useState<MotionProject>();
  const [sceneId, setScene] = useState<string>();
  const [insert, setInsert] = useState(false);
  const [message, notify] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const asset = useRef<{ id: string; clip: Awaited<ReturnType<typeof animationAsset | typeof pinAnimation>> } | undefined>(undefined);
  useEffect(() => {
    setProject(undefined);
    setScene(undefined);
    setInsert(false);
    notify("");
    if (!target?.motionProjectId) return;
    const expected = target.motionProjectId;
    let current = true;
    (target.scope ? client.motionProject(target.id, undefined, target.scope) : client.motionProject(target.id)).then(raw => {
      if (!current) return;
      const next = parseMotionProject(JSON.stringify(raw), expected);
      setProject(next);
      if (initial?.key === target.key && initial.projectId === next.id) {
        if (next.scenes.some(s => s.id === initial.sceneId) && next.revision === initial.revision) {
          setScene(initial.sceneId);
          setInsert(!!initial.insert);
        } else notify("分镜已变化，请重新选择目标镜头。");
      } else setScene("");
    }).catch(() => { if (current) notify("读取工程失败，请刷新。"); });
    return () => { current = false; };
  }, [client, target?.id, target?.motionProjectId, target?.key, attempt, initial]);

  async function apply() {
    if (sceneId === undefined || pending.current || !project || project.id !== target?.motionProjectId || !target) return;
    pending.current = true;
    setBusy(true);
    notify("");
    try {
      if (target.id === value.workspaceId && (!initial || initial.key !== target.key || initial.sessionId === value.sessionId)) {
        asset.current = { id: target.key, clip: await pinAnimation(value) };
      } else if (asset.current?.id !== target.key) {
        const video = await render();
        if (!video) return;
        asset.current = { id: target.key, clip: await animationAsset(client, value, video, target.id, target.scope) };
      }
      const command = {
        projectId: project.id, revision: project.revision, sceneId: sceneId || project.scenes[0].id,
        append: !sceneId || insert, ...(insert ? { insertAfter: true as const } : {}), ...asset.current.clip,
      };
      const result = target.scope ? await client.motionProject(target.id, command, target.scope)
        : await client.motionProject(target.id, command);
      const saved = parseMotionProject(JSON.stringify(result), project.id);
      setProject(saved);
      const selected = insert ? saved.scenes[project.scenes.findIndex(s => s.id === sceneId) + 1].id
        : sceneId || saved.scenes[saved.scenes.length - 1].id;
      setScene(selected);
      setInsert(false);
      if (mounted.current) onApplied?.({ key: target.key, workspaceId: target.id, projectId: saved.id, revision: saved.revision, sceneId: selected,
        sessionId: initial?.key === target.key ? initial.sessionId : value.sessionId });
      notify("已应用到分镜，可在工程中预览或撤销。");
    } catch {
      notify("应用失败，请检查动效来源和工程版本，刷新工程后重试。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!targets.length) return null;
  return <fieldset disabled={busy} className="flex flex-wrap items-center gap-2">
    <select aria-label="目标视频工程" className="max-w-full bg-transparent" value={targetId}
      onChange={e => select(e.currentTarget.value)}>
      <option value="">将动效加入视频工程…</option>
      {targets.map(w => <option key={w.key} value={w.key}>{w.name}</option>)}
    </select>
    {target && <button type="button" onClick={() => retry(n => n + 1)}>刷新</button>}
    {target && project && project.id === target.motionProjectId && <>
      <select aria-label="目标分镜" className="max-w-full bg-transparent" value={sceneId ?? "__choose"}
        onChange={e => { setScene(e.currentTarget.value); if (!e.currentTarget.value) setInsert(false); notify(""); }}>
        {sceneId === undefined && <option value="__choose" disabled>请选择镜头</option>}
        <option value="">追加到末尾</option>
        {project.scenes.map((scene, i) => <option key={scene.id} value={scene.id}>
          {i + 1} · {scene.title} · {(scene.frames / project.fps).toFixed(2)} 秒
        </option>)}
      </select>
      {sceneId && <select aria-label="动效放置方式" className="bg-transparent" value={insert ? "insert" : "replace"}
        onChange={event => setInsert(event.currentTarget.value === "insert")}>
        <option value="insert">插入镜头后</option>
        <option value="replace">替换画面，保留时长</option>
      </select>}
      <button type="button" disabled={sceneId === undefined} className="rounded-lg bg-gray-3 px-3 py-2" onClick={apply}>
        {busy ? "正在应用…" : insert ? "插入动效" : sceneId ? "更新镜头" : "追加动效分镜"}
      </button>
    </>}
    {message && <span role="status">{message}</span>}
  </fieldset>;
}
