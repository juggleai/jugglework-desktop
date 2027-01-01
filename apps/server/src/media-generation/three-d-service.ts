import { z } from "zod";
import { ApiError } from "../errors.js";
import { threeDGenerate, threeDList } from "../extensions/media-generation.js";
import type { MediaService } from "./media-service.js";
import { inspectGlbArtifact, readGlbPreview } from "./three-d-files.js";
import type { ThreeDJobs, ThreeDRow } from "./three-d-jobs.js";
import { threeDSessionId, type ThreeDRuntime } from "./three-d-runtime.js";

// Derive the workshop-only variant without widening the extension's strict schema.
const workshopGenerate = z.union([threeDGenerate, threeDGenerate.options[1].omit({ sourceImagePath: true }).extend({
  sourceImage: z.strictObject({ mime: z.enum(["image/png", "image/jpeg", "image/webp"]), base64: z.string() }),
})]);

type Asset = {
  path: string; bytes: number; createdAt: number; modelID: string; mode: ThreeDRow["mode"]; credits?: number;
};

export function createThreeDService(runtime: ThreeDRuntime, jobs: ThreeDJobs): MediaService {
  return {
    generateFields: ["sessionId", "clientRequestId", "model", "mode", "prompt", "sourceImagePath", "sourceImage"],
    models({ id: workspaceId }, mode) {
      const query = threeDList.safeParse({ mode });
      if (!query.success) throw new ApiError(400, "invalid_3d_payload", "请选择文生 3D 或图生 3D。");
      return runtime.listModels(query.data.mode, { workspaceId }, "read");
    },
    generate({ id: workspaceId }, { sessionId: rawSessionId, ...args }, authorize) {
      const sessionId = threeDSessionId(rawSessionId);
      const input = workshopGenerate.safeParse(args);
      if (!input.success) throw new ApiError(400, "invalid_3d_payload", "请提供有效的 3D 模型请求，文字与图片不能同时提交。");
      return runtime.generate(input.data, { workspaceId, sessionId }, authorize);
    },
    jobs({ id: workspaceId }, sessionId) {
      return { items: jobs.recent({ workspaceId, sessionId: threeDSessionId(sessionId) }) };
    },
    async assets(workspace, signal) {
      const items: Asset[] = [];
      for (const row of jobs.completed(workspace.id)) {
        signal.throwIfAborted();
        const { mode, model_id: modelID, created_at: createdAt, credits } = row;
        if (!row.artifact || (mode !== "text-to-3d" && mode !== "image-to-3d") ||
            !Number.isSafeInteger(createdAt) || typeof modelID !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(modelID)) continue;
        const file = await inspectGlbArtifact(workspace.path, row.artifact);
        if (!file) continue;
        if (items.length === 100) return { items, truncated: true };
        items.push({ path: file.path, bytes: file.bytes, createdAt, modelID, mode,
          ...(credits !== null && Number.isFinite(credits) && credits >= 0 ? { credits } : {}) });
      }
      return { items, truncated: false };
    },
    async preview(workspace, path) {
      return { bytes: await readGlbPreview(workspace.path, path), contentType: "model/gltf-binary" };
    },
  };
}
