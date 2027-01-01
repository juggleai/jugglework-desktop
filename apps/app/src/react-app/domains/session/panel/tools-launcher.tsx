import { useState } from "react";
import { ArrowRight, Blocks, Film, Folders, Gamepad2, Globe, Settings2, Terminal } from "lucide-react";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";

function DesignIcon({ className }: { className: string }) {
  return desktopPluginLogo("juggledesign", className);
}

export function parseToolUrl(value: string, allowLocalHtml = false) {
  const input = value.trim();
  if (allowLocalHtml && /^file:\/\/\//i.test(input) && !/[\x00-\x1f\\]/.test(input)) {
    try {
      const url = new URL(input);
      if (!url.host && /\.html?$/i.test(decodeURIComponent(url.pathname))) return url.href;
    } catch { return null; }
  }
  if (!input || /[\s\\]/.test(input) || /^\//.test(input)) return null;
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(input);
  if (!hasScheme && /^[a-z][a-z\d+.-]*:(?!\d+(?:[/?#]|$))/i.test(input)) return null;
  try {
    const url = new URL(hasScheme ? input : `https://${input}`);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

type Props = {
  onOpenUrl?: (url: string) => Promise<void>;
  allowLocalHtml?: boolean;
  onFiles?: () => void;
  onTerminal?: () => void;
  onExtensions: () => void;
  onMotion?: () => void;
  onDesignPreview?: () => void;
  onGame?: () => void;
  workshops?: { id: string; label: string; open(): void }[];
  onHyperFrames?: () => void;
  hyperFramesLabel?: string;
};

export function ToolsLauncher({ onOpenUrl, allowLocalHtml, onFiles, onTerminal, onExtensions, onMotion, onGame, workshops, onHyperFrames, hyperFramesLabel,onDesignPreview }: Props) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const submit = async () => {
    if (!onOpenUrl || busy) return;
    const url = parseToolUrl(input, allowLocalHtml);
    if (!url) { setError(true); return; }
    setError(false);
    setBusy(true);
    try { await onOpenUrl(url); } catch { setError(true); } finally { setBusy(false); }
  };
  const tools = [
    { label: t("session_files.entry"), icon: Folders, open: onFiles },
    ...(onDesignPreview ? [{ label: t("navigation.juggledesign"), icon: DesignIcon, open: onDesignPreview }] : []),
    { label: t("terminal.title"), icon: Terminal, open: onTerminal },
    { label: t("extensions.title"), icon: Settings2, open: onExtensions },
    ...(onMotion ? [{ label: t("jugglemotion.editor"), icon: Film, open: onMotion }] : []),
    ...(onGame ? [{ label: t("jugglegame.try_template"), icon: Gamepad2, open: onGame }] : []),
    ...(workshops ?? []).map(item => ({ ...item, icon: Blocks })),
    ...(onHyperFrames ? [{ label: hyperFramesLabel ?? t("session.hyperframes_preview"), icon: HyperFramesIcon, open: onHyperFrames }] : []),
  ];
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-5 py-8" data-session-tools-launcher>
      <div className="m-auto w-full max-w-xl space-y-7">
        {onOpenUrl && <form className="space-y-2" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <div className="flex items-center gap-2 rounded-3xl border border-dls-border bg-background px-3 py-1 shadow-sm focus-within:ring-1 focus-within:ring-ring">
            <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Input type="text" inputMode="url" value={input} onChange={event => { setInput(event.target.value); setError(false); }}
              className="min-w-0 border-0 bg-transparent shadow-none focus-visible:ring-0" placeholder={t("session.tools_enter_url")}
              aria-label={t("session.tools_enter_url")} aria-invalid={error} autoComplete="off" spellCheck={false} autoFocus />
            <Button type="submit" variant="ghost" size="icon-sm" className="shrink-0 rounded-full" disabled={busy || !input.trim()} aria-label={t("session.tools_open")}>
              <ArrowRight className="size-4" aria-hidden />
            </Button>
          </div>
          {error && <p className="px-2 text-sm text-muted-foreground" role="alert">{t(/^file:/i.test(input.trim()) ? "browser.navigation_failed" : "session.tools_url_error")}</p>}
        </form>}
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">{t("session.tools_open")}</h2>
          <div className={`grid gap-2 ${onDesignPreview || workshops?.length ? "grid-cols-[repeat(auto-fit,minmax(96px,1fr))]" : "grid-cols-[repeat(auto-fit,minmax(76px,1fr))]"}`}>
            {tools.map(({ label, icon: Icon, open }, i) => <Button key={`${i}:${label}`} type="button" title={label} variant="ghost" disabled={!open} onClick={open}
              className="h-auto min-w-0 flex-col items-start gap-2 rounded-2xl bg-muted/70 px-3 py-3 text-left hover:bg-muted">
              <Icon className="size-4" aria-hidden /><span className="max-w-full truncate">{label}</span>
            </Button>)}
          </div>
        </div>
      </div>
    </div>
  );
}
