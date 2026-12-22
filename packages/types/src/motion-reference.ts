export type MotionReferenceSelection = { id: string; revision: number };

export type MotionReferenceJob = MotionReferenceSelection & {
  state: "ingesting" | "analyzing" | "review" | "failed" | "cancelled";
  totalFrames?: number;
  aspectRatio?: "16:9" | "9:16" | "1:1";
  cuts?: number[];
  thumbnails?: string[];
  error?: string;
};
