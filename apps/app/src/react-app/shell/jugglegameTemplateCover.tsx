import { useEffect, useRef, useState } from "react";
import { FileCode2 } from "lucide-react";
import type { JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { juggleGameCover } from "./jugglegameCover";
import type { remoteCovers } from "./jugglegameRemote";

export function TemplateCover({ template, observe, thumbnail }: {
  template: JuggleGameTemplate;
  observe: ReturnType<typeof remoteCovers>;
  thumbnail?: boolean;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState(() => juggleGameCover(template.id));
  useEffect(() => {
    setUrl(juggleGameCover(template.id));
    if (frame.current) return observe(frame.current, template, setUrl);
  }, [observe, template]);
  return (
    <span ref={frame} aria-hidden className={thumbnail ? "h-12 w-20 shrink-0 overflow-hidden rounded-md border border-dls-border" : "absolute inset-0"}>
      {url ? <img src={url} alt="" loading="lazy" onError={() => setUrl("")}
        className="size-full object-cover motion-safe:transition-transform motion-safe:duration-300 group-hover:scale-105" /> : (
        <span className="grid size-full place-items-center bg-gradient-to-br from-primary/20 via-dls-surface-muted to-primary/40 text-primary">
          <FileCode2 className={thumbnail ? "size-6" : "size-16"} strokeWidth={1.3} />
        </span>
      )}
    </span>
  );
}
