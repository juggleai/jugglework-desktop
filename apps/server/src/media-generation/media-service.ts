import { ApiError } from "../errors.js";

export type MediaAuthorization = () => Promise<boolean>;

export class MediaAccessDenied extends ApiError {
  constructor() { super(403, "media_access_denied", "未获授权使用该媒体服务。"); }
}

export async function requireMediaAccess(allowed: MediaAuthorization) {
  try {
    if (await allowed() === true) return;
  } catch { /* An unavailable policy must never grant access or leak host errors. */ }
  throw new MediaAccessDenied();
}

type Workspace = { id: string; path: string };

export interface MediaService {
  readonly generateFields: readonly string[];
  models(workspace: Workspace, mode: string | null): Promise<unknown>;
  jobs(workspace: Workspace, sessionId: string | null): unknown;
  generate(workspace: Workspace, body: Record<string, unknown>, authorize: MediaAuthorization): Promise<unknown>;
  assets(workspace: Workspace, signal: AbortSignal): Promise<unknown>;
  preview(workspace: Workspace, path: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }>;
}
