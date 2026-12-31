import { useEffect, useState } from "react";
import { ArrowUpRight, FileText, FolderOpen, Image, Play, Sheet } from "lucide-react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { ResultFile } from "@jugglework/types/workflows";
import { openWorkflowResult } from "@/app/lib/desktop";
import { isSupportedFileWindowPath } from "@jugglework/types/file-window";
import { describe, type Act } from "./controls";
import type { API, Detail } from "./client";

const sheet = (name: string) => /\.(csv|tsv|xlsx?|ods)$/i.test(name);
const media = (mime: string) => /^(audio|video)\//.test(mime);
const size = (n: number) =>
  n < 1024 ? n + " B" : n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";

/** 只给已登记的本机文件生成可点击的内部链接，保留原始来源核对。 */
export function reportHtml(text: string, files: ResultFile[] = [], videos: string[] = [], links = true) {
  const renderer = new marked.Renderer();
  const find = (href: string) => files.find((file) => file.refs.some((ref) => ref === href || encodeURI(ref) === href));
  const link = renderer.link.bind(renderer);
  renderer.link = (token) => {
    const file = find(token.href);
    const index = videos.indexOf(token.href);
    const target = file ? "file-" + file.id : index >= 0 ? "video-" + index : "";
    return target ? '<a href="#' + target + '">' + renderer.parser.parseInline(token.tokens) + "</a>" : link(token);
  };
  renderer.image = (token) => {
    const file = find(token.href);
    const label = renderer.parser.parseInline(token.tokens);
    return file && label ? '<a href="#file-' + file.id + '">' + label + "</a>" : "";
  };
  renderer.html = () => "";
  return DOMPurify.sanitize(marked.parse(text, { async: false, renderer }), {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "em",
      "h1",
      "h2",
      "h3",
      "ul",
      "ol",
      "li",
      "code",
      "pre",
      "blockquote",
      "table",
      "tr",
      "th",
      "td",
      "tbody",
      "thead",
      ...(links ? ["a"] : []),
    ],
    ALLOWED_ATTR: ["href"],
    ALLOWED_URI_REGEXP: /^(?:https:\/\/github\.com\/|#file-[a-f0-9]{24}$|#video-\d+$)/i,
  });
}

/** 外部视频只识别 HTTPS 直链。用户确认来源前不发起请求。 */
export function resultVideos(text: string) {
  const urls = new Set<string>();
  for (const match of text.matchAll(/https:\/\/[^\s<>"'\x60()，。]+/gi)) {
    try {
      const url = new URL(match[0]);
      if (!url.username && !url.password && /\.(mp4|m4v|mov|webm|ogv)$/i.test(url.pathname)) urls.add(match[0]);
      if (urls.size >= 8) break;
    } catch {
      // 非完整网址仍按正文显示。
    }
  }
  return [...urls];
}

function ExternalVideo({ url, index }: { url: string; index: number }) {
  const [state, set] = useState<"idle" | "playing" | "failed">("idle");
  const source = new URL(url);
  return (
    <section className="resultMedia" id={"video-" + index}>
      {state === "playing" ? (
        <video title={source.hostname} src={url} controls playsInline autoPlay onError={() => set("failed")} />
      ) : (
        <button onClick={() => set("playing")}>
          <Play size={15} />
          {state === "failed" ? "重新加载" : "播放外部视频"} · {source.host}
        </button>
      )}
      {state === "failed" && <small role="alert">无法播放，请检查链接是否已过期或视频格式是否受支持。</small>}
    </section>
  );
}

type Props = { api: API; r: Detail; act: Act };
function LocalMedia({ api, run, file, first }: { api: API; run: string; file: ResultFile; first: boolean }) {
  const { id, mime, name } = file;
  const [load, start] = useState(first && file.bytes <= 16 * 1024 * 1024);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!load) return;
    let live = true,
      url = "";
    void api
      .file(run, id)
      .then((bytes) => {
        if (!live) return;
        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setSrc(url);
      })
      .catch((e) => {
        if (live) setError(describe(e));
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, run, id, mime, load]);
  const video = mime.startsWith("video/");
  if (!load)
    return (
      <button onClick={() => start(true)}>
        <Play size={16} />
        加载{video ? "视频" : "音频"} · {size(file.bytes)}
      </button>
    );
  if (error) return <small role="alert">{error}</small>;
  if (!src) return <small role="status">正在加载预览…</small>;
  const failed = () => setError("无法播放此格式，请点击文件名查看。");
  return video ? (
    <video title={name} controls playsInline preload="metadata" src={src} onError={failed} />
  ) : (
    <audio title={name} controls preload="metadata" src={src} onError={failed} />
  );
}

/** 概览和运行详情共用文件浏览器入口，内嵌媒体保留播放控件。 */
export function ResultFiles({ api, r, act, videos }: Props & { videos: string[] }) {
  const files = r.resultFiles ?? [];
  function fileAction(file: ResultFile) {
    const supported = isSupportedFileWindowPath(file.name);
    return {
      title: (supported ? "在 JuggleWork 文件浏览器打开" : "在文件夹中显示") + " · " + file.path,
      "aria-label": (supported ? "打开 " : "在文件夹中显示 ") + file.name,
      onClick: () => act(() => openWorkflowResult({ scope: api.scope, runId: r.id, key: file.id })),
    };
  }
  const docs = files.filter((file) => !media(file.mime));
  return (
    <>
      {!!docs.length && (
        <div className="outputFiles" role="group" aria-label="成果文件">
          {docs.map((file) => {
            const Icon = !isSupportedFileWindowPath(file.name)
              ? FolderOpen
              : file.mime.startsWith("image/")
                ? Image
                : sheet(file.name)
                  ? Sheet
                  : FileText;
            return (
              <button key={file.id} {...fileAction(file)}>
                <Icon size={16} />
                <span className="cut">{file.name}</span>
                <small>{size(file.bytes)}</small>
              </button>
            );
          })}
        </div>
      )}
      {files
        .filter((f) => media(f.mime))
        .map((file, i) => (
          <section className="resultMedia" key={r.id + file.id} id={"media-" + file.id}>
            <button className="plain" {...fileAction(file)}>
              <span className="cut">{file.name}</span>
              {isSupportedFileWindowPath(file.name) ? <ArrowUpRight size={14} /> : <FolderOpen size={14} />}
            </button>
            <LocalMedia first={i === 0} api={api} run={r.id} file={file} />
          </section>
        ))}
      {videos.map((url, index) => (
        <ExternalVideo key={url} url={url} index={index} />
      ))}
    </>
  );
}
