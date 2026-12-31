/** @jsxImportSource react */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { t } from "../src/i18n";
import { getHyperFramesSessionBridge, resolveHyperFramesSessionScope, useHyperFramesCanaryReady, type HyperFramesProof, type HyperFramesSessionBridge } from "../src/react-app/domains/session/panel/hyperframes-session-bridge";
import { SessionHyperFramesPanel } from "../src/react-app/domains/session/panel/session-hyperframes-panel";
import { ToolsLauncher } from "../src/react-app/domains/session/panel/tools-launcher";

const scope = { workspaceId: "local-workspace", sessionId: "ses_current" };
const scopeInput = { workspace: { id: scope.workspaceId, workspaceType: "local" }, runtimeWorkspaceId: scope.workspaceId,
  sessionId: scope.sessionId, workspaceSessions: [{ id: scope.sessionId }] };
const proof = (proofId: string): HyperFramesProof => ({ projectId: "project", revision: 3, proofId,
  sha256: "a".repeat(64), previewUrl: `jugglework-hyperframes-canary://preview/${proofId}.mp4` });
const readiness = { ...scope, ready: true, mode: "local-packaged-canary" } as const;
const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previous: boolean | undefined;
let view: ReactTestRenderer | undefined;
beforeEach(() => { previous = env.IS_REACT_ACT_ENVIRONMENT; env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; env.IS_REACT_ACT_ENVIRONMENT = previous; });

function button(key: Parameters<typeof t>[0]) {
  return view!.root.findAllByType("button").find(node => node.props.children === t(key));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("local-test shortcut needs a real session and current, matching host readiness", async () => {
  expect(resolveHyperFramesSessionScope(scopeInput)).toEqual(scope);
  for (const bad of [{ sessionId: "draft" }, { sessionId: null }, { workspace: undefined },
    { runtimeWorkspaceId: "different" }, { isRemoteWorkspace: true }, { embedded: true }]) {
    expect(resolveHyperFramesSessionScope({ ...scopeInput, ...bad })).toBeNull();
  }
  expect(getHyperFramesSessionBridge()).toBeNull();
  const probes = [deferred<typeof readiness>(), deferred<typeof readiness>(), deferred<typeof readiness>()];
  let calls = 0;
  const bridge: HyperFramesSessionBridge = {
    hyperframesCanaryReadiness: () => probes[calls++].promise,
    hyperframesSession: () => { throw new Error("Launcher must not restore without a click"); },
  };
  function Launcher({ sessionId }: { sessionId: string }) {
    const { readiness: ready } = useHyperFramesCanaryReady(bridge, { ...scope, sessionId });
    return <ToolsLauncher onExtensions={() => {}} onHyperFrames={ready?.hasProject ? () => {} : undefined} />;
  }
  const hasShortcut = () => view!.root.findAllByType("span").some(span => span.props.children === t("session.hyperframes_preview"));
  await act(async () => { view = create(<Launcher sessionId={scope.sessionId} />); });
  expect(hasShortcut()).toBe(false);
  await act(async () => view!.update(<Launcher sessionId="ses_other" />));
  await act(async () => { probes[0].resolve(readiness); probes[1].resolve(readiness); });
  expect(hasShortcut()).toBe(false);
  await act(async () => view!.update(<Launcher sessionId={scope.sessionId} />));
  expect(hasShortcut()).toBe(false);
  await act(async () => probes[2].resolve(readiness));
  expect(hasShortcut()).toBe(true);
});

test("dev preview remains hidden until the host reports a HyperFrames project", async () => {
  let projectType: "hyperframes" | null = null;
  const bridge: HyperFramesSessionBridge = {
    hyperframesCanaryReadiness: async () => ({ ...scope, ready: true, mode: "local-dev-canary", projectType }),
    hyperframesSession: () => { throw new Error("Readiness must not create a project"); },
  };
  function Launcher() {
    const { readiness, refresh } = useHyperFramesCanaryReady(bridge, scope);
    return <><button onClick={refresh}>{readiness?.canCreate ? "available" : "unavailable"}</button>
      <ToolsLauncher onExtensions={() => {}} onHyperFrames={readiness?.hasProject ? () => {} : undefined} /></>;
  }
  await act(async () => { view = create(<Launcher />); });
  expect(view!.root.findAllByType("span").some(span => span.props.children === t("session.hyperframes_preview"))).toBe(false);
  projectType = "hyperframes";
  await act(async () => view!.root.findAllByType("button").find(button => button.props.children === "available")!.props.onClick());
  expect(view!.root.findAllByType("span").some(span => span.props.children === t("session.hyperframes_preview"))).toBe(true);
});

test("restores on tab return, ignores abandoned results, and saves the original MP4 proof once", async () => {
  const old = deferred<HyperFramesProof>();
  const saved = deferred<{ saved: boolean; sha256: string }>();
  const current = proof("current-proof");
  const requests: unknown[] = [];
  let restores = 0;
  const bridge = { hyperframesCanaryReadiness: async () => readiness, hyperframesSession: (args: { action: string }) => {
    requests.push(args);
    if (args.action === "save") return saved.promise;
    return ++restores === 1 ? old.promise : Promise.resolve(current);
  } } as HyperFramesSessionBridge;
  const panel = <SessionHyperFramesPanel {...scope} bridge={bridge} />;
  await act(async () => { view = create(panel); });
  await act(async () => view!.update(<div>Other tab</div>));
  await act(async () => view!.update(panel));
  expect(requests).toEqual([{ ...scope, action: "restore" }]);
  expect(view!.root.findAllByType("video")).toHaveLength(0);
  await act(async () => old.resolve(proof("abandoned-proof")));
  expect(view!.root.findByType("source").props).toMatchObject({ src: current.previewUrl, type: "video/mp4" });
  expect(view!.root.findAllByType("iframe")).toHaveLength(0);
  const saveButton = () => button("session.hyperframes_save")!;
  expect(saveButton().props.disabled).toBe(true);
  await act(async () => view!.root.findByType("video").props.onCanPlayThrough());
  expect(saveButton().props.disabled).toBe(false);
  await act(async () => {
    const click = saveButton().props.onClick;
    click({ defaultPrevented: false });
    click({ defaultPrevented: false });
  });
  expect(requests).toEqual([{ ...scope, action: "restore" }, { ...scope, action: "restore" },
    { ...scope, action: "save", proofId: current.proofId, sha256: current.sha256 }]);
  await act(async () => saved.resolve({ saved: true, sha256: current.sha256 }));
  expect(view!.root.findByProps({ role: "status" }).props.children).toBe(t("session.hyperframes_saved"));
});

test("never mounts an HTML or unmatched proof URL and allows a fresh restore", async () => {
  let tries = 0;
  const cases = [{ ...proof("original"), previewUrl: "data:text/html,<script>alert(1)</script>" },
    { ...proof("original"), previewUrl: proof("different").previewUrl }, proof("fresh")];
  const bridge = { hyperframesCanaryReadiness: async () => readiness,
    hyperframesSession: async () => cases[tries++] } as HyperFramesSessionBridge;
  await act(async () => { view = create(<SessionHyperFramesPanel {...scope} bridge={bridge} />); });
  for (let i = 0; i < 2; i++) {
    expect(view!.root.findAllByType("video")).toHaveLength(0);
    expect(view!.root.findAllByType("iframe")).toHaveLength(0);
    expect(button("session.hyperframes_save")).toBeUndefined();
    expect(view!.root.findByProps({ role: "alert" }).props.children).toBe(t("session.hyperframes_restore_failed"));
    await act(async () => button("session.hyperframes_restore")!.props.onClick({ defaultPrevented: false }));
  }
  expect(view!.root.findByType("source").props.src).toBe(proof("fresh").previewUrl);
});

test("a save completing after a scope change cannot mark the new preview as saved", async () => {
  const saved = deferred<{ saved: boolean }>();
  const requests: unknown[] = [];
  const bridge = { hyperframesCanaryReadiness: async () => readiness,
    hyperframesSession: (args: { action: string; sessionId: string }) => {
      requests.push(args);
      return args.action === "save" ? saved.promise : Promise.resolve(proof(args.sessionId.replaceAll("_", "-")));
    } } as HyperFramesSessionBridge;
  await act(async () => { view = create(<SessionHyperFramesPanel {...scope} bridge={bridge} />); });
  await act(async () => view!.root.findByType("video").props.onCanPlayThrough());
  await act(async () => button("session.hyperframes_save")!.props.onClick({ defaultPrevented: false }));
  await act(async () => view!.update(<SessionHyperFramesPanel {...scope} sessionId="ses_other" bridge={bridge} />));
  expect(view!.root.findAllByType("video")).toHaveLength(0);
  expect(requests).toHaveLength(2);
  await act(async () => saved.resolve({ saved: true }));
  expect(requests[2]).toEqual({ ...scope, sessionId: "ses_other", action: "restore" });
  expect(view!.root.findByType("source").props.src).toBe(proof("ses-other").previewUrl);
  expect(view!.root.findAllByProps({ role: "status" })).toHaveLength(0);
});
