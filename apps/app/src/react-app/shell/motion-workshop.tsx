/** @jsxImportSource react */
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { MotionHandoff } from "@/components/chat/motion-handoff";
import { t } from "@/i18n";

type Video = { path: string; title: string; projectId: string };
type WorkshopProps = {
  handoff?: MotionHandoff | null;
  initialTemplate?: string;
  videos: Video[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onPick: () => Promise<string | null>;
  onCreate: (folder: string, template: string) => void;
  onOpen: (video: Video) => void;
};

export function MotionWorkshop(props: WorkshopProps) {
  return <Dialog open onOpenChange={open => { if (!open && !props.busy) props.onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{t("navigation.jugglemotion")}</DialogTitle>
        <DialogDescription>每行文案生成一个 4 秒镜头，每行最多 96 字。</DialogDescription>
      </DialogHeader>
      <MotionWorkshopBody {...props} />
    </DialogContent>
  </Dialog>;
}

export function MotionWorkshopBody(props: WorkshopProps) {
  const input = props.handoff;
  const [copy, setCopy] = useState(input
    ? ("text" in input ? input.text : "我的视频")
    : props.initialTemplate ?? "JuggleWork 新版发布\n快速找到工作资料\n与团队一起创作\n立即体验");
  const [authorized, setAuthorized] = useState(false);
  const [folder, setFolder] = useState("");
  const [pickError, setPickError] = useState("");
  const [picking, setPicking] = useState(false);
  const scenes = copy.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const valid = scenes.length > 0 && scenes.length <= 100 && scenes.every(line => line.length <= 96 && !/[\p{Cs}\x00-\x08\x0b-\x1f]/u.test(line));
  async function choose() {
    setPicking(true);
    setPickError("");
    try {
      const selected = await props.onPick();
      if (selected) { setFolder(selected); setAuthorized(false); }
    } catch {
      setPickError("无法选择目录，请重试。");
    } finally {
      setPicking(false);
    }
  }
  return <fieldset disabled={props.busy || picking} className="grid min-w-0 gap-3 text-sm">
    <textarea aria-label="分镜文案" rows={4} value={copy} maxLength={32000}
      className="rounded-lg border border-dls-border bg-transparent p-3" onChange={event => { setCopy(event.target.value); setAuthorized(false); }} />
    {valid ? <>
      <p>模板预览 · {scenes.length} 镜 · {scenes.length * 4} 秒</p>
      <ol className="grid max-h-52 grid-cols-2 gap-2 overflow-y-auto">
        {scenes.map((line, i) => <li key={i} className="flex min-h-24 flex-col rounded-lg bg-gradient-to-br from-indigo-950 to-slate-800 p-3 text-white">
          <span className="text-xs text-indigo-200">{i * 4}–{i * 4 + 4} 秒</span>
          <span className="my-auto break-all text-center font-medium">{line}</span>
        </li>)}
      </ol>
    </> : <p role="alert">请输入 1 至 100 行有效文案，每行最多 96 字。</p>}
    <div className="flex items-center gap-3">
      <Button variant="outline" onClick={choose}>选择空目录</Button>
      <span className="truncate text-dls-secondary" title={folder}>{folder || "尚未选择"}</span>
    </div>
    {input && <div className="space-y-2 break-all rounded-lg border border-dls-border p-3">
      {"jobId" in input && <p>从当前工作区复制 artifacts/{input.name}（{input.bytes} 字节）到新工程 assets/，作为首镜背景静音循环播放。</p>}
      <p>目标：{folder || "请选择空目录"}。不会复制会话或自动发送消息。</p>
      <label className="flex items-center gap-2"><input type="checkbox" disabled={!folder || !valid} checked={authorized}
        onChange={event => setAuthorized(event.target.checked)} />授权使用以上文案{"jobId" in input ? "并复制该视频" : ""}</label>
    </div>}
    <Button disabled={!valid || !folder || props.busy || picking || (!!input && !authorized)} onClick={() => {
      if (valid && folder && (!input || authorized)) props.onCreate(folder, scenes.join("\n"));
    }}>创建视频工程</Button>
    {(pickError || props.error) && <p role="alert" className="text-destructive">{pickError || props.error}</p>}
    {!input && <><h3 className="border-t border-dls-border pt-3 font-medium">我的视频</h3>
    {!props.videos.length && <p className="text-dls-secondary">暂无本地视频工程</p>}
    {props.videos.map(video => <button key={video.path} className="min-w-0 rounded-lg p-2 text-left hover:bg-dls-hover"
      onClick={() => props.onOpen(video)}>
      <span className="block truncate">{video.title}</span>
      <span className="block truncate text-xs text-dls-secondary" title={video.path}>{video.path}</span>
    </button>)}</>}
  </fieldset>;
}
