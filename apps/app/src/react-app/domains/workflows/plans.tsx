import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import type { API, Summary, WorkflowPlan } from "./client";
import { Modal, ErrorContext, describe } from "./controls";
import { Plan } from "./forms";
import "./workflow.css";

export const triggerFilters = ["全部工作流", "仅手动运行", "定时运行", "已暂停", "草稿", "已结束"] as const;
export type TriggerFilter = (typeof triggerFilters)[number];

/** 仅按当前启用版本归类，未发布的修改不会改变列表中的触发方式。 */
export function triggerStatus(item: Summary) {
  if (item.remoteDeleted) return "已停止";
  if (!item.version) return "草稿";
  if (!item.schedule) return "仅手动运行";
  if (item.paused) return "已暂停";
  return item.nextAt ? "定时运行" : "已结束";
}

export type PlanAction = "create" | "edit" | "pause" | "resume" | "remove";
export type PlanTarget = { task: WorkflowPlan; returnFocusId: string; remove?: boolean };

/** 只操作工作流原有的本机调度，旧修订由服务拒绝。 */
export function updatePlan(
  api: API,
  task: WorkflowPlan,
  action: PlanAction,
  schedule?: NonNullable<WorkflowPlan["schedule"]>,
  confirmFull = false,
) {
  return api.call("/workflows/" + task.id + "/plan", "PUT", {
    action,
    schedule,
    confirmFull,
    baseRevision: task.revision,
    version: task.version,
    planRevision: task.planRevision,
  });
}

/** 共用时间设置与移除确认，编辑只对打开面板时的工作流版本生效。 */
export function WorkflowPlanDialog({
  api,
  target,
  close,
  saved,
}: {
  api: API;
  target: PlanTarget;
  close: () => void;
  saved: () => void;
}) {
  const navigate = useNavigate();
  const { task, remove, returnFocusId } = target;
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const dismiss = () => {
    if (!busy) close();
  };
  async function submit(schedule?: NonNullable<WorkflowPlan["schedule"]>, confirmFull = false) {
    if (busy) return;
    wait(true);
    warn("");
    try {
      await updatePlan(api, task, remove ? "remove" : task.schedule ? "edit" : "create", schedule, confirmFull);
      saved();
    } catch (e) {
      warn(describe(e));
    } finally {
      wait(false);
    }
  }
  const openEditor = () => {
    close();
    navigate("/workflows/" + task.id + "/edit");
  };
  return createPortal(
    <div className="wf-root mac:titlebar-no-drag" style={{ display: "contents" }}>
      <ErrorContext.Provider value={error}>
        {remove ? (
          <Modal
            title="移除计划？"
            close={dismiss}
            returnFocusId={returnFocusId}
            actions={
              <>
                <button disabled={busy} onClick={dismiss}>
                  取消
                </button>
                <button disabled={busy} className="danger" onClick={() => void submit()}>
                  移除计划
                </button>
              </>
            }
          >
            <p>「{task.name}」和它的草稿都将改为仅手动运行。工作流、运行记录和成果都会保留，正在进行的运行不受影响。</p>
          </Modal>
        ) : task.planBlocked && !task.schedule ? (
          <Modal
            title="设置定时运行"
            returnFocusId={returnFocusId}
            close={dismiss}
            actions={
              <button className="primary" onClick={openEditor}>
                前往编排
              </button>
            }
          >
            <p>
              「{task.name}」{task.planBlocked}，在编排中设置触发时间并启用。
            </p>
          </Modal>
        ) : (
          <Plan
            api={api}
            returnFocusId={returnFocusId}
            task={task}
            busy={busy}
            close={dismiss}
            updatePlan={submit}
            openEditor={error ? openEditor : undefined}
          />
        )}
      </ErrorContext.Provider>
    </div>,
    document.body,
  );
}
