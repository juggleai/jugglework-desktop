import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { X, Play, FileInput, GitPullRequest, Sparkles, ListChecks, UserRoundCheck, FileText } from "lucide-react";
import type { Step, Run } from "@jugglework/types/workflows";
export const ErrorContext = createContext("");
export const labels = {
  start: "开始",
  readFile: "读取文件",
  readPR: "GitHub",
  agent: "AI 处理",
  check: "核对来源",
  review: "人工确认",
  end: "交付结果",
};
export const status: Record<Run["state"], string> = {
  queued: "排队中",
  running: "运行中",
  stopping: "正在停止",
  waiting_permission: "等待授权",
  waiting_review: "等待确认",
  verifying_delivery: "待核对保存状态",
  needs_retry: "需要处理",
  succeeded: "已完成",
  dismissed: "已放弃重试",
  expired: "确认已过期",
  skipped: "已跳过",
  stopped: "已停止",
};
/** 提供标题与键盘关闭、焦点返回的原生弹框。 */
export function Modal({
  title,
  close,
  children,
  actions,
  wide = false,
  returnFocusId,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  /** 从菜单打开时，关闭后将焦点交还给仍在页面中的触发按钮。 */
  returnFocusId?: string;
}) {
  const error = useContext(ErrorContext);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (error) ref.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" });
  }, [error]);
  useEffect(() => {
    const dialog = ref.current!;
    const previous = returnFocusId ? document.getElementById(returnFocusId) : document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [returnFocusId]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        close();
      }}
      style={{ width: wide ? 700 : 490 }}
    >
      <header>
        <h2 className="grow">{title}</h2>
        <button className="icon" title="关闭" aria-label="关闭" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="pad stack">
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
        {children}
      </div>
      {actions && <footer>{actions}</footer>}
    </dialog>
  );
}
/** 按步骤职责显示原型图标。 */
export function Tile({ kind }: { kind: Step["kind"] }) {
  const Icon = {
    start: Play,
    agent: Sparkles,
    readPR: GitPullRequest,
    readFile: FileInput,
    check: ListChecks,
    review: UserRoundCheck,
    end: FileText,
  }[kind];
  return (
    <span
      className={
        "tile " +
        { start: "green", agent: "purple", readPR: "", readFile: "", check: "slate", review: "amber", end: "green" }[
          kind
        ]
      }
    >
      <Icon size={18} />
    </span>
  );
}
/** 将字段名称与控件关联。 */
export function Field({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <strong>{title}</strong>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
/** 按用户所在时区显示时间。 */
export function time(ms?: number | null) {
  return ms ? new Date(ms).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "仅手动";
}
/** 将同步或异步错误呈现在当前可见的操作面板。 */
export function describe(e: unknown) {
  return e instanceof Error ? e.message : "操作失败，请重试";
}
export type Act = (fn: () => Promise<unknown>) => void;
