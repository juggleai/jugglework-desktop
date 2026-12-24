import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { isHyperFramesProof, type HyperFramesProof, type HyperFramesSessionBridge } from "./hyperframes-session-bridge";

type Props = { bridge: HyperFramesSessionBridge; workspaceId: string; sessionId: string };

export function SessionHyperFramesPanel(props: Props) {
  return <ScopedPanel key={JSON.stringify([props.workspaceId, props.sessionId])} {...props} />;
}

type Review = { state: "loading" | "failed" } | { state: "review"; proof: HyperFramesProof };
type SaveState = "idle" | "saving" | "saved" | "failed";

// The host keeps one active proof. Drain old operations before restoring a new
// one, even when switching tabs has already unmounted the original panel.
const pendingOperations = new WeakMap<HyperFramesSessionBridge, Promise<void>>();
function runInOrder<T>(bridge: HyperFramesSessionBridge, run: () => Promise<T>) {
  const result = (pendingOperations.get(bridge) ?? Promise.resolve()).then(run);
  pendingOperations.set(bridge, result.then(() => {}, () => {}));
  return result;
}

function ScopedPanel({ bridge, workspaceId, sessionId }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState<Review>({ state: "loading" });
  const [media, setMedia] = useState<"loading" | "ready" | "failed">("loading");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const active = useRef<{ saving: boolean } | null>(null);

  useLayoutEffect(() => {
    const request = { saving: false };
    active.current = request;
    setReview({ state: "loading" });
    setMedia("loading");
    setSaveState("idle");
    void runInOrder(bridge, async () => {
      if (active.current !== request) return;
      try {
        const proof = await bridge.hyperframesSession({ workspaceId, sessionId, action: "restore" });
        if (active.current === request) setReview(isHyperFramesProof(proof) ? { state: "review", proof } : { state: "failed" });
      } catch {
        if (active.current === request) setReview({ state: "failed" });
      }
    });
    return () => { active.current = null; };
  }, [attempt, bridge, workspaceId, sessionId]);

  const save = async () => {
    const request = active.current;
    if (!request || request.saving || review.state !== "review" || media !== "ready" || saveState === "saved") return;
    request.saving = true;
    setSaveState("saving");
    const { proofId, sha256 } = review.proof;
    try {
      const result = await runInOrder(bridge, async () => {
        if (active.current !== request) return;
        return bridge.hyperframesSession({ workspaceId, sessionId, action: "save", proofId, sha256 });
      });
      if (active.current === request) {
        setSaveState(result?.saved === true && (result.sha256 === undefined || result.sha256 === sha256) ? "saved" : "failed");
      }
    } catch {
      if (active.current === request) setSaveState("failed");
    } finally {
      request.saving = false;
    }
  };

  return <section className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" aria-label={t("session.hyperframes_test")}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">{t("session.hyperframes_test")}</h2>
      <Button type="button" size="sm" variant="outline" disabled={review.state === "loading" || saveState === "saving"}
        onClick={() => setAttempt(value => value + 1)}>{t("session.hyperframes_restore")}</Button>
    </div>
    {review.state === "loading" && <p role="status">{t("session.hyperframes_restoring")}</p>}
    {review.state === "failed" && <p role="alert">{t("session.hyperframes_restore_failed")}</p>}
    {review.state === "review" && <>
      <p className="break-all text-xs text-muted-foreground">{t("session.hyperframes_revision", { project: review.proof.projectId, revision: String(review.proof.revision) })}</p>
      <video key={attempt} controls playsInline preload="auto" title={t("session.hyperframes_preview")}
        className="max-h-[60vh] w-full rounded-lg bg-black" onCanPlayThrough={() => setMedia("ready")} onError={() => setMedia("failed")}>
        <source src={review.proof.previewUrl} type="video/mp4" onError={() => setMedia("failed")} />
      </video>
      {media === "failed" && <p role="alert">{t("session.hyperframes_preview_failed")}</p>}
      <Button type="button" size="sm" disabled={media !== "ready" || saveState === "saving" || saveState === "saved"}
        onClick={() => void save()}>{t("session.hyperframes_save")}</Button>
      {saveState === "saving" && <p role="status">{t("session.hyperframes_saving")}</p>}
      {saveState === "saved" && <p role="status">{t("session.hyperframes_saved")}</p>}
      {saveState === "failed" && <p role="alert">{t("session.hyperframes_save_failed")}</p>}
    </>}
  </section>;
}
