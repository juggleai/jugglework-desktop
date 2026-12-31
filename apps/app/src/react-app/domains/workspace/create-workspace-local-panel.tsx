/** @jsxImportSource react */
import { FolderOpen, FolderPlus, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { t } from "../../../i18n";
import { errorBannerClass, modalBodyClass } from "./modal-styles";

export type CreateWorkspaceLocalPanelProps = {
  selectedFolder: string | null;
  pickingFolder: boolean;
  submitting: boolean;
  localError: string | null;
  onPickFolder: () => void;
  onSubmit: () => void;
  confirmLabel?: string;
};

/**
 * 取路径最后一段作为文件夹名，兼容 Windows 分隔符与结尾分隔符。
 *
 * @param path 本地目录绝对路径
 * @returns 用于展示的文件夹名；无法拆分时返回原路径
 */
export function folderDisplayName(path: string) {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || trimmed || path;
}

/** 本地工作区创建面板：只负责选择一个本机目录并确认创建。 */
export function CreateWorkspaceLocalPanel(props: CreateWorkspaceLocalPanelProps) {
  const folder = props.selectedFolder?.trim() || null;
  const busy = props.pickingFolder || props.submitting;

  return (
    <>
      <div className={modalBodyClass}>
        <button
          type="button"
          onClick={props.onPickFolder}
          disabled={busy}
          title={folder ?? undefined}
          data-testid="create-workspace-pick-folder"
          className={`group flex w-full items-center gap-3 rounded-xl border px-4 py-3.5 text-left transition-colors hover:border-[rgba(var(--dls-accent-rgb),0.4)] hover:bg-dls-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(var(--dls-accent-rgb),0.18)] disabled:cursor-not-allowed disabled:opacity-60 ${folder ? "border-dls-border bg-dls-surface" : "border-dashed border-dls-border bg-dls-hover/50"}`}
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-dls-border bg-dls-surface text-dls-secondary">
            {props.pickingFolder ? (
              <Loader2 className="size-5 animate-spin" />
            ) : folder ? (
              <FolderOpen className="size-5" />
            ) : (
              <FolderPlus className="size-5" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            {folder ? (
              <>
                <span className="block truncate text-[14px] font-medium text-dls-text">
                  {folderDisplayName(folder)}
                </span>
                <span className="mt-0.5 block truncate font-mono text-[12px] text-dls-secondary">
                  {folder}
                </span>
              </>
            ) : (
              <span className="block text-[14px] font-medium text-dls-text">
                {t("dashboard.choose_folder")}
              </span>
            )}
          </span>
          {folder ? (
            <span className="shrink-0 text-[13px] text-dls-secondary group-hover:text-dls-text">
              {t("dashboard.change")}
            </span>
          ) : null}
        </button>
      </div>

      <DialogFooter className="flex-col gap-3">
        {props.localError ? (
          <div className={`whitespace-pre-line ${errorBannerClass}`}>{props.localError}</div>
        ) : null}
        <div className="flex justify-end gap-3">
          <DialogClose
            disabled={props.submitting}
            render={<Button variant="outline" disabled={props.submitting} />}
          >
            {t("common.cancel")}
          </DialogClose>
          <Button
            type="button"
            onClick={props.onSubmit}
            disabled={!folder || busy}
            title={folder ? undefined : t("dashboard.choose_folder_continue")}
          >
            {props.submitting ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 size={16} className="animate-spin" />
                {t("welcome.creating_workspace")}
              </span>
            ) : (
              props.confirmLabel ?? t("dashboard.create_workspace_confirm")
            )}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}
