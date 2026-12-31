import { test, expect } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevV2Cloud } from "../electron/dev-v2-cloud.mjs";
import { bindDevV2Window } from "../electron/dev-v2-window.mjs";
import { exposeV2MainWindowBridge } from "../electron/v2-main-window-preload.mjs";
import type { MainWindowSessionIpc } from "../../app/src/app/lib/main-window-bridge";

const bin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
test.skipIf(!bin || process.platform !== "darwin" || process.arch !== "arm64")("ordinary preload: fresh account → approved model → real v2 session → scope fence and logout", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "dev-v2-window-"));
  const profile = { root, stateRoot: join(root, "state"), bun: await realpath(process.execPath), bin: bin! };
  const target = { organizationId: "org_dev", providerRowId: "lpr_dev", modelId: "test-model" };
  const alternate = { ...target, modelId: "alternate" };
  const usedModels: string[] = [];
  const api = "https://t-work.jugglework.cn/jwork/api";
  const gateway = `${api}/gateway/v1/${target.providerRowId}`;
  const exchange = `${api}/v1/auth/desktop-handoff/exchange`;
  let orgChecks = 0, modelCalls = 0;
  const cloud = createDevV2Cloud({ profile, fetchImpl: async (url, init) => {
    if (url === `${api}/v1/me/orgs`) {
      orgChecks++;
      return Response.json({ activeOrgId: target.organizationId, orgs: [{ id: target.organizationId }] });
    }
    if (url === `${api}/v1/llm-providers/lpr_dev/connect`) return Response.json({ llmProvider: {
      id: target.providerRowId, enabled: true, apiKey: `jwgw_${"x".repeat(43)}`, apiKeys: null, models: [{ id: target.modelId }, { id: alternate.modelId }],
      providerConfig: { npm: "@ai-sdk/openai-compatible", api: gateway, options: { baseURL: gateway } },
    } });
    if (url !== `${gateway}/chat/completions` || init?.method !== "POST") throw new Error("Unexpected endpoint");
    modelCalls++;
    usedModels.push(JSON.parse(String(init.body)).model);
    const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-dev", model: usedModels.at(-1),
      object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(frame({ role: "assistant", content: `answer-${modelCalls}` }, null) + frame({}, "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const rendererUrl = "http://127.0.0.1:53456";
  const ipc = new EventEmitter();
  const handlers = new Map();
  const frame = { url: rendererUrl + "/#/signin", send: (name: string) => ipc.emit(name) };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  const event = { sender, senderFrame: frame, returnValue: false };
  const host = bindDevV2Window({ cloud, profile, webContents: sender, rendererUrl, ipcMain: Object.assign(ipc, {
    handle: (name: string, fn: Function) => handlers.set(name, fn), removeHandler: (name: string) => handlers.delete(name),
  }) });
  let bridge!: MainWindowSessionIpc;
  try {
    exposeV2MainWindowBridge({ development: true, contextBridge: { exposeInMainWorld: (_key: string, value: MainWindowSessionIpc) => { bridge = value; } },
      ipcRenderer: Object.assign(ipc, { sendSync(name: string) { ipc.emit(name, event); return event.returnValue; },
        invoke: (name: string, ...args: unknown[]) => handlers.get(name)(event, ...args) }) });
    const grant = () => host.observe(event, exchange, "POST")!;
    const response = { status: 200, redirected: false, url: exchange };
    const body = new TextEncoder().encode(JSON.stringify({ user: { id: "user_one" }, token: `jws_${"v".repeat(43)}` }));
    const late = grant();
    await bridge.signOut!();
    late(response, body);
    await expect(bridge.activate!(target)).rejects.toThrow();
    grant()(response, body);
    await bridge.fence!();
    frame.url = rendererUrl + "/#/workspace/v2-main-window/session";
    await bridge.activate!(target);
    const created = await bridge.invoke("createSession", ["Test task"]);
    const sessionId = (created.body as { item: { id: string } }).item.id;
    for (let i = 1; i <= 3; i++) {
      if (i === 2) await bridge.activate!(alternate);
      if (i === 3) {
        await bridge.signOut!();
        grant()(response, new TextEncoder().encode(JSON.stringify({user: {id:"user_one"}, token: `jws_${"k".repeat(43)}`})));
        expect(await bridge.preferredModel!(target.organizationId)).toEqual({ providerID: alternate.providerRowId, modelID: alternate.modelId });
        await bridge.activate!(target);
        const recovered = JSON.stringify((await bridge.invoke("getSessionSnapshot", [sessionId])).body);
        expect(recovered).toContain("answer-1");
        expect(recovered).toContain("answer-2");
        expect(modelCalls).toBe(2);
      }
      const start = await bridge.invoke("startSessionRun", [sessionId, crypto.randomUUID(), `question-${i}`]);
      expect(start.status).toBe(202);
      const limit = Date.now() + 8_000;
      let transcript = "";
      do {
        transcript = JSON.stringify((await bridge.invoke("getSessionSnapshot", [sessionId])).body);
        if (transcript.includes(`answer-${i}`) && transcript.includes('"type":"idle"')) break;
        await Bun.sleep(50);
      } while (Date.now() < limit);
      expect(transcript).toContain(`answer-${i}`);
    }
    expect([orgChecks, modelCalls]).toEqual([6, 3]);
    expect(usedModels).toEqual([target.modelId, alternate.modelId, target.modelId]);
    let revoked = 0;
    bridge.onRevoked(() => revoked++);
    await bridge.fence!();
    expect(revoked).toBe(1);
    await expect(bridge.invoke("listSessions", [])).rejects.toThrow();
    await bridge.signOut!();
    await expect(bridge.activate!(target)).rejects.toThrow();
  } finally {
    try { await host.close(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}, 120_000);
