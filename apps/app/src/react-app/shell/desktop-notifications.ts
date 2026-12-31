import { desktopNotificationShow } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";
import {
  DEFAULT_DESKTOP_NOTIFICATION_PREFERENCE,
  isDesktopNotificationPreference,
  type DesktopNotificationPreference,
} from "@/react-app/kernel/desktop-notification-preferences";
import { LOCAL_PREFERENCES_KEY } from "@/react-app/kernel/local-preferences-storage";
import { currentLocale, t } from "@/i18n";
import type { DesktopDocsNotificationAction } from "@jugglework/types/desktop-ipc";

type DesktopNotificationImportance = "important" | "routine";

export type DesktopNotificationEvent =
  | { type: "task.completed"; sessionId: string }
  | { type: "task.failed"; sessionId: string; errorText?: string }
  | { type: "permission.asked"; sessionId: string; detail?: string }
  | { type: "question.asked"; sessionId: string; question?: string }
  | { type: "video.completed"; sessionId: string; detail?: string }
  | { type: "video.failed"; sessionId: string; detail?: string }
  | { type: "workflow.result"; permission?: boolean; attention: boolean; href: string }
  | { type: "automation.succeeded"; automationName: string; href: string }
  | { type: "automation.failed"; automationName: string; errorText?: string; href: string }
  | { type: "product-task.reminder"; taskTitle: string; href: string }
  | {
      type: "docs.collaboration";
      action: DesktopDocsNotificationAction;
      important: boolean;
    };

type NotificationCopy = {
  title: string;
  body: string;
  importance: DesktopNotificationImportance;
};

function readDesktopNotificationPreference(): DesktopNotificationPreference {
  if (typeof window === "undefined") return DEFAULT_DESKTOP_NOTIFICATION_PREFERENCE;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFERENCES_KEY);
    if (!raw) return DEFAULT_DESKTOP_NOTIFICATION_PREFERENCE;
    const parsed: unknown = JSON.parse(raw);
    const value = parsed && typeof parsed === "object"
      ? Reflect.get(parsed, "desktopNotifications")
      : undefined;
    return isDesktopNotificationPreference(value)
      ? value
      : DEFAULT_DESKTOP_NOTIFICATION_PREFERENCE;
  } catch {
    return DEFAULT_DESKTOP_NOTIFICATION_PREFERENCE;
  }
}

function shouldNotify(
  preference: DesktopNotificationPreference,
  importance: DesktopNotificationImportance,
) {
  if (preference === "off") return false;
  if (preference === "important") return importance === "important";
  return true;
}

function isAppInView() {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}

function copyForEvent(event: DesktopNotificationEvent): NotificationCopy {
  switch (event.type) {
    case "task.completed":
      return {
        title: "Task completed",
        body: "The session finished running.",
        importance: "routine",
      };
    case "task.failed":
      return {
        title: "Task failed",
        body: event.errorText?.trim() || "The session stopped with an error.",
        importance: "important",
      };
    case "permission.asked":
      return {
        title: "Permission needed",
        body: event.detail?.trim() || "A session is waiting for permission before it can continue.",
        importance: "important",
      };
    case "question.asked":
      return {
        title: "Question needs your answer",
        body: event.question?.trim() || "A session is waiting for your answer.",
        importance: "important",
      };
    case "video.completed":
      return {
        title: currentLocale() === "zh" ? "视频生成完成" : "Video generation completed",
        body: event.detail?.trim() || (currentLocale() === "zh" ? "视频已保存到工作区。" : "The video was saved to the workspace."),
        importance: "routine",
      };
    case "video.failed":
      return {
        title: currentLocale() === "zh" ? "视频生成失败" : "Video generation failed",
        body: event.detail?.trim() || (currentLocale() === "zh" ? "打开会话查看详情。" : "Open the session for details."),
        importance: "important",
      };
    case "workflow.result":
      return {
        title: currentLocale() === "zh" ? "工作流" : "Workflows",
        body: event.permission ? (currentLocale() === "zh" ? "工作流正在等待授权，点击查看操作和目标。" : "A workflow needs permission. Review the request.") : currentLocale() === "zh" ? (event.attention ? "有一次运行需要处理。" : "成果已保存。") : (event.attention ? "A run needs your attention." : "Your result is ready."),
        importance: event.attention ? "important" : "routine",
      };
    case "automation.succeeded":
      return {
        title: t("automation.notification_succeeded", { name: event.automationName }),
        body: t("automation.notification_succeeded_body"),
        importance: "routine",
      };
    case "automation.failed":
      return {
        title: t("automation.notification_failed", { name: event.automationName }),
        body: event.errorText?.trim() || t("automation.notification_failed_body"),
        importance: "important",
      };
    case "product-task.reminder":
      return {
        title: t("notifications.task_reminder_title"),
        body: event.taskTitle,
        importance: "important",
      };
    case "docs.collaboration": {
      let body = t("cloud_docs.card_comment");
      if (event.action.payload.part === "group")
        body = t("cloud_docs.card_group");
      else if (event.action.payload.kind.endsWith("user_mention"))
        body = t("cloud_docs.card_mention");
      else if (event.action.payload.kind === "comment.resolved")
        body = t("cloud_docs.card_resolved");
      return {
        title: t("cloud_docs.card_title"),
        body,
        importance: event.important ? "important" : "routine",
      };
    }
  }
}

export function notifyDesktopEvent(event: DesktopNotificationEvent): void {
  if (!isDesktopRuntime()) return;
  const copy = copyForEvent(event);
  if (!shouldNotify(readDesktopNotificationPreference(), copy.importance)) return;
  if (isAppInView()) return;

  void desktopNotificationShow({
    title: copy.title,
    body: copy.body,
    ...("href" in event ? { href: event.href } : {}),
    ...("action" in event ? { action: event.action } : {}),
  }).catch(() => undefined);
}
