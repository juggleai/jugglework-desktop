import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { verifiedVideo } from "./hyperframes-playback";
import { projectPreview, studio, type StudioValue } from "./hyperframes-project";
import type { HyperFramesResult } from "./hyperframes-result";

export type AnimationExport = Extract<HyperFramesResult, { kind: "hyperframes-video" }>;
type Source = Omit<StudioValue, "frames" | "width" | "height" | "fps">;
const receipts = new Map<string, AnimationExport>();
const pending = new Map<string, Promise<AnimationExport | undefined>>();
export function receiptKey(value: Omit<Source, "duration">) {
  return JSON.stringify([value.workspaceId, value.sessionId, value.projectId, value.turnId, value.revision]);
}
export const exportedClip = (value: Source) => receipts.get(receiptKey(value));

// Only invoked by an explicit export/insert action. Native confirmation is per submission.
export async function renderClip(value: Source) {
  const key = receiptKey(value);
  if (receipts.has(key)) return receipts.get(key);
  if (pending.has(key)) return pending.get(key);
  const request = (async () => {
    const result = await studio("export", value) as AnimationExport | { cancelled: true };
    if ("cancelled" in result) return;
    if (result.revision !== value.revision || result.projectId !== value.projectId || result.turnId !== value.turnId ||
        !result.path || result.kind !== "hyperframes-video" || !/^[a-f0-9]{64}$/i.test(result.sha256)) throw Error("导出结果无效");
    receipts.set(key, result);
    if (receipts.size > 128) receipts.delete(receipts.keys().next().value!);
    return result;
  })();
  pending.set(key, request);
  try { return await request; } finally { pending.delete(key); }
}

export type AnimationAssetClient = Pick<JuggleWorkServerClient, "downloadWorkspaceFile" | "motionImport"> &
  Partial<Pick<JuggleWorkServerClient, "motionImportAnimation">>;

export async function animationAsset(client: AnimationAssetClient,
  source: Source, video: AnimationExport, workspaceId: string, scope?: string) {
  // Do not delegate cross-workspace access to the target workspace's server.
  let media = source.workspaceId === workspaceId
    ? await client.motionImportAnimation?.(workspaceId, video.path, video.sha256.toLowerCase(), scope)
    : undefined;
  if (media === undefined) {
    const { data } = await client.downloadWorkspaceFile(source.workspaceId, video.path);
    const blob = await verifiedVideo(data, video);
    const file = new File([blob], "animation.mp4", { type: blob.type });
    media = scope ? await client.motionImport(workspaceId, file, scope) : await client.motionImport(workspaceId, file);
  }
  return { media, duration: source.duration, composition: {
    workspaceId: source.workspaceId, sessionId: source.sessionId, projectId: video.projectId,
    turnId: video.turnId, revision: video.revision, sha256: video.sha256.toLowerCase(),
  } };
}

type Clip = import("@/app/lib/jugglework-server").MotionComposition;
const previews = new Map<string, StudioValue>();
const inflight = new Map<string, Promise<StudioValue>>();
let queue = Promise.resolve();
export function cachedFrames(source: Clip) {
  return previews.get(receiptKey(source) + source.sha256);
}
function remember(source: Clip, value: StudioValue) {
  previews.set(receiptKey(source) + source.sha256, value);
  if (previews.size > 3) previews.delete(previews.keys().next().value!);
  return value;
}
export function clipFrames(source: Clip) {
  const cached = cachedFrames(source);
  if (cached) return Promise.resolve(cached);
  const key = receiptKey(source) + source.sha256;
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = queue.then(async () => {
    const preview = await projectPreview(source, () => true, true);
    return remember(source, preview);
  }).finally(() => inflight.delete(key));
  inflight.set(key, request);
  queue = request.then(() => {}, () => {});
  return request;
}
export async function pinAnimation(value: StudioValue) {
  const { workspaceId, sessionId, projectId, turnId, revision, duration } = value;
  const { sha256 } = await studio("pin", value) as { sha256: string };
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid animation");
  const composition = { kind: "html" as const, workspaceId, sessionId, projectId, turnId, revision, sha256 };
  remember(composition, value);
  return { duration, composition };
}
export async function exportFilm(workspaceId: string, sessionId: string, projectId: string, revision: number, scoped: boolean) {
  const host = window.__JUGGLEWORK_ELECTRON__ as { hyperframesStudio(input: unknown): Promise<{started?: boolean; cancelled?: boolean}> };
  const result = await host.hyperframesStudio({ action: "film-export", workspaceId, sessionId, projectId, revision, scoped });
  if (!result.started && !result.cancelled) throw Error("无法启动整片导出");
}
