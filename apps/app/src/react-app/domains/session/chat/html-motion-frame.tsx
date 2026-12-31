import { useEffect, useState } from "react";
import type { MotionComposition } from "@/app/lib/jugglework-server";
import { cachedFrames, clipFrames, receiptKey } from "../panel/animation-clip";

export function HtmlMotionFrame({ source, seconds, thumbnail }: {
  source: MotionComposition; seconds: number; thumbnail?: boolean;
}) {
  const key = receiptKey(source) + source.sha256;
  const [value, setValue] = useState(() => cachedFrames(source));
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    fail(false);
    setValue(cachedFrames(source));
    clipFrames(source).then(result => { if (current) setValue(result); })
      .catch(() => { if (current) fail(true); });
    return () => { current = false; };
  }, [key, attempt]);
  if (!value || receiptKey(value) !== receiptKey(source)) return thumbnail ? null :
    failed ? <button onClick={() => retry(n => n + 1)}>动效预览失败，点击重试</button> : <span>正在加载动效…</span>;
  const index = Math.min(value.frames.length - 1, Math.floor((seconds % value.duration) * value.fps));
  return <img alt={thumbnail ? "" : "动效预览"} className="absolute inset-0 h-full w-full object-cover pointer-events-none"
    src={`data:image/jpeg;base64,${value.frames[index]}`} />;
}
