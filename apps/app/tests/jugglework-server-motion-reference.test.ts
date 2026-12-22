import { expect, test } from "bun:test";
import { createJuggleWorkServerClient } from "../src/app/lib/jugglework-server";

test("Motion chat posts only the validated request to the owner host route", async () => {
  const originalFetch = globalThis.fetch;
  const payload = { sessionId: "ses_a", requestId: "msg_a", scenes: [{ title: "Opening", frames: 48 }] };
  const result = { activeId: "ws_created", workspaces: [], persisted: true };
  globalThis.fetch = (async (input, init) => {
    const request = new Request(input, init);
    expect(request.url).toBe("http://localhost:1234/workspace/ws%2Fparent/motion-chat");
    expect(request.method).toBe("POST");
    expect(request.headers.get("Authorization")).toBe("Bearer owner-token");
    expect(request.headers.get("X-JuggleWork-Host-Token")).toBe("host-token");
    expect(await request.json()).toEqual(payload);
    return Response.json(result, { status: 201 });
  }) as typeof fetch;
  try {
    const client = createJuggleWorkServerClient({ baseUrl: "http://localhost:1234", token: "owner-token", hostToken: "host-token" });
    expect(await client.createMotionChatWorkspace("ws/parent", payload)).toEqual(result);
  } finally { globalThis.fetch = originalFetch; }
});

test("reference requests use the specified payload, authenticated media and encoded paths", async () => {
  const originalFetch = globalThis.fetch;
  const id = "job/id";
  const job = { id, state: "review", revision: 4, totalFrames: 90, cuts: [30] };
  const paths: string[] = [];
  const file = new File([Uint8Array.of(0, 255, 3)], "reference.mp4", { type: "video/mp4" });
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input));
    const request = new Request(url, init);
    const { method, headers } = request;
    paths.push(`${method} ${url.pathname}${url.search}`);
    expect(headers.get("Authorization")).toBe("Bearer owner-token");
    expect(headers.get("X-JuggleWork-Host-Token")).toBe("host-token");
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/media")) return new Response(Uint8Array.of(2, 255), { headers: { "Content-Type": "image/jpeg" } });
    if (url.pathname.endsWith("/cuts")) {
      expect(await request.json()).toEqual({ revision: 3, cuts: [30] });
      return Response.json(job);
    }
    if (method === "POST") {
      if (headers.get("Content-Type") === "application/octet-stream") {
        expect([...new Uint8Array(await request.arrayBuffer())]).toEqual([0, 255, 3]);
      } else {
        expect(headers.get("Content-Type")).toBe("application/json");
        expect(await request.json()).toEqual({ url: "https://example.com/ref.mp4" });
      }
      return Response.json({ id });
    }
    return Response.json(url.pathname === "/motion-reference" ? { jobs: [job] } : job);
  }) as typeof fetch;
  try {
    const client = createJuggleWorkServerClient({ baseUrl: "http://localhost:1234", token: "owner-token", hostToken: "host-token" });
    expect(await client.motionReferenceCreate(file)).toEqual({ id });
    expect(await client.motionReferenceCreate({ url: "https://example.com/ref.mp4" })).toEqual({ id });
    expect(await client.motionReferenceList()).toEqual({ jobs: [job] });
    expect(await client.motionReferenceGet(id)).toEqual(job);
    expect(await client.motionReferenceSaveCuts(id, { revision: 3, cuts: [30] })).toEqual(job);
    const media = await client.motionReferenceMedia(id, "shot 1.jpg");
    expect(media.type).toBe("image/jpeg");
    expect([...new Uint8Array(await media.arrayBuffer())]).toEqual([2, 255]);
    await expect(client.motionReferenceMedia(id, "../other.jpg")).rejects.toThrow("无效");
    await client.motionReferenceCancel(id);
    expect(paths).toEqual([
      "POST /motion-reference", "POST /motion-reference", "GET /motion-reference", "GET /motion-reference/job%2Fid",
      "POST /motion-reference/job%2Fid/cuts", "GET /motion-reference/job%2Fid/media?name=shot%201.jpg", "DELETE /motion-reference/job%2Fid",
    ]);
  } finally { globalThis.fetch = originalFetch; }
});
