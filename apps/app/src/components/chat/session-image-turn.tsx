import * as React from "react";
import { LoaderCircle, Pencil, RotateCcw } from "lucide-react";
import type { SessionImageTurn } from "@jugglework/types/media-generation";
import { t } from "@/i18n";
import { GeneratedImageResultCard } from "./generated-image-result-card";

export type ImageAction = "edit" | "redo";
export const ImageTurnsContext = React.createContext<{
  turns: SessionImageTurn[];
  open: (turn: SessionImageTurn, action: ImageAction) => void;
} | null>(null);

export function ImageActions({ turn }: { turn: SessionImageTurn }) {
  const context = React.useContext(ImageTurnsContext);
  if (!context) return null;
  const ref = turn.request.references[0];
  const source = ref ? context.turns.find(item => item.artifact?.path === ref.path) : null;
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2 text-xs text-muted-foreground">
      {turn.artifact && <button type="button" className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" onClick={() => context.open(turn, "edit")}>
        <Pencil className="size-3" />{t("image.edit")}
      </button>}
      <button type="button" className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" onClick={() => context.open(turn, "redo")}>
        <RotateCcw className="size-3" />{t(turn.artifact ? "image.redo" : "image.restore")}
      </button>
      <details className="min-w-0 grow basis-32 py-1.5">
        <summary className="cursor-pointer">{t("image.settings")} · {turn.size ?? t("composer.image_generation_auto")}</summary>
        <div className="mt-2 space-y-1 break-words rounded-lg bg-muted/50 p-3">
          <div>{turn.request.model.providerID} / {turn.request.model.modelID} · {t("composer.image_generation_style_" + turn.request.style)}</div>
          <p className="whitespace-pre-wrap">{turn.request.prompt}</p>
          {turn.request.references.map((item, i) => <div key={i}>{t("image.reference")} {i + 1} · {item.path.split("/").at(-1)}</div>)}
          {source && <p>{t("image.source")} · {source.request.prompt.slice(0, 90)}</p>}
          <p>{t("image.cost")}</p>
        </div>
      </details>
    </div>
  );
}

export function ImageTurnCard({ messageId }: { messageId: string }) {
  const context = React.useContext(ImageTurnsContext);
  const turn = context?.turns.find(item => item.request.messageId === messageId);
  if (!turn) return null;
  const { artifact, request, status } = turn;
  return (
    <div className="mx-auto my-3 w-full max-w-5xl px-3 md:px-8" data-testid="image-job">
      {artifact ? (
        <GeneratedImageResultCard result={{ toolCallId: turn.id, path: artifact.path, name: artifact.path.split("/").at(-1)!,
          mimeType: artifact.mimeType, bytes: artifact.bytes, model: request.model, mode: turn.mode }} />
      ) : (
        <div role="status" className="flex items-center gap-3 rounded-xl border bg-muted/30 p-4 text-sm">
          {status === "running" && <LoaderCircle className="size-4 animate-spin" />}
          <div>
            <div>{status === "submission_unknown" ? t("image.unknown") : status === "failed" ? turn.error?.message ?? t("image.failed")
              : t(turn.phase === "saving" ? "image.saving" : "image.generating")}</div>
            <div className="mt-1 text-xs text-muted-foreground">{request.model.modelID} · {request.aspectRatio} · {t("image.reference")} × {request.references.length}</div>
          </div>
        </div>
      )}
      {status !== "running" && <ImageActions turn={turn} />}
    </div>
  );
}
