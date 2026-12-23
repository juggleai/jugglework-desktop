import { officePluginFromInstruction, officePluginKinds } from "../surface/composer/office-plugin";
import { CAPABILITY_INSTRUCTION_RE, parseCapabilityInstruction } from "../surface/composer/capability-tags";

/** Project the persisted synthetic instruction to display metadata only. */
export function officePluginDisplayPart(part: { id: string; text: string; synthetic?: boolean; ignored?: boolean }) {
  if (part.synthetic !== true || part.ignored) return null;
  const officePlugin = officePluginFromInstruction(part.text);
  const motionPlugin = part.text.startsWith("This user selected JuggleMotion for this message only. Call ");
  if (!officePlugin && !motionPlugin) return null;
  return {
    type: "text" as const,
    text: "",
    state: "done" as const,
    providerMetadata: { opencode: { partId: part.id, ...(officePlugin ? { officePlugin } : { motionPlugin: true }) } },
  };
}

export function splitMessagePluginText(text: string) {
  const plugins: NonNullable<ReturnType<typeof parseCapabilityInstruction>>[] = [];
  const body = text.split(CAPABILITY_INSTRUCTION_RE).map(segment => {
    const plugin = parseCapabilityInstruction(segment);
    if (!plugin) return segment;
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
