export type ThreeDMode = "text-to-3d" | "image-to-3d";
type ThreeDModel = { ref: { providerID: string; modelID: string }; mode: ThreeDMode; estimatedCny: number };
export type ThreeDRequest = { sessionId: string; clientRequestId: string; model: ThreeDModel["ref"] } & (
  { mode: "text-to-3d"; prompt: string } |
  { mode: "image-to-3d"; sourceImagePath: string; sourceImage?: never } |
  { mode: "image-to-3d"; sourceImage: { mime: string; base64: string }; sourceImagePath?: never; prompt?: never }
);
export type ThreeDJob = {
  id: string; model: ThreeDModel["ref"]; mode: ThreeDMode;
  status: "submitting" | "queued" | "running" | "downloading" | "completed" | "failed" | "submission_unknown";
  credits?: number; error?: { code: string; message: string }; artifact?: { path: string; bytes: number };
};
export type ModelMedia = {
  models(mode: ThreeDMode): Promise<{ ok: boolean; models: ThreeDModel[] }>;
  jobs(): Promise<{ items: (ThreeDJob & { createdAt: number })[] }>;
  generate(body: ThreeDRequest): Promise<{ ok: true; job: ThreeDJob } | { ok: false; error: string }>;
  assets(): Promise<{ items: { path: string; bytes: number; createdAt: number; modelID: string; mode: ThreeDMode; credits?: number }[]; truncated: boolean }>;
  preview(path: string): Promise<{ data: ArrayBuffer; contentType: string | null; filename: string | null }>;
};
