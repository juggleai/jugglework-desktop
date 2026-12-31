import { useEffect, useState } from "react";
import { Copy, Download, ArrowUpRight, ChevronRight, CircleCheck, Trash2 } from "lucide-react";
import { ResultFiles, reportHtml, resultVideos } from "./result-files";
import { blocking, type Run, type Workflow, type Overview } from "@jugglework/types/workflows";
import { openDesktopUrl, openWorkflowResult, saveFileContent } from "@/app/lib/desktop";
import type { API, Catalog, Detail } from "./client";
import { describe, Modal, Field, status, time, type Act } from "./controls";

export type ViewProps = {
  api: API;
  w: Workflow;
  go: (suffix: string) => void;
  open: (name: string, id?: string) => void;
  act: Act;
  resources: Catalog;
  refresh: () => void;
};
/** 对应冻结记录的运行类型。 */
export const kind = (r: Run) => (r.mode === "step" ? "单步测试" : r.mode === "trial" ? "试运行" : "正式运行");
/** 工作流触发方式。 */
export const source = { manual: "手动", scheduled: "定时", catchup: "补跑" };
const safe = (r: Run) => r.cleanup !== "deleting" && !blocking.includes(r.state) && r.state !== "needs_retry";
/** 本机存储和清理预览统一展示文件大小。 */
export const size = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? Math.ceil(n / 1024) + " KB"
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + " MB"
        : (n / 1073741824).toFixed(1) + " GB";
type Page = { items: Run[]; total: number };
export type Cleanup = {
  unknown: number;
  previewId: string;
  ids: string[];
  numbers: number[];
  bytes: number;
  protected: number;
};

/** 带分页、交集筛选和不可变清理预览的历史列表。 */
export function History({ api, w, go, act, resources, refresh }: ViewProps) {
  const [filter, set] = useState<Record<string, string | number>>({}),
    [offset, page] = useState(0),
    [records, load] = useState<Page>(),
    [selected, select] = useState<string[]>([]);
  const [days, period] = useState("0");
  const [target, show] = useState<string[]>(),
    [choice, choose] = useState("all"),
    [preview, check] = useState<Cleanup>(),
    [report, result] = useState("");
  const limit = 20;
  const [loadError, setLoadError] = useState("");
  const path = "/workflows/" + w.id;
  const query = () =>
    api.call<Page>(path + "/runs?offset=" + offset + "&filter=" + encodeURIComponent(JSON.stringify(filter)));
  useEffect(() => {
    if (target) return;
    let live = true;
    void query()
      .then((res) => {
        if (!live) return;
        setLoadError("");
        if (offset && offset >= res.total) {
          page(Math.max(0, Math.floor((res.total - 1) / limit) * limit));
          select([]);
          return;
        }
        load(res);
        select((current) => current.filter((id) => res.items.some((row) => row.id === id && safe(row))));
      })
      .catch((e) => {
        if (live) {
          load(undefined);
          setLoadError(describe(e));
        }
      });
    return () => {
      live = false;
    };
    // 后台运行结束不会递增运行编号，随工作台拉取的新快照更新当前页。
  }, [offset, filter, w, target]);
  const data = records ?? { items: [], total: 0 };
  const ids = data.items.filter(safe).map((r) => r.id);
  const changePage = (offset: number) => {
    load(undefined);
    setLoadError("");
    page(offset);
    select([]);
  };
  const update = (key: string, val: string | number) => {
    set({ ...filter, [key]: val });
    changePage(0);
  };
  const clean = (ids: string[]) => {
    show(ids);
    choose("all");
    check(undefined);
  };
  const filters: [string, string, Record<string, string>][] = [
    ["state", "状态", status],
    ["mode", "运行类型", { formal: "正式运行", trial: "试运行", step: "单步测试" }],
    ["trigger", "触发方式", source],
    ["project", "项目", Object.fromEntries(resources.projects.map((p) => [p.id, p.name]))],
    [
      "version",
      "版本",
      Object.fromEntries(Array.from({ length: w.active?.version ?? 0 }, (_, i) => [i + 1, "v" + (i + 1)])),
    ],
  ];
  const filtered = Object.values(filter).some(Boolean);
  return (
    <div className="content">
      <div className="between">
        <h1>运行记录</h1>
        <button disabled={!data.total || !!loadError} onClick={() => clean(selected)}>
          <Trash2 size={15} />
          {selected.length ? "清理所选（" + selected.length + "）" : filtered ? "清理筛选结果" : "清理历史记录"}
        </button>
      </div>
      <div className="gap section" style={{ flexWrap: "wrap" }}>
        {loadError && (
          <p role="alert" className="action">
            {loadError}
            <button onClick={refresh}>重新加载</button>
          </p>
        )}
        {filters.map(([key, title, opts]) => (
          <select
            key={key}
            aria-label={title}
            style={{ width: "auto" }}
            value={filter[key] || ""}
            onChange={(e) => update(key, e.target.value)}
          >
            <option value="">全部{title}</option>
            {Object.entries(opts).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        ))}
        <select
          aria-label="开始时间"
          style={{ width: "auto" }}
          value={days}
          onChange={(e) => {
            period(e.target.value);
            update("after", +e.target.value ? Date.now() - Number(e.target.value) * 86400000 : 0);
          }}
        >
          <option value="0">全部时间</option>
          {[7, 14, 30].map((v) => (
            <option key={v} value={v}>
              最近 {v} 天
            </option>
          ))}
        </select>
      </div>
      {filtered && (
        <button
          className="plain"
          onClick={() => {
            period("0");
            set({});
            changePage(0);
          }}
        >
          清除筛选
        </button>
      )}
      {selected.length > 0 && (
        <button className="plain" onClick={() => select([])}>
          取消选择
        </button>
      )}
      {report && <p role="status">{report}</p>}
      <div className="histRow muted">
        <input
          type="checkbox"
          disabled={!ids.length}
          aria-label="全选本页可清理记录"
          checked={!!ids.length && ids.every((x) => selected.includes(x))}
          onChange={(e) => select(e.target.checked ? ids : [])}
        />
        <span>开始时间</span>
        <span>状态</span>
        <span>触发方式</span>
        <span>版本</span>
        <span>操作</span>
      </div>
      {data.items.map((r) => (
        <div key={r.id} className={"histRow " + (selected.includes(r.id) ? "picked" : "")}>
          <input
            type="checkbox"
            aria-label={"选择 #" + r.number}
            disabled={!safe(r)}
            checked={selected.includes(r.id)}
            onChange={(e) => select(e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id))}
          />
          <div>
            #{r.number}　{time(r.start)}
            <small>
              {kind(r)} ·{" "}
              {r.project ? resources.projects.find((x) => x.id === r.project)?.name || "原项目不可用" : "本机"}
            </small>
          </div>
          <span>{r.cleanup === "failed" ? "清理未完成" : r.cleanup === "deleting" ? "清理中" : status[r.state]}</span>
          <span>{source[r.trigger]}</span>
          <span>{r.version ? "v" + r.version : "草稿"}</span>
          <div className="gap">
            {r.cleanup === "failed" && r.state !== "skipped" && (
              <button className="plain" onClick={() => act(() => navigator.clipboard.writeText(r.folder))}>
                复制目录路径
              </button>
            )}
            {r.cleanup !== "failed" && r.cleanup !== "deleting" && (
              <button className="plain" onClick={() => go("runs/" + r.id)}>
                {r.state === "needs_retry" ? "查看失败" : r.state === "waiting_permission" ? "查看授权" : "查看详情"}
              </button>
            )}
            {safe(r) && (
              <button
                className="icon"
                title={"清理 #" + r.number}
                aria-label={"清理 #" + r.number}
                onClick={() => clean([r.id])}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </div>
      ))}
      {!data.total && !loadError && (
        <div role="status" className="ready">
          {!records
            ? "正在加载运行记录…"
            : filtered
              ? "暂无符合条件的记录"
              : "还没有运行记录。试运行和正式运行后，可在这里查看结果。"}
        </div>
      )}
      {data.total > limit && (
        <div className="between section">
          <button
            disabled={!offset}
            onClick={() => {
              changePage(offset - limit);
            }}
          >
            上一页
          </button>
          {offset / limit + 1} / {Math.ceil(data.total / limit)}
          <button
            disabled={offset + limit >= data.total}
            onClick={() => {
              changePage(offset + limit);
            }}
          >
            下一页
          </button>
        </div>
      )}
      {target && (
        <Modal
          title="清理运行记录"
          close={() => show(undefined)}
          actions={
            <>
              <button onClick={() => show(undefined)}>取消</button>
              <button
                className={preview ? "danger" : "primary"}
                disabled={!!preview && !preview.ids.length}
                onClick={() =>
                  act(async () => {
                    if (!preview) {
                      check(
                        await api.call<Cleanup>(path + "/cleanup-preview", "POST", {
                          filter: {
                            ...filter,
                            ids: target.length ? target : undefined,
                            before: Number(choice) ? Date.now() - Number(choice) * 86400000 : undefined,
                          },
                          trial: choice === "trial",
                        }),
                      );
                      return;
                    }
                    const res = await api.call<{ bytes: number; failed: number; count: number; reasons: string[] }>(
                      path + "/cleanup",
                      "POST",
                      { previewId: preview.previewId },
                    );
                    result(
                      "已清理 " +
                        res.count +
                        " 条，释放 " +
                        size(res.bytes) +
                        (res.failed ? "，" + res.failed + " 条未完成。" + res.reasons.join("。") : ""),
                    );
                    show(undefined);
                    select([]);
                    page(0);
                    refresh();
                  })
                }
              >
                {preview ? "确认清理 " + preview.ids.length + " 条" : "预览清理范围"}
              </button>
            </>
          }
        >
          <p>
            {target.length
              ? "已选择 " + target.length + " 条"
              : filtered
                ? "当前筛选结果（包含所有分页）"
                : "此工作流的全部本机记录"}
          </p>
          {filtered && (
            <small>
              {[
                ...filters.map(([k, label, options]) => filter[k] && label + " · " + options[filter[k]]),
                filter.after && "开始于 " + time(Number(filter.after)) + " 之后",
              ]
                .filter(Boolean)
                .join("，")}
            </small>
          )}
          {!target.length && (
            <select
              value={choice}
              aria-label="清理范围"
              onChange={(e) => {
                choose(e.target.value);
                check(undefined);
              }}
            >
              <option value="all">全部可清理记录</option>
              <option value="7">早于 7 天</option>
              <option value="14">早于 14 天</option>
              <option value="trial">仅试运行和单步测试</option>
            </select>
          )}
          {preview && (
            <b>
              预计释放 {size(preview.bytes)}，保护 {preview.protected} 条未结束的记录。
              <small style={{ maxHeight: 110, overflow: "auto" }}>
                {preview.numbers.map((n) => "#" + n).join("、") || "没有可清理记录"}
              </small>
            </b>
          )}
          <p>同时删除本次运行的 AI 对话、步骤输入、输出和中间文件，无法恢复。保留原始材料、已保存的成果和运行计划。</p>
        </Modal>
      )}
    </div>
  );
}
/** 在概览和运行详情展示同一份本机成果，保留来源与文件关联。 */
export function Report({ r, api, act }: { r: Detail; api: API; act: Act }) {
  const [source, show] = useState<NonNullable<NonNullable<Detail["preview"]>["sources"]>[string]>();
  const resolveSource = async (href: string) => {
    const latest = await api.call<Detail>("/workflow-runs/" + r.id);
    const row = Object.values(latest.preview?.sources ?? {}).find((item) => item.url === href);
    if (!row || latest.workflowId !== r.workflowId) throw Error("没有可核对的原始记录，请刷新后查看。");
    return row;
  };
  const text = r.preview?.text;
  if (!text) return <p className="muted">本机没有可用的正文副本。</p>;
  const videos = r.state === "succeeded" && !r.preview?.sources ? resultVideos(text) : [];
  const html = reportHtml(text, r.resultFiles, videos);
  return (
    <>
      <ResultFiles videos={videos} r={r} api={api} act={act} />
      <div
        className="report"
        dangerouslySetInnerHTML={{ __html: html }}
        onClick={(event) => {
          const link = (event.target as Element).closest("a");
          if (!link) return;
          event.preventDefault();
          const href = link.getAttribute("href");
          if (!href) return;
          if (href.startsWith("#video-")) {
            document.getElementById(href.slice(1))?.scrollIntoView({ block: "center" });
            return;
          }
          if (href.startsWith("#file-")) {
            const file = r.resultFiles?.find((item) => item.id === href.slice(6));
            if (!file) return;
            const player = file.mime.startsWith("audio/") && document.getElementById("media-" + file.id);
            if (player) player.scrollIntoView({ block: "center" });
            else act(() => openWorkflowResult({ scope: api.scope, runId: r.id, key: file.id }));
            return;
          }
          act(async () => {
            if (r.preview?.sources) show(await resolveSource(href));
            else if (href.startsWith("https://github.com/")) await openDesktopUrl(href);
          });
        }}
      />
      {source && (
        <Modal
          title="核对来源"
          close={() => show(undefined)}
          actions={
            <>
              <button onClick={() => show(undefined)}>关闭</button>
              <button
                className="primary"
                onClick={() =>
                  act(async () => {
                    const current = await resolveSource(source.url);
                    await openDesktopUrl(current.url);
                  })
                }
              >
                在 GitHub 查看
              </button>
            </>
          }
        >
          <b>{source.title}</b>
          <small>
            {source.repoId} #{source.number} · 合并于 {time(Date.parse(source.mergedAt))}
          </small>
          <p style={{ whiteSpace: "pre-wrap" }}>{source.summary}</p>
        </Modal>
      )}
    </>
  );
}
/** 仅复制或下载指定记录的成果副本，避免切换记录后误用其他内容。 */
export async function copyReport(api: API, r: Detail, name: string, download: boolean) {
  const current = await api.call<Detail>("/workflow-runs/" + r.id);
  if (!current.preview?.text || current.workflowId !== r.workflowId) throw Error("本机正文不可用");
  if (!download) return navigator.clipboard.writeText(current.preview.text);
  const bytes = new TextEncoder().encode(current.preview.text);
  let data = "";
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  await saveFileContent({ title: "下载成果", defaultPath: name, dataBase64: btoa(data), atomic: true });
}
function Result({ api, r, go, act, resources, w, previous = false }: ViewProps & { r: Detail; previous?: boolean }) {
  const name = r.receipt?.target.split(/[\\/]/).at(-1) ?? r.name + ".md";
  const copy = (download: boolean) => act(() => copyReport(api, r, name, download));
  return (
    <>
      <div className="pageLine">
        <h1>
          {r.fileStatus === "已保存" ? (
            <button
              className="openResult"
              title={"在 JuggleWork 文件浏览器打开 · " + r.receipt?.target}
              aria-label={"打开 " + name}
              onClick={() => act(() => openWorkflowResult({ scope: api.scope, runId: r.id, key: "main" }))}
            >
              {name}
              <ArrowUpRight size={17} />
            </button>
          ) : (
            name
          )}
        </h1>
        <div className="gap">
          <button className="plain sm" disabled={!r.preview} onClick={() => copy(false)}>
            <Copy size={14} />
            复制正文
          </button>
          <button
            className="icon"
            title={"下载 " + name}
            aria-label={"下载 " + name}
            disabled={!r.preview}
            onClick={() => copy(true)}
          >
            <Download size={16} />
          </button>
        </div>
      </div>
      <div className="resultMeta">
        {r.range && (
          <>
            <span>
              {new Date(r.range[0]).toLocaleDateString("zh-CN", { timeZone: r.zone })} –{" "}
              {new Date(Date.parse(r.range[1]) - 1).toLocaleDateString("zh-CN", { timeZone: r.zone })}
            </span>
            <i />
          </>
        )}
        <span>{r.project ? resources.projects.find((x) => x.id === r.project)?.name || "原项目不可用" : "本机"}</span>
        <i />
        <button className="plain" onClick={() => go("runs/" + r.id)}>
          <CircleCheck size={14} />
          {previous ? "上次成功" : "已保存"} #{r.number}
          {r.version !== w.active?.version ? " · 旧版 v" + r.version : ""}
          <ChevronRight size={13} />
        </button>
      </div>
      {r.fileStatus !== "已保存" && (
        <small>
          {r.fileStatus}
          {r.preview ? " · 运行时副本" : ""}
        </small>
      )}
      <Report r={r} api={api} act={act} />
    </>
  );
}
/** 成果优先，失败提示与最近成功记录独立绑定。 */
export function Results(props: ViewProps & { overview: Overview; r?: Detail }) {
  const { overview: o, r, go, w, open } = props,
    last = o.latestAttempt;
  return (
    <div className="readView">
      <article className="readColumn">
        {last && last.id !== o.lastSuccess?.id && (
          <div className="runNotice missed">
            <span className="grow">
              #{last.number}　{last.error || status[last.state]}
            </span>
            <button className="sm" onClick={() => go("runs/" + last.id)}>
              {last.state === "needs_retry"
                ? "查看失败"
                : last.state === "waiting_permission"
                  ? "查看授权"
                  : "查看详情"}
            </button>
          </div>
        )}
        {r ? (
          <Result key={r.id} {...props} r={r} previous={!!last && last.id !== r.id} />
        ) : (
          <div className="ready">
            <h1>{last ? "还没有保存的成果" : "本机暂无正式记录"}</h1>
            <p>运行成功后，这里会显示「{w.active?.binding.filename}」的内容。</p>
            {!last && !o.blockingRun && (
              <button className="primary" onClick={() => open("formal")}>
                运行工作流
              </button>
            )}
          </div>
        )}
      </article>
    </div>
  );
}
