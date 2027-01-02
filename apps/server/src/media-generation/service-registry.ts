import type { MediaService } from "./media-service.js";
import type { AudioService } from "./audio-service.js";
import type { ThreeDJobs } from "./three-d-jobs.js";
import type { ThreeDRuntime } from "./three-d-runtime.js";
import { createThreeDService } from "./three-d-service.js";

export type MediaEntry = { capability: "media:model3d"; service: MediaService } |
  { capability: "media:audio"; service: AudioService };

export function createMediaServiceRegistry(threeD: ThreeDRuntime, jobs: ThreeDJobs, audio: AudioService) {
  return new Map<string, MediaEntry>([
    ["model3d", { capability: "media:model3d", service: createThreeDService(threeD, jobs) }],
    ["audio", { capability: "media:audio", service: audio }],
  ]);
}
