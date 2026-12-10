import { describe, expect, test } from "bun:test";
import { pickerLoadState, pickerStatusMessage } from "../src/react-app/domains/session/modals/model-picker-status";

describe("picker inventory feedback", () => {
  test("an idle query without a response isn't a successful empty inventory", () => {
    const state = pickerLoadState({ status: "pending", fetchStatus: "idle" }, "ready");
    expect(pickerStatusMessage(state, 0, "")).toBe("model_picker.loading");
  });

  test("cached results remain provisional during refetch, offline pause or cloud reconciliation", () => {
    for (const state of [
      pickerLoadState({ status: "success", fetchStatus: "fetching" }, "ready"),
      pickerLoadState({ status: "success", fetchStatus: "paused" }, "ready"),
      pickerLoadState({ status: "success", fetchStatus: "idle" }, "loading"),
    ]) {
      expect(pickerStatusMessage(state, 0, "missing")).toBe("model_picker.loading");
      expect(pickerStatusMessage(state, 1, "")).toBe("model_picker.verifying");
    }
  });

  test("failed inventory or cloud confirmation is never an empty result", () => {
    for (const state of [
      pickerLoadState({ status: "error", fetchStatus: "idle" }, "ready"),
      pickerLoadState({ status: "success", fetchStatus: "idle" }, "error"),
    ]) {
      for (const groups of [0, 1]) expect(pickerStatusMessage(state, groups, "")).toBe("model_picker.load_error");
    }
  });

  test("only settled lists distinguish no visible models from no search matches", () => {
    const state = pickerLoadState({ status: "success", fetchStatus: "idle" }, "ready");
    expect(pickerStatusMessage(state, 1, "")).toBeNull();
    expect(pickerStatusMessage(state, 0, "  ")).toBe("model_picker.no_models_available");
    expect(pickerStatusMessage(state, 0, "missing")).toBe("model_picker.no_results");
  });
});
