import { useEffect, useState } from "react";
import { Cloud, Folder, HardDrive } from "lucide-react";
import { openDesktopPath } from "@/app/lib/desktop";
import { describe, Modal, time, type Act } from "./controls";
import type { API, Summary } from "./client";
import { size, type Cleanup } from "./history";

type Usage = { count: number; bytes: number; unknown: number; attachments: number; path: string };
type Report = { count: number; bytes: number; failed: number; reasons: string[] };
const base = "/workflows/storage";

/** 由当前账号的本机服务解析并创建实际执行根目录。 */
export async function openWorkflowDirectory(api: API) {
  const { path } = await api.call<{ path: string }>("/workflows/open-directory", "POST");
  await openDesktopPath(path);
}

/** 同步本机定义，按账号统计磁盘占用，确认后仅清理预览包含的记录。 */
export function Storage({
  api,
  index,
  act,
  refresh,
  close,
  move,
  clearError,
}: {
  api: API;
  index: { items: Summary[]; available: boolean; failed?: number; lastSyncedAt?: number };
  act: Act;
  refresh: () => void;
  close: () => void;
  clearError: () => void;
  move: (to: string) => void;
}) {
  const [usage, stats] = useState<Usage>();
  const [issue, fail] = useState("");
  const [busy, wait] = useState("");
  const [syncNote, note] = useState("");
  const [range, select] = useState("");
  const [preview, check] = useState<Cleanup>();
  const [report, result] = useState<Report>();
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    stats(undefined);
    void api
      .call<Usage>(base, "GET", undefined, controller.signal)
      .then(stats)
      .catch((e) => {
        if (!controller.signal.aborted) fail(describe(e));
      });
    return () => controller.abort();
  }, [api, revision]);
  const pending = index.items.filter((x) => x.conflict || x.pending || x.syncError);
  const status = !index.available
    ? "未连接同步服务"
    : index.failed || pending.some((x) => x.syncError && !x.conflict)
      ? "部分同步失败"
      : pending.some((x) => x.conflict)
        ? "云端有更新"
        : pending.length
          ? "待同步"
          : index.lastSyncedAt
            ? "已同步"
            : "已连接";
  function perform(action: "sync" | "preview" | "cleanup") {
    act(async () => {
      wait(action);
      try {
        if (action === "sync") {
          note("");
          const response = await api.call<{ available: boolean }>("/workflows/sync", "POST");
          note(response.available ? "已刷新同步状态。" : "暂时无法同步，请检查网络连接。");
          refresh();
        } else if (!preview) {
          check(await api.call<Cleanup>(base + "/cleanup-preview", "POST", { range }));
        } else {
          const res = await api.call<Report>(base + "/cleanup", "POST", { previewId: preview.previewId });
          result(res);
          select("");
          check(undefined);
          reload((n) => n + 1);
          refresh();
        }
      } catch (e) {
        if (action === "cleanup") check(undefined);
        throw e;
      } finally {
        wait("");
      }
    });
  }
  const back = () => {
    if (!busy) {
      select("");
      check(undefined);
      clearError();
    }
  };
  return (
    <Modal
      title={range ? "清理运行记录" : "存储与同步"}
      returnFocusId="workflow-settings"
      close={range ? back : close}
      actions={
        range && (
          <>
            <button disabled={!!busy} onClick={back}>
              取消
            </button>
            <button
              className={preview ? "danger" : "primary"}
              disabled={!!busy || preview?.ids.length === 0}
              onClick={() => perform(preview ? "cleanup" : "preview")}
            >
              {busy === "cleanup"
                ? "正在清理…"
                : busy === "preview"
                  ? "正在统计…"
                  : preview
                    ? "确认清理 " + preview.ids.length + " 条"
                    : "预览清理范围"}
            </button>
          </>
        )
      }
    >
      {range ? (
        <>
          <p>当前账号下所有工作流的本地记录，包含已删除工作流的记录。</p>
          <select
            aria-label="清理范围"
            disabled={!!busy}
            value={range}
            onChange={(e) => {
              select(e.target.value);
              check(undefined);
            }}
          >
            <option value="older">结束已超过 30 天</option>
            <option value="trial">仅试运行和单步测试</option>
            <option value="all">全部可清理记录</option>
          </select>
          {preview && (
            <div role="status" className="box">
              <b>
                {preview.ids.length
                  ? "将清理 " + preview.ids.length + " 条，预计释放 " + size(preview.bytes)
                  : "此范围没有可清理记录"}
              </b>
              {!!preview.protected && <small>已跳过 {preview.protected} 条仍在运行或待处理的记录。</small>}
              {!!preview.unknown && <small>{preview.unknown} 条未能核实文件大小，未计入预计空间。</small>}
            </div>
          )}
          <p>同时删除对应的中间文件和运行会话，保留最终成果、原始文件及工作流附件。清理后无法恢复。</p>
        </>
      ) : (
        <>
          <div className="between">
            <b className="gap">
              <Cloud size={17} />
              云端同步
            </b>
            <button disabled={!!busy} onClick={() => perform("sync")}>
              {busy === "sync" ? "同步中…" : "立即同步"}
            </button>
          </div>
          <div role="status">
            <b>{status}</b>
            {syncNote && <small>{syncNote}</small>}
            {index.lastSyncedAt && <small>上次成功同步　{time(index.lastSyncedAt)}</small>}
            {!index.available && <small>可以继续在本机使用，连接恢复后自动重试。</small>}
            {!!index.failed && <small>{index.failed} 个工作流同步失败，请检查连接或更新客户端后重试。</small>}
          </div>
          {!!pending.length && (
            <div className="syncItems">
              {pending.map((x) => (
                <div key={x.id} className="between">
                  <span className="cut" title={x.name}>
                    {x.name}
                  </span>
                  {x.conflict ? (
                    <button className="sm" onClick={() => move("/workflows/" + x.id)}>
                      查看云端更新
                    </button>
                  ) : (
                    <small>{x.syncError || (x.deleted ? "删除待同步" : "待同步")}</small>
                  )}
                </div>
              ))}
            </div>
          )}
          <small>
            仅同步已启用的名称、节点、连线、任务要求和规则。重装后需重新配置项目、模型、对话方式、材料、权限和计划。
          </small>
          <div className="between storageHead">
            <b className="gap">
              <HardDrive size={17} />
              本地存储
            </b>
            <button title={usage?.path} onClick={() => act(() => openWorkflowDirectory(api))}>
              <Folder size={15} />
              打开目录
            </button>
          </div>
          {usage ? (
            <div className="usageRows">
              <div className="between">
                运行记录<span>{usage.count} 条</span>
              </div>
              <div className="between">
                中间文件<span>{size(usage.bytes)}</span>
              </div>
              <div className="between">
                工作流附件<span>{size(usage.attachments)}</span>
              </div>
              {!!usage.unknown && <small>{usage.unknown} 条记录的文件大小暂时无法统计。</small>}
            </div>
          ) : issue ? (
            <div role="alert">
              {issue} <button onClick={() => reload((n) => n + 1)}>重新统计</button>
            </div>
          ) : (
            <small role="status">正在统计本地存储…</small>
          )}
          <small>
            对话和运行记录仅存本机。结束 30 天后自动回收中间文件。附件只统计粘贴副本，不含引用的文件和文件夹。
          </small>
          {report && (
            <div role="status">
              已清理 {report.count} 条，释放 {size(report.bytes)}。
              {report.failed > 0 && (
                <p className="danger">
                  {report.failed} 条未完成。{report.reasons.join("。")}
                </p>
              )}
            </div>
          )}
          <div className="between">
            <small>清理记录会保留最终成果。</small>
            <button
              disabled={!!busy || usage?.count === 0}
              onClick={() => {
                clearError();
                select("older");
              }}
            >
              清理运行记录
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
