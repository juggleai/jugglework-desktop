import { describe, expect, test } from "bun:test";
import {
  buildCloudImportedProvider,
  buildCloudProviderConfig,
  CLOUD_PROVIDER_METADATA_VERSION,
  buildRuntimeProviderPatch,
  cloudProviderEngineState,
  filterImportableCloudOrgProviders,
  gatewayMirrorEnvName,
  isCloudProviderOutOfSync,
  isManagedJWorkRouter,
  resolveCloudProviderCredentials,
  unappliedCloudProviderReloadKey,
  type CloudImportedProvider,
  type CloudProviderConnection,
} from "../src/index";

const provider: CloudProviderConnection = {
  id: "lpr_router",
  source: "juggle_router",
  providerId: "JuggleRouter",
  name: "JuggleRouter",
  providerConfig: {
    env: ["PRIMARY_KEY", "SECONDARY_KEY"],
    api: "https://gateway.example.test/v1",
  },
  enabled: true,
  models: [{ id: "model-a", name: "Model A", config: { reasoning: true } }],
  updatedAt: "2026-09-22T00:00:00Z",
  apiKeys: { SECONDARY_KEY: "secondary", PRIMARY_KEY: "primary" },
};

describe("shared cloud provider transformations", () => {
  test("projects 3D capabilities without advertising text output to OpenCode", () => {
    const protocol = "tencent-tokenhub-3d";
    const source = { ...provider, models: [
      { id: "mesh", name: "Mesh", config: { threeDGeneration: { protocol, imageTo3D: true } } },
      { id: "catalog", name: "Catalog" },
      { id: "chat", name: "Chat" },
    ] };
    const catalog = { JuggleRouter: {
      mesh: { threeDGeneration: { protocol, textTo3D: true }, modalities: { output: ["text"] } },
      catalog: { threeDGeneration: { protocol, textTo3D: true, imageTo3D: true } },
    } };
    expect(buildRuntimeProviderPatch(source, source.id, null, catalog)).toMatchObject({ lpr_router: { models: {
      mesh: { threeDGeneration: { protocol, imageTo3D: true }, modalities: { input: ["image"], output: [] } },
      catalog: { threeDGeneration: { protocol, textTo3D: true, imageTo3D: true }, modalities: { input: ["text", "image"], output: [] } },
    } } });
    expect(buildCloudProviderConfig(source, catalog).models?.chat).toEqual({ id: "chat", name: "Chat" });
    expect(isCloudProviderOutOfSync(source, { ...buildCloudImportedProvider(source), metadataVersion: 11 })).toBe(true);
  });

  test("requires serving-model billing support for managed imports, including old servers", () => {
    const model = (managed: boolean, billing?: unknown, catalogBilling?: unknown) =>
      buildCloudProviderConfig({ ...provider, managed, models: [{ id: "media", name: "Media", config: {
        imageGeneration: { textToImage: true }, ...(billing === undefined ? {} : { managedMediaBilling: billing }),
      } }] }, { JuggleRouter: { media: { managedMediaBilling: catalogBilling } } }).models?.media;
    const affirmative = { version: 1, supported: true, required: false };
    expect(model(true, affirmative)?.managedMediaBilling).toEqual({ version: 1, supported: true, required: true });
    expect(model(true, undefined, affirmative)?.managedMediaBilling).toEqual({ version: 1, supported: false, required: true, reason: "managed_media_billing_unavailable" });
    expect(model(true, { version: 1, supported: false, reason: "managed_media_backend_unavailable" })?.managedMediaBilling).toMatchObject({ supported: false, reason: "managed_media_backend_unavailable" });
    for (const billing of [{ version: 2, supported: true }, { version: 1, supported: "true" }, null]) {
      expect(model(true, billing)?.managedMediaBilling).toMatchObject({ required: true, supported: false });
    }
    expect(model(false, affirmative)?.managedMediaBilling).toBeUndefined();
    expect(model(false, { required: true, version: 1, supported: false })?.managedMediaBilling).toBeUndefined();
    const rawProvider = { ...provider, managed: true, providerConfig: { models: { media: { managedMediaBilling: affirmative } } }, models: [{ id: "media", name: "Media" }] };
    expect(buildCloudProviderConfig(rawProvider).models?.media.managedMediaBilling).toMatchObject({ required: true, supported: false });
  });

  test("distinguishes managed JWorkRouter from ordinary JuggleRouter", () => {
    expect(isManagedJWorkRouter({ source: "juggle_router", managedKind: "juggle_router" })).toBe(true);
    expect(isManagedJWorkRouter({ source: "juggle_router", managedIdentity: "jwork_router" })).toBe(true);
    expect(isManagedJWorkRouter({ source: "juggle_router", managedKind: "juggle_router", managedIdentity: null })).toBe(false);
    expect(isManagedJWorkRouter({ source: "models_dev", managedIdentity: null })).toBe(false);
  });
  test("resolves ordered credentials and gateway environment names", () => {
    expect(resolveCloudProviderCredentials(provider)).toEqual({
      envEntries: [
        { key: "PRIMARY_KEY", value: "primary" },
        { key: "SECONDARY_KEY", value: "secondary" },
      ],
      primaryApiKey: "primary",
    });
    const owner = { workspaceId: "ws", organizationId: "org", cloudProviderId: "lpr-router.1" };
    expect(gatewayMirrorEnvName(owner)).toMatch(/^MCP_GATEWAY_KEY_V2_/);
    expect(gatewayMirrorEnvName({ ...owner, cloudProviderId: "lpr.router.1" })).not.toBe(gatewayMirrorEnvName(owner));
    expect(gatewayMirrorEnvName({ ...owner, cloudProviderId: "" })).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
  });

  test("builds a runtime patch and compatible import baseline", () => {
    const mirror = { workspaceId: "ws", organizationId: "org_current", cloudProviderId: provider.id, key: "MCP_GATEWAY_KEY_V2_owner" };
    const baseline = buildCloudImportedProvider(provider, 123, "org_current", mirror);
    expect(buildRuntimeProviderPatch(provider, provider.id, "lpr_previous")).toEqual({
      lpr_previous: null,
      lpr_router: {
        id: "JuggleRouter",
        name: "JuggleRouter",
        env: ["PRIMARY_KEY", "SECONDARY_KEY"],
        api: "https://gateway.example.test/v1",
        models: {
          "model-a": { id: "model-a", name: "Model A", reasoning: true },
        },
      },
    });
    expect(isCloudProviderOutOfSync(provider, baseline)).toBe(false);
    expect(baseline).toMatchObject({ metadataVersion: CLOUD_PROVIDER_METADATA_VERSION, organizationId: "org_current", gatewayMirror: mirror });
    expect(isCloudProviderOutOfSync(provider, baseline, "org_current")).toBe(false);
    expect(isCloudProviderOutOfSync(provider, baseline, "org_other")).toBe(true);
    expect(isCloudProviderOutOfSync(provider, { ...baseline, metadataVersion: 10 }, "org_current")).toBe(true);
  });

  test("filters disabled and built-in hosted providers", () => {
    expect(filterImportableCloudOrgProviders([
      { ...provider, id: "disabled", enabled: false },
      { ...provider, id: "hosted", source: "jugglework" },
      provider,
    ])).toEqual([provider]);
  });

  test("requires a shared owned mirror when the effective provider uses the reserved gateway alias", () => {
    const gateway = { ...provider, providerConfig: { ...provider.providerConfig, env: ["JUGGLEWORK_GATEWAY_KEY_LPR_ROUTER"] } };
    const withoutMirror = buildCloudImportedProvider(gateway, 1, "org");
    expect(isCloudProviderOutOfSync(gateway, withoutMirror, "org")).toBe(true);
    const shared = { organizationId: "org", cloudProviderId: gateway.id };
    const mirror = { ...shared, key: gatewayMirrorEnvName(shared) };
    expect(isCloudProviderOutOfSync(gateway, buildCloudImportedProvider(gateway, 1, "org", mirror), "org")).toBe(false);
    // A workspace-scoped record from an older build is migrated by one re-import.
    const legacy = { workspaceId: "ws", ...shared };
    const legacyMirror = { ...legacy, key: gatewayMirrorEnvName(legacy) };
    expect(isCloudProviderOutOfSync(gateway, buildCloudImportedProvider(gateway, 1, "org", legacyMirror), "org")).toBe(true);
  });
});

describe("model-level engine applied check", () => {
  const imported = (providerId: string, modelIds: string[]): CloudImportedProvider => ({
    ...buildCloudImportedProvider({ ...provider, id: providerId }, 1, "org"),
    modelIds,
  });
  const engine = (id: string, models: string[]) => ({
    id,
    models: Object.fromEntries(models.map((model) => [model, { id: model }])),
  });

  test("classifies provider and model gaps", () => {
    expect(cloudProviderEngineState(imported("lpr_a", ["m1"]), undefined).state).toBe("provider_missing");
    expect(cloudProviderEngineState(imported("lpr_a", ["m1", "m2"]), engine("lpr_a", ["m1"])))
      .toEqual({ state: "models_missing", missingModelIds: ["m2"] });
    expect(cloudProviderEngineState(imported("lpr_a", ["m1"]), engine("lpr_a", ["m1"])).state).toBe("applied");
  });

  test("extra engine-side models never count as unapplied", () => {
    expect(cloudProviderEngineState(imported("lpr_a", ["m1"]), engine("lpr_a", ["m1", "extra"])).state)
      .toBe("applied");
    expect(unappliedCloudProviderReloadKey({
      workspaceId: "ws",
      imported: { lpr_a: imported("lpr_a", ["m1"]) },
      engineProviders: [engine("lpr_a", ["m1", "extra"])],
    })).toBeNull();
  });

  test("keys on workspace plus a stable difference signature", () => {
    const input = {
      workspaceId: "ws_1",
      imported: { lpr_b: imported("lpr_b", ["m2", "m1"]), lpr_a: imported("lpr_a", ["m1"]) },
      engineProviders: [engine("lpr_b", ["m1"]), engine("anthropic", [])],
    };
    expect(unappliedCloudProviderReloadKey(input)).toBe("ws_1::lpr_a,lpr_b[m2]");
    expect(unappliedCloudProviderReloadKey({ ...input, workspaceId: "ws_2" })).toBe("ws_2::lpr_a,lpr_b[m2]");
    // A different gap (model edit published another model) yields another key.
    expect(unappliedCloudProviderReloadKey({
      ...input,
      imported: { ...input.imported, lpr_b: imported("lpr_b", ["m1", "m3"]) },
    })).toBe("ws_1::lpr_a,lpr_b[m3]");
  });

  test("returns null without imports", () => {
    expect(unappliedCloudProviderReloadKey({ workspaceId: "ws", imported: {}, engineProviders: [] })).toBeNull();
  });
});
