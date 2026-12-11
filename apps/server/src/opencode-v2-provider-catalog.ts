import { isAbsolute } from "node:path";
import { z } from "zod";

// The v2.5.0 isolation probe observed separate /api/provider and /api/model
// envelopes and an expanded apiKey in provider.settings. Never forward either
// envelope, even from an authenticated engine.
const id = z.string().min(1).max(256);
const location = z.object({ directory: z.string() });
const providerCatalog = z.object({
  location,
  data: z.array(z.object({ id, activation: z.string().min(1).max(64) })).max(256),
});
const modelCatalog = z.object({
  location,
  data: z.array(z.object({ providerID: id, modelID: id, enabled: z.boolean() })).max(20_000),
});

export type OpencodeV2ProviderCatalog = {
  providers: { id: string; modelIDs: string[] }[];
};

function invalidCatalog(): never {
  // Validation errors can contain values from the raw engine response.
  throw new Error("Invalid OpenCode v2 provider catalog");
}

/** Minimal model-picker projection. The host supplies already-public IDs from
 * this workspace's candidate setup, not from the responses or the renderer.
 * Both decoded responses must be from the same verified candidate lease and
 * authorized workspace. A matching directory is a consistency check, not auth.
 */
export function projectOpencodeV2ProviderCatalog(
  scope: { directory: string; publicModels: ReadonlyMap<string, ReadonlySet<string>> },
  providerResponse: unknown,
  modelResponse: unknown,
): OpencodeV2ProviderCatalog {
  const providers = providerCatalog.safeParse(providerResponse);
  const models = modelCatalog.safeParse(modelResponse);
  if (!providers.success || !models.success || !isAbsolute(scope.directory)
    || providers.data.location.directory !== scope.directory || models.data.location.directory !== scope.directory) {
    return invalidCatalog();
  }

  const observed = new Map<string, { enabled: boolean; models: Map<string, boolean> }>();
  for (const provider of providers.data.data) {
    if (observed.has(provider.id)) return invalidCatalog();
    observed.set(provider.id, { enabled: provider.activation === "enabled", models: new Map() });
  }
  for (const model of models.data.data) {
    const provider = observed.get(model.providerID);
    if (!provider || provider.models.has(model.modelID)) return invalidCatalog();
    provider.models.set(model.modelID, model.enabled);
  }

  const result: OpencodeV2ProviderCatalog = { providers: [] };
  for (const [providerID, publicModelIDs] of scope.publicModels) {
    const provider = observed.get(providerID);
    if (!provider?.enabled) continue;
    const modelIDs = [...publicModelIDs].filter((id) => provider.models.get(id) === true);
    if (modelIDs.length) result.providers.push({ id: providerID, modelIDs });
  }
  return result;
}
