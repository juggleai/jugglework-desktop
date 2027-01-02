import { officePluginFromInstruction, officePluginKinds } from "../surface/composer/office-plugin";
import { CAPABILITY_INSTRUCTION_RE, parseCapabilityInstruction } from "../surface/composer/capability-tags";

function isDesignInstruction(text: string) {
  const match = /^\[jugglework:design:v1\]\r?\n([^\r\n]+)/.exec(text);
  if (!match) return false;
  try {
    const { id, revision, index, mode } = JSON.parse(match[1]!);
    return typeof id === "string" && id.trim().length > 0 &&
      Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(index) && index >= 0 &&
      mode === "create";
  } catch {
    return false;
  }
}

function isMusicInstruction(text: string) {
  return text.startsWith("[jugglework:workshop:create:v1]\nplugin=workshop-music\n") ||
    /^\[jugglework:workshop:v1\]\nturn=[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\nplugin=workshop-music\n/.test(text);
}

/** Project the persisted synthetic instruction to display metadata only. */
export function officePluginDisplayPart(part: { id: string; text: string; synthetic?: boolean; ignored?: boolean }) {
  if (part.synthetic !== true || part.ignored) return null;
  const officePlugin = officePluginFromInstruction(part.text);
  const motionPlugin = part.text.startsWith("This user selected JuggleMotion for this message only. Call ");
  const marker = officePlugin ? { officePlugin } : motionPlugin ? { motionPlugin: true }
    : isDesignInstruction(part.text) ? { designPlugin: true }
    : isMusicInstruction(part.text) ? { musicPlugin: true } : null;
  if (!marker) return null;
  return {
    type: "text" as const,
    text: "",
    state: "done" as const,
    providerMetadata: { opencode: { partId: part.id, ...marker } },
  };
}

export function splitMessagePluginText(text: string) {
  const plugins: NonNullable<ReturnType<typeof parseCapabilityInstruction>>[] = [];
  const body = text.split(CAPABILITY_INSTRUCTION_RE).map(segment => {
    const plugin = parseCapabilityInstruction(segment);
    if (!plugin) return segment;
    // Music workshop labels come only from synthetic instructions, never pasted extension tokens.
    if (plugin.kind === "extension" && /^(?:JuggleMusic|workshop-music|音乐工坊)$/i.test(plugin.name)) return segment;
    plugins.push(plugin);
    return "";
  }).join("");
  return { plugins, body };
}

export function officePluginDisplayKind(parts: readonly { type: string; providerMetadata?: unknown }[]) {
  for (const part of parts) {
    if (part.type !== "text") continue;
    const marker = (part.providerMetadata as { opencode?: { officePlugin?: unknown } } | undefined)?.opencode?.officePlugin;
    const kind = officePluginKinds.find(kind => kind === marker);
    if (kind) return kind;
  }
}
