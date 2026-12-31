import { expect, test } from "bun:test";
import { JuggleWorkExtensionsPreview } from "./jugglework-extensions-preview.js";

test("motion tools bind each request to the local project and never retry stale edits", async () => {
  const workspace = { id: "ws_current", path: "/clip", workspaceType: "local", projectType: "motion", motionProjectId: "p" };
  let items = [workspace, { ...workspace, id: "other", path: "/other" }];
  const calls: unknown[] = [];
  const version = { projectId: "p", revision: 2 };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.headers.get("authorization") !== "Bearer fixture") return new Response(null, { status: 401 });
    const path = new URL(req.url).pathname;
    if (path === "/workspaces") return Response.json({ items });
    const body = req.method === "POST" ? await req.json() : null;
    calls.push([req.method, path, body]);
    if (body?.revision === 1) return Response.json({ code: "stale" }, { status: 409 });
    return Response.json({ id: "p", revision: body ? body.revision + 1 : 2 });
  } });
  const previous = { JUGGLEWORK_SERVER_URL: process.env.JUGGLEWORK_SERVER_URL, JUGGLEWORK_SERVER_TOKEN: process.env.JUGGLEWORK_SERVER_TOKEN };
  try {
    process.env.JUGGLEWORK_SERVER_URL = `http://127.0.0.1:${server.port}`;
    process.env.JUGGLEWORK_SERVER_TOKEN = "fixture";
    const { tool } = await JuggleWorkExtensionsPreview({ directory: "/clip/" });
    const read = tool.jugglework_motion_read.execute;
    const edit = tool.jugglework_motion_edit_scene.execute;
    const undo = tool.jugglework_motion_undo.execute;
    const scene = { ...version, sceneId: "s2", title: "开场", frames: 72 };
    expect(JSON.parse(await read({}, {})).revision).toBe(2);
    expect(JSON.parse(await edit(scene, { directory: "/clip" })).revision).toBe(3);
    expect(JSON.parse(await undo({ ...version, revision: 3 }, {})).revision).toBe(4);
    await expect(edit({ ...scene, revision: 1 }, {})).rejects.toThrow("stale");
    const assets = { ...version, sceneId: "s2", media: "assets/图 1.jpg", animation: "rise", transition: "fade",
      audio: "assets/音乐 1.mp3", volume: 0 };
    const clear = { ...version, sceneId: "s2", media: null, audio: null };
    await edit(assets, {});
    await edit(clear, {});
    const position = { ...version, sceneId: "s2", titleX: 0, titleY: 0.75 };
    const move = { ...version, sceneId: "s2", moveTo: 0 };
    await edit(position, {});
    await edit(move, {});
    const target = { ...version, sceneId: "s2" };
    const logo = { id: "brand", path: "assets/品牌.jpg", kind: "logo", x: 0.5, y: 0, width: 0.12, opacity: 1, aboveText: false };
    const commands = [
      { ...target, images: [logo] }, { ...target, images: [] },
      { ...target, aspectRatio: "9:16" }, { ...target, resolution: 1080 },
      { ...scene, aspectRatio: "1:1", resolution: 720 },
      ...["insert", "duplicate", "delete"].map(operation => ({ ...target, operation })),
      { ...target, operation: "split", atFrame: 12 },
      { ...target, titleFont: "mono", titleSize: 40, titleColor: "#FF0000",
        layers: [{ id: "t", text: "字幕", x: 0, y: 1, font: "sans", size: 14, color: "#ababab" }] },
    ];
    for (const command of commands) await edit(command, {});
    for (const fields of [{ operation: "split" }, { operation: "insert", title: "x" }, { atFrame: 3 },
      { images: [logo, logo] }, { images: [{ ...logo, path: "assets/a.mp4" }] }, { operation: "insert", images: [] },
      { aspectRatio: "4:3" }, { resolution: "720" }, { resolution: 2160 }, { operation: "insert", resolution: 1080 },
      { operation: "delete", atFrame: 1 }, { titleColor: "bad" }, { layers: [{}] }]) {
      await expect(edit({ ...target, ...fields }, {})).rejects.toThrow();
    }
    await expect(edit({ ...move, moveTo: -1 }, {})).rejects.toThrow();
    await expect(edit({ ...position, titleY: 2 }, {})).rejects.toThrow();
    expect(calls).toEqual([
      ["GET", "/workspace/ws_current/motion", null],
      ["POST", "/workspace/ws_current/motion/edit", scene],
      ["POST", "/workspace/ws_current/motion/edit", { ...version, revision: 3, undo: true }],
      ["POST", "/workspace/ws_current/motion/edit", { ...scene, revision: 1 }],
      ["POST", "/workspace/ws_current/motion/edit", assets],
      ["POST", "/workspace/ws_current/motion/edit", clear],
      ["POST", "/workspace/ws_current/motion/edit", position],
      ["POST", "/workspace/ws_current/motion/edit", move],
      ...commands.map(command => ["POST", "/workspace/ws_current/motion/edit", command]),
    ]);
    await expect(read({ workspaceId: "other" }, {})).rejects.toThrow();
    await expect(read({}, { directory: "/other" })).rejects.toThrow();
    await expect(read({}, { workspaceID: "other" })).rejects.toThrow();
    await expect(edit({ ...scene, undo: true }, {})).rejects.toThrow();
    await expect(edit({ ...version, sceneId: "s2" }, {})).rejects.toThrow();
    await expect(edit({ ...version, audio: null }, {})).rejects.toThrow();
    for (const field of [{ media: "assets/../x.png" }, { audio: "assets/a.mp4" }, { volume: 2 }, { transition: "rise" }]) {
      await expect(edit({ ...scene, ...field }, {})).rejects.toThrow();
    }
    await expect(undo({ ...version, projectId: "other" }, {})).rejects.toThrow();
    for (const change of [{ workspaceType: "remote" }, { projectType: "game" }, { path: "/other" }, { motionProjectId: "" }, { hidden: true }]) {
      items = [{ ...workspace, ...change }];
      await expect(read({}, {})).rejects.toThrow();
    }
    items = [workspace, { ...workspace, id: "duplicate" }];
    await expect(undo(version, {})).rejects.toThrow();
    items = [workspace];
    const unbound = await JuggleWorkExtensionsPreview();
    await expect(unbound.tool.jugglework_motion_read.execute({}, { worktree: "/clip" })).rejects.toThrow();
    expect(calls).toHaveLength(8 + commands.length);
  } finally {
    server.stop(true);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
