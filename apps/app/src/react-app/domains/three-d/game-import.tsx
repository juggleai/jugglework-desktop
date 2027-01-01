import { useEffect, useRef, useState } from "react";
import { Gamepad2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/lib/utils";
import { gameAssetPlan, type GameAssetMode, type SpriteSize } from "./assets-config";
import { getGameService } from "./game-service";
import { t } from "./messages";
import type { Viewer } from "./viewer";

type Target = { workspaceId: string; projectId: string };
type Game = Target & { name: string };
type Info = { title: string; revision: string; bytes: number };
type Receipt = Info & { folder: string; files: string[] };
type Payload = Target & ReturnType<typeof gameAssetPlan> & {
  kind: "import"; revision: string;
};
type Result<T> = Promise<({ ok: true } & T) | { ok: false; code: string }>;
export type GameBridge = {
  (request: { kind: "targets" }): Result<{ targets: Game[] }>;
  (request: Target & { kind: "inspect" }): Result<Info>;
  (request: Payload): Result<Receipt>;
};

function explain(code: string) {
  if (code === "GAME_REVISION_CONFLICT" || code === "GAME_EXTERNAL_EDIT") return t("three_d.game_changed");
  if (code === "GAME_FILE_REJECTED" || code === "GAME_PROJECT_TOO_LARGE") return t("three_d.game_budget");
  if (code.startsWith("DESKTOP_PLUGIN_") || code.startsWith("GAME_PLUGIN_") || code === "GAME_UNAUTHORIZED") return t("three_d.game_permissions");
  return t("three_d.game_error");
}

export function GameImport({ viewer, size }: { viewer: Pick<Viewer, "editedGlb" | "sheet">; size: SpriteSize }) {
  const desktop = getGameService() as GameBridge | undefined;
  const [targets, setTargets] = useState<Game[]>();
  const [selected, setSelected] = useState("");
  const [info, setInfo] = useState<Info>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [mode, setMode] = useState<GameAssetMode>("both");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  if (!desktop) return <p className="text-muted-foreground">{t("three_d.game_restart")}</p>;
  const bridge = desktop;

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(""); setReceipt(undefined);
    try { await action(); }
    catch { setInfo(undefined); setError(t("three_d.game_error")); }
    finally { lock.current = false; setBusy(false); }
  }
  function list() {
    void run(async () => {
      setInfo(undefined); setSelected(""); setTargets(undefined);
      const result = await bridge({ kind: "targets" });
      if (result.ok) setTargets(result.targets); else setError(explain(result.code));
    });
  }
  function select(workspaceId: string) {
    void run(async () => {
      setSelected(workspaceId); setInfo(undefined);
      const target = targets?.find(game => game.workspaceId === workspaceId);
      if (!target) return;
      const result = await bridge({ kind: "inspect", workspaceId, projectId: target.projectId });
      if (result.ok) setInfo(result); else setError(explain(result.code));
    });
  }
  function send() {
    const game = targets?.find(item => item.workspaceId === selected);
    if (!game || !info) return;
    void run(async () => {
      let request: Payload;
      const budget = 8 * 1024 ** 2;
      try {
        const glb = mode === "sprites" ? undefined : new Uint8Array(viewer.editedGlb());
        const bytes = glb?.byteLength ?? 0;
        const embedded = bytes + 4 * Math.ceil(bytes / 3);
        if (embedded > budget) { setError(t("three_d.game_budget")); return; }
        let png: Uint8Array | undefined;
        if (mode !== "model") {
          const blob = await viewer.sheet("sprites", size);
          if (embedded + blob.size > budget) { setError(t("three_d.game_budget")); return; }
          png = new Uint8Array(await blob.arrayBuffer());
        }
        request = { kind: "import", workspaceId: game.workspaceId, projectId: game.projectId,
          revision: info.revision, ...gameAssetPlan(mode, size, { glb, png }) };
      } catch { setError(t("three_d.export_error")); return; }
      if (!alive.current) return;
      const result = await bridge(request);
      if (!result.ok) { setInfo(undefined); setError(explain(result.code)); return; }
      setInfo(result); setReceipt(result);
    });
  }
  return <fieldset className="min-w-0 space-y-2 rounded-xl border bg-muted/30 p-3" disabled={busy}>
    <div className="flex items-center gap-2 font-semibold"><Gamepad2 className="size-4" />JuggleGame</div>
    <Button className="w-full" size="sm" variant="outline" onClick={list}>
      {targets ? t("three_d.game_refresh") : t("three_d.game_choose")}
    </Button>
    {targets && !targets.length && <p>{t("three_d.game_empty")}</p>}
    {targets && targets.length > 0 && <>
      <select className="w-full truncate rounded-md border bg-background p-2" aria-label={t("three_d.game_target")}
        value={selected} onChange={e => select(e.target.value)}>
        <option value="">{t("three_d.game_target")}</option>
        {targets.map(game => <option key={game.workspaceId} value={game.workspaceId}>{game.name} · {game.projectId.slice(0, 8)}</option>)}
      </select>
      {info && <>
        <p className="break-words font-medium">{info.title} · {formatFileSize(info.bytes)} / 32 MiB</p>
        <select className="w-full truncate rounded-md border bg-background p-2" aria-label={t("three_d.game_format")}
          value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
          <option value="both">GLB + PNG + JSON</option>
          <option value="model">GLB</option>
          <option value="sprites">PNG + JSON</option>
        </select>
        <p className="text-muted-foreground">{mode !== "model" && `${size} × ${size} px · `}{t("three_d.game_note")}</p>
        <Button size="sm" className="w-full bg-teal-700 text-white hover:bg-teal-800" onClick={send}>{t("three_d.game_import")}</Button>
      </>}
    </>}
    {busy && <p role="status">{t("common.loading")}</p>}
    {error && <p role="alert">{error}</p>}
    {receipt && <div role="status" className="space-y-1 break-words">
      <strong>{t("three_d.game_done")} · {receipt.title}</strong>
      <code className="block select-text break-all text-[11px]">{receipt.folder}/asset.mjs</code>
      <p>{receipt.files.map(name => name.split("/").pop()).join(" · ")}</p>
      <p className="text-muted-foreground">{t("three_d.game_use")}</p>
    </div>}
  </fieldset>;
}
