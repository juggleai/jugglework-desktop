import { useEffect, useRef, useState, type ReactNode, type ClipboardEvent, type DragEvent } from "react";
import {
  ChevronDown,
  FileText,
  Folder,
  Image as Picture,
  Paperclip,
  Plus,
  X,
  MessagesSquare,
  Shield,
} from "lucide-react";
import type { MaterialRef, MaterialPreview, ModelInput } from "@jugglework/types/workflows";
import { pickDirectory, pickFile, openDesktopPath } from "@/app/lib/desktop";
import type { API } from "./client";
import { Modal, describe } from "./controls";

type Props = {
  api: API;
  project?: string;
  items: MaterialRef[];
  defaults?: MaterialRef[];
  change?: (refs: MaterialRef[]) => void;
  isolated?: boolean;
  capability?: ModelInput;
  children?: ReactNode;
  busy?: (pending: boolean) => void;
};
const nameOf = (x: MaterialRef) => (x.kind === "paste" ? x.name : x.path.split(/[\\/]/).pop() || x.path);
const keyOf = (x: MaterialRef) => (x.kind === "paste" ? x.digest : x.path);
function toBase64(file: File): Promise<string> {
  if (file.size > 8 * 1024 * 1024) throw Error("单份材料不能超过 8 MiB");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error("无法读取剪贴板材料"));
    reader.readAsDataURL(file);
  });
}
function lookup(api: API, ref: MaterialRef, project?: string, detail = false, detect = false) {
  return api.call<MaterialPreview>("/workflows/material-preview", "POST", { ref, project, detail, detect });
}
function unsupported(info?: MaterialPreview, capability?: ModelInput) {
  if (!info) return "";
  const format =
    info.files.some((f) => f.mime.startsWith("image/")) && !capability?.image
      ? "图片"
      : info.files.some((f) => f.mime === "application/pdf") && !capability?.pdf
        ? "PDF"
        : "";
  return format ? "当前模型不支持" + format + "。请在本步「高级设置」中更换执行模型，或移除该材料。" : "";
}
function Tag({
  api,
  refItem,
  project,
  remove,
  view,
  capability,
  temporary,
}: {
  api: API;
  refItem: MaterialRef;
  project?: string;
  remove?: () => void;
  view: () => void;
  capability?: ModelInput;
  temporary: boolean;
}) {
  const [info, set] = useState<MaterialPreview>(),
    [error, warn] = useState("");
  const name = nameOf(refItem);
  const signature = JSON.stringify(refItem);
  useEffect(() => {
    let live = true;
    set(undefined);
    warn("");
    void lookup(api, refItem, project, /\.(png|jpeg|jpg|gif|webp)$/i.test(name))
      .then((data) => {
        if (live) set(data);
      })
      .catch((e) => {
        if (live) warn(describe(e));
      });
    return () => {
      live = false;
    };
  }, [signature, project, api]);
  const issue = error || unsupported(info, capability);
  return (
    <span
      className={"matTag" + (issue ? " bad" : "")}
      title={issue || (refItem.kind === "paste" ? "本机副本" : refItem.path)}
    >
      <button className="matOpen" aria-label={"查看 " + name} onClick={view}>
        {info?.url ? (
          <img src={info.url} alt="" />
        ) : refItem.kind === "folder" ? (
          <Folder size={15} />
        ) : (
          <FileText size={15} />
        )}
        <span className="cut">{name}</span>
        {refItem.kind === "folder" && info && <span>{info.files.length} 项</span>}
        {issue && <span>{error ? (refItem.kind === "folder" ? "检查范围" : "重新选择") : "模型不支持"}</span>}
      </button>
      {remove && (
        <button
          aria-label={(temporary ? "本次不用 " : "移除 ") + name}
          title={temporary ? "仅本次移除" : "移除引用，保留原文件"}
          onClick={remove}
        >
          <X size={13} />
        </button>
      )}
    </span>
  );
}

/** 在本机预览材料。目录筛选在确认后写回，不修改原始文件。 */
function Preview({
  api,
  capability,
  project,
  item,
  close,
  replace,
  change,
}: {
  api: API;
  project?: string;
  item: MaterialRef;
  capability?: ModelInput;
  close: () => void;
  replace?: () => void;
  change?: (item: MaterialRef) => void;
}) {
  const [ref, set] = useState(item),
    [data, show] = useState<MaterialPreview>(),
    [error, warn] = useState("");
  useEffect(() => {
    let live = true;
    show(undefined);
    warn("");
    void lookup(api, ref, project, true)
      .then((v) => {
        if (live) show(v);
      })
      .catch((e) => {
        if (live) warn(describe(e));
      });
    return () => {
      live = false;
    };
  }, [ref, project, api]);
  return (
    <Modal
      title={nameOf(item)}
      close={close}
      actions={
        <>
          {replace && <button onClick={replace}>重新选择</button>}
          <button onClick={close}>{ref !== item ? "取消" : "关闭预览"}</button>
          {change && ref !== item && (
            <button className="primary" disabled={!data} onClick={() => change(ref)}>
              应用范围
            </button>
          )}
        </>
      }
    >
      {unsupported(data, capability) && (
        <p className="danger" role="status">
          {unsupported(data, capability)}
        </p>
      )}
      <small className="monoPath">{ref.kind === "paste" ? "剪贴板副本 · 保存在本机" : ref.path}</small>
      {ref.kind === "folder" && (
        <>
          <small>每次运行重新扫描。跳过隐藏项、链接和不支持的文件。</small>
          <select
            aria-label="材料类型"
            disabled={!change}
            value={ref.filter ?? "all"}
            onChange={(e) => set({ ...ref, filter: e.target.value as typeof ref.filter })}
          >
            <option value="all">全部支持的类型</option>
            <option value="markdown">仅 Markdown</option>
            <option value="image">仅图片</option>
          </select>
          <select
            aria-label="更新时间"
            disabled={!change}
            value={ref.period ?? "all"}
            onChange={(e) => set({ ...ref, period: e.target.value as typeof ref.period })}
          >
            <option value="all">全部时间</option>
            <option value="today">今天更新</option>
            <option value="week">最近 7 天更新</option>
          </select>
          <label>
            <input
              type="checkbox"
              disabled={!change}
              checked={!!ref.recursive}
              onChange={(e) => set({ ...ref, recursive: e.target.checked })}
            />{" "}
            包含子文件夹
          </label>
          {data && (
            <b>
              当前可读取 {data.files.length} 份 · 跳过 {data.skipped} 项
            </b>
          )}
        </>
      )}
      {error ? (
        <p role="alert" className="danger">
          {error}
        </p>
      ) : !data ? (
        <p>正在读取…</p>
      ) : (
        <>
          {data.files.map((f) => (
            <div key={f.name} className="monoPath">
              {f.name} · {Math.ceil(f.bytes / 1024)} KB
            </div>
          ))}
          {data.text && <pre className="matContent">{data.text}</pre>}
          {data.url?.startsWith("data:image/") && <img className="matImage" src={data.url} alt={nameOf(item)} />}
          {ref.kind === "file" && data.files[0]?.mime === "application/pdf" && (
            <button onClick={() => void openDesktopPath(ref.path).catch((e) => warn(describe(e)))}>打开 PDF</button>
          )}
        </>
      )}
    </Modal>
  );
}

/** 编排和运行共用的节点材料输入区。仅运行表单区分默认材料和临时覆盖。 */
export function MaterialBox(props: Props) {
  const { api, items, change, defaults, project, isolated, children, capability } = props;
  const [error, warn] = useState(""),
    [busy, wait] = useState(false),
    [expanded, expand] = useState(false),
    [menu, pop] = useState(false);
  const [view, show] = useState<MaterialRef>(),
    [over, enter] = useState(false);
  const latest = useRef(props);
  latest.current = props;
  const mounted = useRef(true);
  const temporaryCopies = useRef(new Set<string>());
  const release = (ids: string[]) => {
    if (ids.length) void api.call("/workflows/material-release", "POST", { ids }).catch(() => {}); // 离线时由本机定期回收。
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      release([...temporaryCopies.current]);
    };
  }, []);
  const run = !!defaults;
  const execute = async (work: () => Promise<MaterialRef[]>, replace?: MaterialRef) => {
    if (!change || busy) return;
    warn("");
    pop(false);
    wait(true);
    props.busy?.(true);
    try {
      const incoming = await work();
      if (!incoming.length || !mounted.current) return;
      const current = latest.current;
      const next = current.items.slice();
      const errors: string[] = [];
      for (const ref of incoming) {
        try {
          if (!replace && next.length >= 20) throw Error("每步最多 20 个材料标签");
          if (next.some((x) => keyOf(x) === keyOf(ref) && (!replace || keyOf(x) !== keyOf(replace))))
            throw Error("已添加 " + nameOf(ref));
          const checked = await lookup(api, ref, project, false, true);
          if (replace) {
            const at = next.findIndex((x) => keyOf(x) === keyOf(replace));
            if (at < 0) throw Error("材料已移除，请重新添加");
            next[at] = checked.ref;
          } else next.push(checked.ref);
        } catch (e) {
          if (ref.kind === "paste") release([ref.id]);
          errors.push(describe(e));
        }
      }
      if (!mounted.current) return;
      if (errors.length) warn(errors.join(" · "));
      if (next.length > 4) expand(true);
      if (JSON.stringify(next) !== JSON.stringify(current.items)) latest.current.change?.(next);
    } catch (e) {
      if (mounted.current) warn(describe(e));
    } finally {
      if (mounted.current) wait(false);
      props.busy?.(false);
    }
  };
  function pick(kind: "file" | "folder" | "image", replace?: MaterialRef) {
    show(undefined);
    void execute(async () => {
      const options = { multiple: !replace };
      const paths =
        kind === "folder"
          ? await pickDirectory(options)
          : await pickFile({
              ...options,
              filters:
                kind === "image" ? [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] : undefined,
            });
      return (Array.isArray(paths) ? paths : paths ? [paths] : []).map((path) => ({
        kind: kind === "folder" ? "folder" : "file",
        path,
      }));
    }, replace);
  }
  function transfer(e: ClipboardEvent | DragEvent) {
    if (!change) return;
    const data = "clipboardData" in e ? e.clipboardData : e.dataTransfer;
    if (!data.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = (window as Window & { __JUGGLEWORK_ELECTRON__?: { file?: { getPathForFile?: (f: File) => string } } })
      .__JUGGLEWORK_ELECTRON__?.file;
    const entries = Array.from(data.items).filter((item) => item.kind === "file");
    const sources = Array.from(data.files, (file, i) => ({
      file,
      path: paths?.getPathForFile?.(file),
      folder: entries[i]?.webkitGetAsEntry?.()?.isDirectory,
    }));
    void execute(async () => {
      if (sources.length + items.length > 20) throw Error("每步最多添加 20 个材料标签");
      const refs: MaterialRef[] = [];
      for (const { file, path, folder } of sources) {
        if (path) refs.push({ kind: folder ? "folder" : "file", path });
        else if (folder) throw Error("无法获取文件夹路径，请用「添加材料」选择文件夹");
        else {
          const ref = await api.call<Extract<MaterialRef, { kind: "paste" }>>("/workflows/material-paste", "POST", {
            name: file.name || "截图.png",
            data: await toBase64(file),
          });
          if (!mounted.current) {
            release([ref.id]);
            return [];
          }
          if (run) temporaryCopies.current.add(ref.id);
          refs.push(ref);
        }
      }
      return refs;
    });
  }
  const tags = (refs: MaterialRef[]) =>
    refs.length > 0 && (
      <div className="matTags">
        {refs.map((x) => (
          <Tag
            key={keyOf(x)}
            api={api}
            project={project}
            capability={capability}
            refItem={x}
            view={() => show(x)}
            temporary={run}
            remove={
              change && !busy
                ? () => {
                    warn("");
                    change(items.filter((i) => i !== x));
                  }
                : undefined
            }
          />
        ))}
      </div>
    );
  const visible = items.length > 4 && !expanded ? items.slice(0, 4) : items;
  const original = visible.filter((x) => defaults?.includes(x)),
    extra = visible.filter((x) => !defaults?.includes(x));
  return (
    <>
      <div
        className={"matBox" + (over ? " over" : "")}
        tabIndex={run && change ? 0 : undefined}
        onPaste={transfer}
        onDragOver={(e) => {
          if (change && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            enter(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) enter(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          enter(false);
          transfer(e);
        }}
      >
        {children}
        {run ? (
          <>
            {!!defaults.length && (
              <div className="between">
                <small>默认材料</small>
                {change && defaults.some((x) => !items.includes(x)) && (
                  <button
                    className="plain sm"
                    onClick={() =>
                      change([
                        ...defaults,
                        ...items.filter((x) => !defaults.includes(x) && !defaults.some((d) => keyOf(d) === keyOf(x))),
                      ])
                    }
                  >
                    恢复默认材料
                  </button>
                )}
              </div>
            )}
            {tags(original)}
            {!!extra.length && (
              <div className="matOnce">
                <small>仅本次</small>
                {tags(extra)}
              </div>
            )}
          </>
        ) : (
          tags(visible)
        )}
        {items.length > 4 && (
          <button className="plain sm" onClick={() => expand(!expanded)}>
            {expanded ? "收起材料" : "展开其余 " + (items.length - 4) + " 项"}
          </button>
        )}
        {change && (
          <div className="between matActions">
            <button className="plain" disabled={busy} aria-expanded={menu} onClick={() => pop(!menu)}>
              {run ? <Plus size={15} /> : <Paperclip size={15} />}
              {busy ? "正在添加…" : run ? "仅本次添加" : "添加材料"}
              <ChevronDown size={13} />
            </button>
            <small>支持粘贴或拖入</small>
          </div>
        )}
        {menu && (
          <div className="matMenu">
            <button onClick={() => pick("image")}>
              <Picture size={15} />
              图片
            </button>
            <button onClick={() => pick("file")}>
              <FileText size={15} />
              文件
            </button>
            <button onClick={() => pick("folder")}>
              <Folder size={15} />
              文件夹
            </button>
          </div>
        )}
        {error && (
          <p className="danger" role="alert">
            {error}
          </p>
        )}
      </div>
      {!!items.length && (
        <small className="matScope">
          {isolated ? <Shield size={14} /> : <MessagesSquare size={14} />}
          {isolated ? "独立执行。后续步骤只能收到连线输出。" : "共享对话。后续共享步骤也能参考这些材料。"}
        </small>
      )}
      {view && (
        <Preview
          api={api}
          project={project}
          item={view}
          capability={capability}
          close={() => show(undefined)}
          replace={change ? () => pick(view.kind === "folder" ? "folder" : "file", view) : undefined}
          change={
            change
              ? (ref) => {
                  change(items.map((x) => (keyOf(x) === keyOf(view) ? ref : x)));
                  show(undefined);
                }
              : undefined
          }
        />
      )}
    </>
  );
}
