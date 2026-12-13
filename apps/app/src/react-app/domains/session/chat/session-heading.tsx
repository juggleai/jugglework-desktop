/** @jsxImportSource react */
import { useEffect, useState, type CSSProperties } from "react";
import { GitBranch } from "lucide-react";
import { getGitBranch } from "@/app/lib/desktop";
import { isElectronRuntime } from "@/app/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

type Tone = "ready" | "pending" | "unavailable";
const colors = { ready: "bg-green-9", pending: "bg-amber-9", unavailable: "bg-red-9" };

export function SessionReadiness({ task, connect, connectLabel }: { task: Tone; connect: Tone; connectLabel: string }) {
  const tone = task === "ready" && connect === "ready" ? "ready" : task === "ready" || connect === "ready" ? "pending" : "unavailable";
  return <Tooltip>
    <TooltipTrigger render={<span data-testid="session-readiness-status"
      className={cn("inline-flex size-2.5 shrink-0 rounded-full windows:max-md:hidden mac:titlebar-no-drag", colors[tone])}
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties} />} />
    <TooltipContent side="bottom" align="start" className="flex-col items-start gap-2 py-2">
      <span className="flex items-center gap-2 whitespace-nowrap"><span className={cn("size-2 rounded-full", colors[task])} />
        <span>{t("status.ready_for_tasks")}: {task === "ready" ? "Ready" : task === "pending" ? "Checking" : "Not ready"}</span>
      </span>
      <span className="flex items-center gap-2 whitespace-nowrap"><span className={cn("size-2 rounded-full", colors[connect])} />
        <span>JuggleWork Connect: {connectLabel}</span>
      </span>
    </TooltipContent>
  </Tooltip>;
}

export function SessionWorkspaceLabel({ name, root }: { name?: string; root?: string }) {
  const [branch, setBranch] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!root || !isElectronRuntime()) { setBranch(""); setLoading(false); return; }
    let cancelled = false;
    const refresh = () => {
      getGitBranch(root).catch(() => "").then(value => {
        if (!cancelled) { setBranch(value); setLoading(false); }
      });
    };
    setLoading(true);
    refresh();
    window.addEventListener("focus", refresh);
    return () => { cancelled = true; window.removeEventListener("focus", refresh); };
  }, [root]);
  return <>
    {name && <span title={root} className="hidden truncate text-[13px] text-dls-secondary lg:inline">{name}</span>}
    {loading ? <span aria-hidden className="hidden h-3 w-14 shrink-0 animate-pulse rounded-full bg-dls-hover/80 lg:inline-block" /> : branch ? (
      <span className="hidden min-w-0 max-w-[180px] items-center gap-1 text-[12px] text-dls-secondary lg:inline-flex" title={branch}>
        <GitBranch size={12} className="shrink-0" /><span className="truncate">{branch}</span>
      </span>
    ) : null}
  </>;
}
