import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, Boxes, RefreshCw, Search } from "lucide-react";
import type { ModelMedia } from "./media";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn, formatFileSize } from "@/lib/utils";
import { t } from "./messages";

type Props = {
  client: { model3d: Pick<ModelMedia, "assets"> };
  workspaceId: string;
  activePath?: string;
  onOpen: (file: { path: string; name: string }) => void;
};

export function ThreeDAssets({ client, workspaceId, activePath, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["three-d-assets", workspaceId], queryFn: () => client.model3d.assets(),
    enabled: open, retry: false, staleTime: 0, refetchOnWindowFocus: false,
  });
  const term = search.trim().toLowerCase();
  const items = query.data?.items.filter(item => `${item.path} ${item.modelID}`.toLowerCase().includes(term)) ?? [];
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setSearch(""); }}>
    <PopoverTrigger render={<Button size="icon-sm" variant="ghost" className="shrink-0 mac:titlebar-no-drag"
      title={t("three_d.assets")} aria-label={t("three_d.assets")}><Boxes /></Button>} />
    <PopoverContent align="start" sideOffset={6} className="w-88 max-w-[90vw] gap-0 rounded-xl p-0">
      <div className="flex items-center gap-2 px-3 py-2">
        <Boxes className="size-4 text-muted-foreground" />
        <h3 className="flex-1 text-sm font-medium">{t("three_d.assets")}</h3>
        <Button variant="ghost" size="icon-sm" disabled={query.isFetching} onClick={() => void query.refetch()}
          title={t("common.refresh")} aria-label={t("common.refresh")}><RefreshCw className={cn(query.isFetching && "animate-spin")} /></Button>
      </div>
      {!!query.data?.items.length && <label className="mx-3 mb-2 flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs focus-within:ring-1 focus-within:ring-primary">
        <Search className="size-3.5 text-muted-foreground" />
        <input className="w-full bg-transparent outline-none" type="search" aria-label={t("three_d.search")} placeholder={t("three_d.search")}
          value={search} onChange={event => setSearch(event.target.value)} />
      </label>}
      <div className="max-h-[min(55vh,24rem)] overflow-y-auto border-t p-1.5">
        {query.isError || !items.length ? <p role="status" className="p-3 text-xs leading-5 text-muted-foreground">
          {query.isError ? t("three_d.list_error") : query.isPending ? t("common.loading") : term ? t("three_d.no_results") : t("three_d.empty")}
        </p> : items.map(item => {
          const name = item.path.split("/").pop()!;
          return <button type="button" key={item.path} title={item.path} aria-current={item.path === activePath ? "true" : undefined}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start hover:bg-muted aria-current:bg-accent"
            onClick={() => { onOpen({ path: item.path, name }); setOpen(false); setSearch(""); }}>
            <Box className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 text-xs">
              <span className="block truncate font-medium">{name}</span>
              <span className="mt-1 block truncate text-muted-foreground">{item.mode === "text-to-3d" ? t("providers.custom_3d_t2d") : t("providers.custom_3d_i2d")} · {item.modelID} · {formatFileSize(item.bytes)}</span>
              <span className="block truncate text-muted-foreground">{new Date(item.createdAt).toLocaleString()}{item.credits !== undefined && ` · ${t("three_d.credits", { count: item.credits })}`}</span>
            </span>
          </button>;
        })}
      </div>
      {query.data?.truncated && <p className="border-t px-3 py-2 text-xs text-muted-foreground">{t("three_d.latest")}</p>}
    </PopoverContent>
  </Popover>;
}
