import { useEffect, useState } from "react";
import { t } from "../../../../i18n";
import type { HyperFramesResult } from "./hyperframes-result";

export async function verifiedVideo(data: ArrayBuffer, result: Extract<HyperFramesResult, { kind: "hyperframes-video" }>) {
  if (data.byteLength < 16 || data.byteLength > 16 * 1024 * 1024 ||
      new TextDecoder().decode(new Uint8Array(data, 4, 4)) !== "ftyp") throw new Error("Invalid video");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== result.sha256.toLowerCase()) throw new Error("Video changed");
  return new Blob([data], { type: "video/mp4" });
}

export function GeneratedHyperFramesPreview({ video }: { video: Blob }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(video);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [video]);
  return <section className="min-h-0 flex-1 overflow-auto p-4" aria-label={t("session.hyperframes_preview")}>
    {failed ? <p role="alert">{t("session.hyperframes_restore_failed")}</p> : url && <video className="w-full" src={url} controls playsInline onError={() => setFailed(true)} />}
  </section>;
}
