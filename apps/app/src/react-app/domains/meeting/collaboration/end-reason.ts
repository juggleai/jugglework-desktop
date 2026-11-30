// User-facing text for why a collaborative annotation source ended, from the
// close event reason or the session's stop code. Unknown reasons get a generic line.
const TEXT: Record<string, string> = {
  host: "主持人已结束标注。",
  "lease-expired": "与服务端的标注连接已中断，标注已结束。",
  "owner-left": "共享者已离开会议，标注已结束。",
  "meeting-ended": "会议已结束。",
  resized: "共享画面尺寸已改变，标注已重置。",
  "share-stopped": "共享已停止，标注已结束。",
  owner: "共享者已结束标注。",
  unauthorized: "登录状态已失效，标注已停止。",
  scope_changed: "组织或账号已切换，标注已停止。",
  meeting_session_invalid: "参会资格已失效，标注已停止。",
};

export function annotationEndText(reason: string | undefined, role: "sharer" | "viewer"): string {
  const text = reason ? TEXT[reason] : undefined;
  if (text) return text;
  return role === "sharer" ? "多人标注已结束，你仍可继续共享。" : "共享画面上的标注已结束。";
}
