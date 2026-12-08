import { createMeetingSemanticAnnotationController } from "./meeting-semantic-annotation-controller";
import type { MeetingSemanticNativeEvent } from "@jugglework/types/desktop-ipc";

type Options = Parameters<typeof createMeetingSemanticAnnotationController>[1] & {
  /** Native reported the shared window minimized (true) or visible again (false). */
  onMinimized?(minimized: boolean): void;
};

export function attachMeetingSemanticAnnotation(captureId: string, options: Options = {}) {
  const controller = createMeetingSemanticAnnotationController(captureId, options);
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail as MeetingSemanticNativeEvent;
    if (typeof detail?.nativeSessionId !== "string" || !Number.isInteger(detail.generation)) return;
    controller.receive(detail);
    if (detail.captureId === captureId && detail.kind === "state") {
      if (detail.state === "minimized") options.onMinimized?.(true);
      else if (detail.state === "active") options.onMinimized?.(false);
    }
  };
  window.addEventListener("jugglework:meeting:semantic-annotation", listener);
  return () => { window.removeEventListener("jugglework:meeting:semantic-annotation", listener); controller.close(); };
}
