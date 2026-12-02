import { describe, expect, test } from "bun:test";
import { describeMeetingAnnotationControl } from "../src/react-app/domains/meeting/meeting-annotation-control";

const unavailable = { available: false, active: false };

describe("meeting annotation control in the room and sharing bar", () => {
  test("does not offer annotation without a verified target or while awaiting publication", () => {
    expect(describeMeetingAnnotationControl(unavailable)).toBeNull();
    expect(describeMeetingAnnotationControl({ ...unavailable, preparationReason: "missing-window-identity" })).toBeNull();
    expect(describeMeetingAnnotationControl({ ...unavailable, preparationReason: "not-published" })).toBeNull();
  });

  test("shows loading only during explicit preparation", () => {
    expect(describeMeetingAnnotationControl({ ...unavailable, preparing: true })?.label).toBe("正在准备标注");
    expect(describeMeetingAnnotationControl({ ...unavailable, preparationReason: "geometry-timeout" })).toEqual({
      label: "标注不可用", title: "准备标注超时。请恢复共享窗口后重新共享。", disabled: true,
    });
    expect(describeMeetingAnnotationControl({ ...unavailable, preparationReason: "compositor-failed" })?.title).toContain("不影响共享");
  });

  test("active annotation can exit even if a new annotation cannot open", () => {
    expect(describeMeetingAnnotationControl({ ...unavailable, active: true })?.disabled).toBe(false);
    expect(describeMeetingAnnotationControl({ ...unavailable, available: true })?.label).toBe("标注");
  });
});
