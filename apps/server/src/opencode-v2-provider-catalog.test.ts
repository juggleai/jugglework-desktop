import { expect, test } from "bun:test";
import { projectOpencodeV2ProviderCatalog } from "./opencode-v2-provider-catalog.js";

const directory = "/synthetic/workspace";
const envelope = (data: unknown[], dir = directory) => ({ location: { directory: dir }, data });
const provider = (id: string, activation = "enabled") => ({ id, activation });
const model = (providerID: string, modelID: string, enabled = true) => ({ providerID, modelID, enabled });
const scope = {
  directory,
  publicModels: new Map([
    ["fixture", new Set(["example/text", "second", "off", "missing"])],
    ["disabled", new Set(["example/text"])],
    ["not-ready", new Set(["example/text"])],
  ]),
};

test("publishes only host-approved active identities from the two v2.5.0 catalogs", () => {
  const secret = "synthetic-secret";
  const providers = {
    ...envelope([
      { ...provider("fixture"), settings: { apiKey: secret, baseURL: `http://127.0.0.1:1/${secret}` }, name: secret },
      provider(secret), provider("disabled", "disabled"), provider("not-ready", "future-state"),
    ]),
    token: secret,
    location: { directory, project: secret },
  };
  const models = envelope([
    model("fixture", "second"),
    { ...model("fixture", "example/text"), name: secret, options: { headers: { Authorization: secret } } },
    model("fixture", secret), model(secret, "example/text"), model("fixture", "off", false),
    model("disabled", "example/text"), model("not-ready", "example/text"),
  ]);
  expect(projectOpencodeV2ProviderCatalog(scope, providers, models)).toEqual({
    providers: [{ id: "fixture", modelIDs: ["example/text", "second"] }],
  });
});

test("rejects either mismatched directory and does not treat matching relative locations as scoped", () => {
  const providers = envelope([provider("fixture")]);
  const models = envelope([model("fixture", "second")]);
  const wrong = "/different/workspace";
  for (const read of [
    () => projectOpencodeV2ProviderCatalog(scope, envelope(providers.data, wrong), models),
    () => projectOpencodeV2ProviderCatalog(scope, providers, envelope(models.data, wrong)),
    () => projectOpencodeV2ProviderCatalog({ ...scope, directory: "." }, envelope(providers.data, "."), envelope(models.data, ".")),
  ]) expect(read).toThrow("Invalid OpenCode v2 provider catalog");
});

test("fails closed for malformed rows, ambiguous identities, or orphaned models without echoing raw values", () => {
  const providers = envelope([provider("fixture")]);
  const models = envelope([model("fixture", "second")]);
  for (const [providerResponse, modelResponse] of [
    [envelope([provider("fixture"), provider("fixture", "disabled")]), models],
    [providers, envelope([model("fixture", "second"), model("fixture", "second", false)])],
    [providers, envelope([model("unknown", "synthetic-secret")])],
    [providers, envelope([{ ...model("fixture", "second"), enabled: "synthetic-secret" }])],
    [envelope([{ id: "fixture", activation: { apiKey: "synthetic-secret" } }]), models],
    [{ all: providers.data }, models],
  ]) {
    try {
      projectOpencodeV2ProviderCatalog(scope, providerResponse, modelResponse);
      throw new Error("Expected the entire catalog to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Invalid OpenCode v2 provider catalog");
      expect((error as Error).cause).toBeUndefined();
    }
  }
});

test("an empty or unsettled catalog does not invent a default provider or model", () => {
  expect(projectOpencodeV2ProviderCatalog(scope, envelope([]), envelope([]))).toEqual({ providers: [] });
  expect(projectOpencodeV2ProviderCatalog(scope, envelope([provider("fixture")]), envelope([]))).toEqual({ providers: [] });
});
