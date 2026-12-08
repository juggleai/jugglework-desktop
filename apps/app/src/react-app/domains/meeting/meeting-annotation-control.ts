import type { DesktopCommandResult, MeetingAnnotationPreparationReason } from "@jugglework/types/desktop-ipc";

const unavailableMessages: Partial<Record<MeetingAnnotationPreparationReason, string>> = {
  "native-unavailable": "当前环境无法启动窗口标注。",
  "unsupported-environment": "当前显示环境不支持窗口标注。请尝试共享整个屏幕。",
  "compositor-failed": "无法准备窗口标注画面，不影响共享。",
  "invalid-compositor-size": "无法确认窗口标注尺寸，不影响共享。",
  "geometry-rejected": "无法确认共享窗口的位置。请恢复窗口后重新共享。",
  "geometry-timeout": "准备标注超时。请恢复共享窗口后重新共享。",
};

export function describeMeetingAnnotationControl(state: DesktopCommandResult<"meetingAnnotationState">) {
  if (state.active) return { label: "退出标注", title: "退出标注", disabled: false };
  if (state.available) return { label: "标注", title: "在共享画面上标注", disabled: false };
  if (state.preparing) return { label: "正在准备标注", title: "正在准备标注", disabled: true };
  const title = state.preparationReason && unavailableMessages[state.preparationReason];
  return title ? { label: "标注不可用", title, disabled: true } : null;
}
