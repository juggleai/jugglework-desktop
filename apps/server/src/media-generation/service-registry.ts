import type { MediaService } from "./media-service.js";
import type { ThreeDJobs } from "./three-d-jobs.js";
import type { ThreeDRuntime } from "./three-d-runtime.js";
import { createThreeDService } from "./three-d-service.js";

export function createMediaServiceRegistry(threeD: ThreeDRuntime, jobs: ThreeDJobs) {
  return new Map<string, { capability: string; service: MediaService }>([
    ["model3d", { capability: "media:model3d", service: createThreeDService(threeD, jobs) }],
  ]);
}
