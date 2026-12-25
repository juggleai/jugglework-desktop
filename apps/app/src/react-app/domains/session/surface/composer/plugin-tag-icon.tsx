/** @jsxImportSource react */
import { FileSpreadsheet, FileText, Plug, Presentation } from "lucide-react";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import { isHyperFramesExtension, type ComposerCapabilityKind } from "./capability-tags";
import { officePluginFromTokenName, type OfficePluginKind } from "./office-plugin";

export function OfficePluginIcon({ kind, size }: { kind: OfficePluginKind; size: number }) {
  const Icon = kind === "docx" ? FileText : kind === "xlsx" ? FileSpreadsheet : Presentation;
  return <Icon size={size} strokeWidth={1.8} aria-hidden className={kind === "docx" ? "text-blue-600 dark:text-blue-400" : kind === "xlsx" ? "text-green-600 dark:text-green-400" : "text-amber-600 dark:text-amber-400"} />;
}

const desktopIds = new Map([
  ["jugglegame", "jugglegame"], ["jugglemotion", "jugglemotion"],
  ["jugglework browser", "jugglework-browser"], ["computer use", "computer-use"],
  ["voice mode", "jugglework-voice"], ["website clone", "web-clone"],
]);

// Lexical and the transcript use the same local artwork, never a URL from message text.
export function pluginTagIcon(kind: ComposerCapabilityKind, name: string) {
  if (kind === "skill" && name === "web-clone") return desktopPluginLogo(name, "size-4");
  if (kind !== "extension") return null;
  if (isHyperFramesExtension(kind, name)) return <HyperFramesIcon />;
  const office = officePluginFromTokenName(name);
  if (office) return <OfficePluginIcon kind={office} size={16} />;
  const id = desktopIds.get(name.trim().toLowerCase());
  return (id && desktopPluginLogo(id, "size-4")) || <Plug size={16} aria-hidden />;
}

export const pluginTagIconClass = "pointer-events-none mr-1 inline-flex size-4 shrink-0 items-center justify-center";
