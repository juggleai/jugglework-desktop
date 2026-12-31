import type { ReferenceJob } from "./jobs.js";

/** Review cuts are already quantized to the target frame grid; don't round each duration again. */
export function compileReference(job: ReferenceJob) {
  const edges = [0, ...job.cuts!, job.totalFrames!];
  return {
    aspectRatio: job.aspectRatio!,
    resolution: 720 as const,
    scenes: edges.slice(1).map((end, index) => ({
      id: `scene-${index + 1}`, title: `镜头 ${index + 1}`, frames: end - edges[index],
    })),
  };
}
