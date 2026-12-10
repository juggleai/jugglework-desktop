export type PickerLoadState = "loading" | "ready" | "error";

export function pickerLoadState(query: {
  status: "pending" | "success" | "error";
  fetchStatus: "idle" | "fetching" | "paused";
}, sync: PickerLoadState): PickerLoadState {
  if (query.fetchStatus !== "idle") return "loading";
  if (query.status === "error" || sync === "error") return "error";
  return query.status === "success" ? sync : "loading";
}

export function pickerStatusMessage(state: PickerLoadState, groups: number, query: string) {
  if (state === "error") return "model_picker.load_error";
  if (state === "loading") return groups ? "model_picker.verifying" : "model_picker.loading";
  if (groups) return null;
  return query.trim() ? "model_picker.no_results" : "model_picker.no_models_available";
}
