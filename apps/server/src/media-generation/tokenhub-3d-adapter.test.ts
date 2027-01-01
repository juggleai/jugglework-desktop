import { describe, expect, test } from "bun:test";
import { TokenHub3DAdapter } from "./tokenhub-3d-adapter.js";

const modelID = "hy-3d-3.6-flash";
const signal = new AbortController().signal;
const host = "models-1234567890.cos.ap-guangzhou.myqcloud.com";
const signed = `https://${host}/out.glb?q-signature=mock%2Bsignature`;
const sensitive = `mock-key private-prompt ${signed}`;
const asset = { version: "2.0" };

function mockAdapter(
  respond: () => Response,
  options: Partial<Omit<ConstructorParameters<typeof TokenHub3DAdapter>[0], "fetchImpl">> = {},
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const adapter = new TokenHub3DAdapter({
    modelID, credential: async () => "mock-key", ...options,
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }) as typeof fetch,
  });
  return { adapter, calls };
}

function glb(doc: unknown = { asset }, bin?: Uint8Array) {
  const json = Buffer.from(JSON.stringify(doc));
  const padded = (json.length + 3) & ~3;
  const bytes = Buffer.alloc(20 + padded + (bin ? 8 + bin.length : 0));
  bytes.write("glTF");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded, 12);
  bytes.write("JSON", 16);
  json.copy(bytes, 20);
  bytes.fill(32, 20 + json.length, 20 + padded);
  if (bin) {
    bytes.writeUInt32LE(bin.length, 20 + padded);
    bytes.write("BIN\0", 24 + padded);
    bytes.set(bin, 28 + padded);
  }
  return bytes;
}

describe("TokenHub3DAdapter API", () => {
  test("posts the fixed text preset and queries the returned ID under a fresh scope guard", async () => {
    const events: string[] = [];
    const { adapter, calls } = mockAdapter(() => {
      events.push("request");
      return Response.json(calls.length === 1 ? { id: "job-1" } : {
        status: "completed", result_credit_consumed: 25,
        data: [{ type: "png", url: "https://example.test/preview" }, { type: "glb", url: signed }],
      });
    }, {
      credential: async () => { events.push("credential"); return " mock-key "; },
      beforeDispatch: () => { events.push("guard"); },
    });
    const id = await adapter.submit({ prompt: "青花瓷" }, signal);
    expect(id).toBe("job-1");
    expect(await adapter.query(id, signal)).toEqual({ status: "completed", url: signed, credits: 25 });
    expect(events).toEqual(["credential", "guard", "request", "credential", "guard", "request"]);
    expect(calls.map(call => call.url)).toEqual([
      "https://tokenhub.tencentmaas.com/v1/api/3d/submit", "https://tokenhub.tencentmaas.com/v1/api/3d/query",
    ]);
    for (const { init } of calls) {
      expect(init.method).toBe("POST");
      expect(init.signal).toBe(signal);
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer mock-key");
      expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    }
    expect(calls.map(call => JSON.parse(String(call.init.body)))).toEqual([
      { model: modelID, prompt: "青花瓷", generate_type: "Normal", tex_res: "2k", face_count: 20000 },
      { model: modelID, id },
    ]);
  });

  test("encodes only the provided image slice without a data URI prefix", async () => {
    const { adapter, calls } = mockAdapter(() => Response.json({ id: "job-2" }), { modelID: "hy-3d-3.6" });
    const image = new Uint8Array([0, 0xff, 0xd8, 0xff, 0]).subarray(1, 4);
    expect(await adapter.submit({ image }, signal)).toBe("job-2");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      model: "hy-3d-3.6", image_base64: "/9j/", generate_type: "Normal", tex_res: "2k", face_count: 20000,
    });
  });

  test("rejects invalid models, inputs and cancellation before dispatch", async () => {
    const bad = mockAdapter(() => new Response(), { modelID: "hy-3d-other" });
    await expect(bad.adapter.submit({ prompt: "x" }, signal)).rejects.toThrow("不支持");
    await expect(bad.adapter.query("job", signal)).rejects.toThrow("不支持");
    expect(bad.calls).toHaveLength(0);
    const { adapter, calls } = mockAdapter(() => new Response());
    for (const input of [{}, { prompt: "  " }, { image: new Uint8Array() }, { prompt: "x", image: new Uint8Array([1]) }]) {
      await expect(adapter.submit(input, signal)).rejects.toThrow("二选一");
    }
    await expect(adapter.submit({ prompt: "x" }, AbortSignal.abort(sensitive))).rejects.toThrow(/^3D 请求已取消$/);
    await expect(adapter.query(" ", signal)).rejects.toThrow("任务 ID");
    expect(calls).toHaveLength(0);
  });

  test("credential and guard failures are sanitized and never mark a submission uncertain", async () => {
    for (const options of [
      { credential: async () => null }, { credential: async () => { throw new Error(sensitive); } },
      { beforeDispatch: () => { throw new Error(sensitive); } },
    ]) {
      const { adapter, calls } = mockAdapter(() => new Response(), options);
      await expect(adapter.submit({ prompt: "private-prompt" }, signal)).rejects.toThrow(/^(3D 模型凭证缺失或无效|无法读取 3D 模型凭证|3D 请求未获授权)$/);
      expect(calls).toHaveLength(0);
    }
  });

  test("never retries an ambiguous submission or exposes transport, JSON or provider diagnostics", async () => {
    for (const respond of [
      () => { throw new Error(sensitive); }, () => new Response(sensitive), () => Response.json({ id: " " }),
      () => Response.json({ error: sensitive }), () => new Response(sensitive, { status: 408 }),
      () => new Response(sensitive, { status: 502 }), () => new Response(null, { status: 307 }),
      () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(sensitive)); } })),
    ]) {
      const { adapter, calls } = mockAdapter(respond);
      await expect(adapter.submit({ prompt: "private-prompt" }, signal)).rejects.toThrow(/^submission_unknown$/);
      expect(calls).toHaveLength(1);
    }
  });

  test("reports a definitive rejection using only its HTTP status", async () => {
    const { adapter, calls } = mockAdapter(() => new Response(sensitive, { status: 429 }));
    await expect(adapter.submit({ prompt: "private-prompt" }, signal)).rejects.toThrow(/^3D 提交被拒绝（HTTP 429）$/);
    expect(calls).toHaveLength(1);
  });

  test("cancellation after dispatch does not imply rejection", async () => {
    const controller = new AbortController();
    const { adapter, calls } = mockAdapter(() => {
      controller.abort(new Error(sensitive));
      return Response.json({ id: "unread" });
    });
    await expect(adapter.submit({ prompt: "private-prompt" }, controller.signal)).rejects.toThrow(/^submission_unknown$/);
    expect(calls).toHaveLength(1);
  });

  test("maps nonterminal, failed and zero or missing credit responses", async () => {
    const data = [{ type: "glb", url: signed }];
    for (const status of ["queued", "in_progress", "failed"] as const) {
      const { adapter } = mockAdapter(() => Response.json({ status, error: { message: sensitive } }));
      expect(await adapter.query("job", signal)).toEqual(status === "failed" ? { status, error: "3D 模型生成失败" } : { status });
    }
    for (const credits of [undefined, 0, -1, "25"]) {
      const { adapter } = mockAdapter(() => Response.json({ status: "completed", data, result_credit_consumed: credits }));
      expect(await adapter.query("job", signal)).toStrictEqual({ status: "completed", url: signed, ...(credits === 0 ? { credits } : {}) });
    }
  });

  test("rejects unknown status, missing GLB, off-domain result and transport errors safely", async () => {
    for (const respond of [
      () => Response.json({ status: sensitive }), () => Response.json({ status: "completed", data: [{ type: "obj", url: signed }] }),
      () => Response.json({ status: "completed", data: [{ type: "glb", url: "https://example.test/file" }] }),
      () => { throw new Error(sensitive); }, () => new Response(sensitive, { status: 500 }),
    ]) {
      const { adapter } = mockAdapter(respond);
      await expect(adapter.query("job", signal)).rejects.toThrow(/^(未知的 3D 任务状态|3D 任务未返回 GLB 文件|3D 模型下载地址不受信任|3D 任务查询失败)$/);
    }
  });
});

describe("TokenHub3DAdapter GLB download", () => {
  test("returns intact binary bytes from signed COS without resolving or sending credentials", async () => {
    const bytes = glb({ asset, buffers: [{ byteLength: 3 }] }, new Uint8Array([1, 2, 3, 0]));
    let credentials = 0;
    const { adapter, calls } = mockAdapter(() => new Response(bytes), {
      credential: async () => { credentials++; return "mock-key"; },
    });
    expect(await adapter.download(signed, signal)).toEqual(bytes);
    expect(credentials).toBe(0);
    expect(calls).toEqual([{ url: signed, init: { method: "GET", redirect: "error", credentials: "omit", signal } }]);
  });

  test("blocks non-COS, insecure, credentialed and lookalike targets before dispatch", async () => {
    const { adapter, calls } = mockAdapter(() => new Response(glb()));
    for (const url of [
      sensitive, `http://${host}/x`, `https://user:pass@${host}/x`, `https://${host}:8443/x`, `https://${host}.example.test/x`,
      `https://${host}@127.0.0.1/x`, "https://metadata.myqcloud.com/x", "https://a.cos.ap-shanghai.myqcloud.com.evil.test/x",
      "https://127.0.0.1/x", "file:///model.glb", "https://a.cos-website.ap-shanghai.myqcloud.com/x",
    ]) await expect(adapter.download(url, signal)).rejects.toThrow(/^3D 模型下载地址(无效|不受信任)$/);
    expect(calls).toHaveLength(0);
  });

  test("rejects redirects, partial content and failed streams without leaking signed URLs", async () => {
    for (const respond of [
      () => new Response(null, { status: 302, headers: { location: signed } }), () => new Response(glb(), { status: 206 }),
      () => { throw new Error(sensitive); },
      () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(sensitive)); } })),
    ]) {
      const { adapter, calls } = mockAdapter(respond);
      await expect(adapter.download(signed, signal)).rejects.toThrow(/^3D 模型下载失败$/);
      expect(calls).toHaveLength(1);
    }
  });

  test("cancels on declared or streamed overflow even with a dishonest length", async () => {
    for (const declared of [String(64 * 1024 * 1024 + 1), "4"]) {
      let cancelled = false;
      let count = 0;
      const block = new Uint8Array(1024 * 1024);
      const { adapter } = mockAdapter(() => new Response(new ReadableStream({
        pull(controller) { if (++count > 67) controller.close(); else controller.enqueue(block); },
        cancel() { cancelled = true; },
      }), { headers: { "content-length": declared } }));
      await expect(adapter.download(signed, signal)).rejects.toThrow("64 MiB");
      expect(cancelled).toBe(true);
      if (declared !== "4") expect(count).toBeLessThan(2);
    }
  });

  test("accepts JSON-only glTF 2.0 and embedded resources", async () => {
    for (const bytes of [glb(), glb({ asset, buffers: [{ byteLength: 3, uri: "data:application/octet-stream;base64,AQID" }] })]) {
      const { adapter } = mockAdapter(() => new Response(bytes));
      expect(await adapter.download(signed, signal)).toEqual(bytes);
    }
  });

  test("validates header, chunk framing, strict UTF-8, JSON and glTF version independently of MIME", async () => {
    const valid = glb({ asset, buffers: [{ byteLength: 4 }] }, new Uint8Array(4));
    const invalid = [Buffer.from("glTF"), glb({}), glb({ asset: { version: "1.0" } }), glb({ asset, buffers: [{ byteLength: 4 }] })];
    for (const offset of [0, 4, 8, 12, 16, 20, valid.length - 12, valid.length - 8]) {
      const bytes = Buffer.from(valid);
      bytes[offset] ^= 1;
      invalid.push(bytes);
    }
    const badUtf8 = glb({ asset, extras: "!" });
    badUtf8[badUtf8.indexOf("!")] = 0xff;
    invalid.push(badUtf8);
    for (const bytes of invalid) {
      const { adapter } = mockAdapter(() => new Response(bytes, { headers: { "content-type": "model/gltf-binary" } }));
      await expect(adapter.download(signed, signal)).rejects.toThrow(/^GLB 文件无效或包含外部资源$/);
    }
  });

  test("rejects external buffer, texture and extension references", async () => {
    for (const fields of [
      { buffers: [{ uri: "../mesh.bin", byteLength: 4 }] }, { images: [{ uri: signed }] },
      { images: [{ uri: "file:///C:/private" }] }, { images: [{ uri: "data:image/svg+xml;base64,PHN2Zz4=" }] },
      { extensions: { custom: { uri: "//example.test/resource" } } }, { images: [{ uri: null }] },
    ]) {
      const { adapter } = mockAdapter(() => new Response(glb({ asset, ...fields })));
      await expect(adapter.download(signed, signal)).rejects.toThrow(/^GLB 文件无效或包含外部资源$/);
    }
  });
});
