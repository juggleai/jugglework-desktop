import { test, expect } from "bun:test";
import type { ComposerDraft, ComposerImageGenerationOptions, ComposerAttachment } from "../src/app/types";
import { submitSessionDraft } from "../src/react-app/domains/session/sync/draft-submission";
import { useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";
import { canSteerQueuedDraft } from "../src/react-app/domains/session/surface/queued-draft-policy";
import { parseComposerImageModels, imageReferenceIssue } from "../src/react-app/domains/session/surface/composer/image-generation";
import { restoreImageReferences, imageDigest } from "../src/react-app/domains/session/sync/image-submission";

const mode: ComposerImageGenerationOptions = {
  sessionImageJobs: true, requestId: crypto.randomUUID(), messageId: "msg_picture123456",
  model: { providerID: "test", modelID: "painter" }, providerName: "Test", modelName: "Painter", aspectRatio: "1:1", style: "anime",
};
const image = (id: string): ComposerAttachment => ({
  file: new File([id], id + ".png", { type: "image/png" }), mimeType: "image/png", kind: "image", id, name: id + ".png", size: id.length,
});
const draft: ComposerDraft = { mode: "prompt", text: "保留商品文字", resolvedText: "保留商品文字", parts: [{ type: "text", text: "保留商品文字" }],
  attachments: [image("b"), image("a")], imageGeneration: mode };

test("closing keeps text and files, queue acceptance clears only this input and queue edit restores the mode", () => {
  const store = useComposerStateStore.getState();
  const id = "picture-a";
  store.setDraft(id, draft.text);
  store.setAttachments(id, draft.attachments);
  store.setImageMode(id, mode);
  store.setImageMode("picture-b", mode);
  store.setImageMode(id, null);
  expect(useComposerStateStore.getState().sessions[id]).toMatchObject({ draft: draft.text, attachments: draft.attachments });
  expect(useComposerStateStore.getState().sessions[id]?.imageGeneration).toBeUndefined();
  store.setImageMode(id, mode);
  store.appendQueuedDraft(id, draft);
  store.clearSession(id);
  const state = useComposerStateStore.getState();
  expect(state.sessions[id]).toBeUndefined();
  expect(state.sessions["picture-b"]?.imageGeneration).toEqual(mode);
  const queued = state.queuedDrafts[id]![0]!;
  expect(canSteerQueuedDraft(queued.draft)).toBe(false);
  store.editQueuedDraft(id, queued.id);
  expect(useComposerStateStore.getState().sessions[id]?.imageGeneration).toEqual(mode);
});

test("edit-only models remain discoverable, reject the wrong number of files and require consent for previous attachments", () => {
  const [model] = parseComposerImageModels({ sessionImageJobs: true, models: [{ ref: mode.model, capabilities: { multiImageToImage: true, inputImage: { mimeTypes: ["image/png"], maxCount: 2 } } }] });
  expect(imageReferenceIssue(model!, [])).toBe("image.required");
  expect(imageReferenceIssue(model!, [image("a")])).toBe("image.incompatible");
  expect(imageReferenceIssue(model!, draft.attachments, ["b"])).toBe("image.confirm");
  expect(imageReferenceIssue(model!, draft.attachments)).toBeNull();
  expect(imageReferenceIssue(model!, [...draft.attachments, image("c")])).toBe("image.incompatible");
});

test("direct image submission skips chat, preserves reference order, recovers lost acknowledgement without a second POST", async () => {
  const sent: any[] = [];
  const client = {
    uploadInbox: async (_: string, file: File, options: { path: string }) => ({ path: options.path, ok: true, bytes: file.size }),
    submitImageJob: async (_: string, __: string, body: unknown) => { sent.push(body); throw new Error("response lost"); },
    sessionImageJobs: async () => ({ items: [{ request: sent[0], phase: "generating" }] }),
  };
  const result = await submitSessionDraft({
    draft, endpoint: { workspaceId: "ws", client }, host: client, workspaceId: "ws", sessionId: "ses_a",
    isCurrent: () => true, validateGeneration: () => true,
    prepare: async () => { throw Error("chat model should not be prepared"); },
    cloudSubmit: async ({ send }: { send: () => Promise<unknown> }) => { await send(); return { outcome: "sent", bypassed: true }; },
  } as never);
  expect(result.outcome).toBe("sent");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ model: mode.model, prompt: draft.text, style: "anime", aspectRatio: "1:1", clientRequestId: mode.requestId });
  expect(sent[0].references.map((item: any) => item.path.slice(-5))).toEqual(["b.png", "a.png"]);
});

test("restoring a replaced reference never silently generates from text", async () => {
  const digest = await imageDigest(new Uint8Array([1]).buffer);
  const client = { downloadWorkspaceFile: async () => ({ data: new Uint8Array([2]).buffer }) };
  await expect(restoreImageReferences(client as never, "ws", [{ path: "artifacts/a.png", digest }])).rejects.toThrow();
});

test("unconfirmed sends reuse identifiers only for the same unchanged image draft", async () => {
  const { rememberImageReceipt, imageRequestIds, submitImageDraft, ImageReceiptUnknown } = await import("../src/react-app/domains/session/sync/image-submission");
  const client = { submitImageJob: async () => { throw Error("lost"); }, sessionImageJobs: async () => { throw Error("offline"); } };
  const first = { ...draft, attachments: [] };
  await expect(submitImageDraft(first, client as never, "ws", "ses", () => true)).rejects.toBeInstanceOf(ImageReceiptUnknown);
  rememberImageReceipt(mode, first);
  const retry = (text = first.text, files: ComposerAttachment[] = []) => imageRequestIds(mode, text, files, () => "new");
  expect(retry()).toEqual({ messageId: mode.messageId, requestId: mode.requestId });
  expect(retry("另画一张").requestId).not.toBe(mode.requestId);
  expect(retry(first.text, draft.attachments).requestId).not.toBe(mode.requestId);
});
