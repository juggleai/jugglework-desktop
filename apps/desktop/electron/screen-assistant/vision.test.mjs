import assert from "node:assert/strict";
import { test } from "node:test";
import { createScreenGuide, localStep } from "./controller.mjs";
import { visualStep } from "./vision.mjs";

const elements = [
  { role: "AXButton", ref: "e1", label: "导出报表", visual: "下载" },
  { role: "VisionText", ref: "v1", label: "海风项目" },
];
const scene = { snapshot: "sample", ax: "available", revision: 1, elements };

test("AX, OCR aliases and pixel labels resolve to existing references only", () => {
  for (const [name, ref] of [
    ["导出报表", "e1"],
    ["下载", "e1"],
    ["海风项目", "v1"],
  ]) {
    assert.equal(localStep(name + "在哪", {}, scene).ref, ref);
  }
  assert.deepEqual(visualStep('{"kind":"point","value":"v1"}', elements), { kind: "point", ref: "v1" });
  for (const kind of ["execute", "click", "fill", "confirm"]) {
    assert.throws(() => visualStep(JSON.stringify({ kind, value: "e1" }), elements));
  }
  assert.throws(() => visualStep('{"kind":"point","value":"v2"}', elements));
  assert.throws(() => visualStep('{"kind":"point","value":"e1","x":77}', elements));
});
async function setup(t, overrides = {}) {
  const events = [];
  let watching = false;
  const probe = {
    ready: Promise.resolve({
      version: 2,
      operations: true,
      permissions: { accessibility: true, screenRecording: true },
    }),
    windows: async () => ({ windows: [{ id: "w", name: "计算器" }] }),
    select: async () => ({ token: "T", operationApp: "calculator" }),
    startVision: async () => {
      watching = true;
      events.push("start");
    },
    stopVision: async () => {
      watching = false;
      events.push("stop");
    },
    visionStatus: async () => ({ ready: true, revision: 1, controls: 1, matched: 1, texts: 2 }),
    clear: async () => {},
    close() {},
    scan: async () => (watching ? scene : { snapshot: "ax", ax: "available", elements: elements.slice(0, 1) }),
    visionImage: async () => {
      events.push("image");
      return { jpeg: "private-frame" };
    },
    checkVision: async () => events.push("check"),
    mark: async (_, id, ref) => {
      events.push("mark:" + ref);
      return { shown: true };
    },
    ...overrides.probe,
  };
  const guide = createScreenGuide({
    binary: () => "",
    publish() {},
    voice: overrides.voice ?? (() => {}),
    trial: overrides.trial,
    launch: () => probe,
    vision: overrides.vision ?? (async () => ({ kind: "point", ref: "v1" })),
  });
  t.after(() => guide.close());
  guide.configure({ operations: true, voiceEnabled: Boolean(overrides.voice) });
  const send = (type, args = {}) => guide.command({ type, ...args });
  await send("open");
  await send("select", { id: "w" });
  return { guide, events, send, ask: () => send("ask", { text: "标记橙色卡片" }) };
}

test(
  "same spoken question uses a new calculator frame and retires the old answer",
  { timeout: 5000 },
  async (t) => {
    let revision = 1;
    let id;
    const verified = [];
    const updated = Promise.withResolvers();
    const { guide, send } = await setup(t, {
      voice(event) {
        if (event.kind === "start") id = event.id;
      },
      trial: {
        configured: async () => false,
        report(patch) {
          if (patch.result === "answer") verified.push(patch.verifiedFrame);
          if (patch.revision === 2) updated.resolve();
        },
      },
      probe: {
        visionStatus: async () => ({ ready: true, revision }),
        scan: async () => ({ ...scene, revision, snapshot: String(revision) }),
        visionImage: async (_, snapshot) => ({ jpeg: "sample-" + snapshot }),
        checkVision: async (_, snapshot) => assert.equal(snapshot, String(revision)),
      },
      vision: async (text, frame) => {
        assert.equal(text, "计算器现在显示的数字是多少？");
        return { kind: "answer", text: frame.jpeg === "sample-1" ? "42" : "428" };
      },
    });
    const speak = async () => {
      await send("down");
      await guide.voiceResult({ id, kind: "recording" });
      await send("up");
      await guide.voiceResult({ id, kind: "final", text: "计算器现在显示的数字是多少？" });
    };
    await send("vision");
    await speak();
    assert.equal(guide.state().message, "视觉模型 · 42");
    revision = 2;
    await updated.promise;
    assert.match(guide.state().message, /画面已更新/);
    assert.equal(guide.state().heard, undefined);
    await speak();
    assert.equal(guide.state().message, "视觉模型 · 428");
    assert.deepEqual(verified, [1, 2]);
  },
);

test(
  "a calculator frame changing during inference cannot publish the outdated number",
  { timeout: 5000 },
  async (t) => {
    let revision = 1;
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const { guide, send } = await setup(t, {
      probe: {
        scan: async () => ({ ...scene, snapshot: String(revision) }),
        checkVision: async (_, snapshot) => {
          if (String(revision) !== snapshot) throw Error("stale_snapshot");
        },
      },
      vision: async () => {
        started.resolve();
        return pending.promise;
      },
    });
    await send("vision");
    const task = send("ask", { text: "计算器现在显示的数字是多少？" });
    await started.promise;
    revision++;
    pending.resolve({ kind: "answer", text: "42" });
    await task;
    assert.match(guide.state().message, /已丢弃/);
    assert.doesNotMatch(guide.state().message, /42/);
  },
);

test("explicit opt in, AX fast path, image isolation and automatic stop before operation mode", async (t) => {
  const { guide, events, send, ask } = await setup(t);
  await ask();
  assert.deepEqual(events, []);
  await send("vision");
  await send("ask", { text: "导出报表在哪" });
  assert.deepEqual(events, ["start", "check", "mark:e1"]);
  await ask();
  assert.deepEqual(events.slice(-3), ["image", "check", "mark:v1"]);
  assert.doesNotMatch(JSON.stringify(guide.state()), /private-frame|jpeg|box/);
  await send("mode", { mode: "operate" });
  assert.equal(events.at(-1), "stop");
  assert.equal(guide.state().vision, undefined);
  await send("vision");
  assert.equal(events.at(-1), "stop");
});
test("late model reply after stop cannot mark or persist", async (t) => {
  const deferred = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { guide, events, send, ask } = await setup(t, {
    vision: async (_, __, signal) => {
      started.resolve(signal);
      return deferred.promise;
    },
  });
  await send("vision");
  const task = ask();
  const signal = await started.promise;
  await send("stop");
  deferred.resolve({ kind: "point", ref: "v1" });
  await task;
  assert.ok(signal.aborted);
  assert.deepEqual(events, ["start", "image", "stop"]);
  assert.equal(guide.state().message, "已停止");
});
test("reject stale results and missing screen permission, no fallback capture", async (t) => {
  const stale = await setup(t, {
    probe: {
      checkVision: async () => {
        throw Error("stale_snapshot");
      },
    },
  });
  await stale.send("vision");
  await stale.ask();
  assert.match(stale.guide.state().message, /已丢弃/);
  assert.deepEqual(stale.events, ["start", "image"]);
  const denied = await setup(t, {
    probe: {
      startVision: async () => {
        throw Error("vision_permission");
      },
    },
  });
  await denied.send("vision");
  assert.match(denied.guide.state().message, /录制/);
  assert.equal(denied.guide.state().vision, undefined);
  assert.deepEqual(denied.events, ["stop"]);
});
