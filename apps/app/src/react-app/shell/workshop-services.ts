import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import type { DirectoryReader } from "../domains/session/files/use-workspace-tree";

type Grants = { capabilities?: readonly string[] };
type Identity = Grants & { id: string; version: string };
type Media = ReturnType<JuggleWorkServerClient["workshopMedia"]>;
type Scoped = Pick<Media, "assets" | "preview"> & Partial<Pick<Media, "models" | "generate">> & { jobs?: () => Promise<unknown> };
type Audio = Extract<Media, { voices: unknown }>;
type ScopedAudio = Omit<Scoped, "preview"> & { preview: (path: string) => Promise<ArrayBuffer> } & Partial<ReturnType<typeof audioSession>>;

function audioSession(service: Audio, sessionId: string) {
  return {
    voices: (model: { providerID: string; modelID: string }, mode: string) => service.voices(sessionId, model, mode),
    job: (jobId: string) => service.job(sessionId, jobId),
    cancel: (jobId: string) => service.cancel(sessionId, jobId),
    audition: (jobId: string, candidateId?: string) => service.audition(sessionId, jobId, candidateId),
    saveVoice: ({ jobId, candidateId, name, clientRequestId }: Record<string, unknown>) =>
      service.saveVoice({ jobId, candidateId, name, clientRequestId, sessionId }),
    removeVoice: (voiceRef: string) => service.removeVoice(sessionId, voiceRef),
    discardAudition: (jobId: string) => service.discardAudition(sessionId, jobId),
  };
}

// Project only explicitly granted operations. The server independently checks
// the signed installation and the service's payload schema, including modes.
export function mediaServices({ id, version, capabilities }: Identity, client: JuggleWorkServerClient, workspaceId: string, sessionId?: string) {
  const scoped: Record<string, Readonly<Scoped | ScopedAudio>> & { audio?: Readonly<ScopedAudio> } = Object.create(null);
  for (const grant of capabilities ?? []) {
    const name = /^media:([a-z][a-z0-9-]{0,63})$/.exec(grant)?.[1];
    if (!name || (name === "audio" && id !== "workshop-sound")) continue;
    const service = client.workshopMedia(workspaceId, id, version, name);
    const session = sessionId ? {
      models: service.models, jobs: () => service.jobs(sessionId),
      // A caller-supplied JSON serializer must not replace the bound session.
      generate: ({ toJSON: _, ...body }: Record<string, unknown>) => service.generate({ ...body, sessionId }),
    } : {};
    if (name === "audio") {
      scoped.audio = Object.freeze({
        assets: service.assets,
        preview: async (path: string) => (await service.preview(path)).data,
        ...session,
        ...(sessionId && capabilities?.includes("voice:enroll") && "voices" in service ? audioSession(service, sessionId) : {}),
      });
    } else {
      scoped[name] = Object.freeze({ assets: service.assets, preview: service.preview, ...session });
    }
  }
  return Object.freeze(scoped);
}

export function nativeServices({ id, version, capabilities }: Identity, signal: AbortSignal) {
  const send = window.__JUGGLEWORK_ELECTRON__?.workshopGameAssets;
  if (!send || !capabilities?.includes("game:assets")) return Object.freeze({});
  return Object.freeze({ gameAssets: async (input: unknown) => {
    signal.throwIfAborted();
    return send(id, version, input);
  } });
}

export function directoryServices({ capabilities }: Grants, reader: DirectoryReader | null, root: string): DirectoryReader | null {
  if (!capabilities?.includes("directory:list") || !reader || !root) return null;
  return { file: { list: input => {
    const path = input?.path || ".";
    if (typeof path !== "string" || (path !== "." && (/[\\:\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part.startsWith("."))))) {
      throw Error("invalid_directory");
    }
    return reader.file.list({ directory: root, path });
  } } };
}
