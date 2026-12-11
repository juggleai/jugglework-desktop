import { describe, expect, test } from "bun:test";
import { createOpencodeV2SessionTransport } from "./opencode-v2-session.js";

function transportWith(respond: (request: Request) => Response | Promise<Response>) {
  return createOpencodeV2SessionTransport({
    url: "http://127.0.0.1:56789",
    username: "opencode",
    password: "test-password",
    fetch: (async (url, init) => respond(new Request(url, init))) as typeof fetch,
  });
}

const input = { id: "msg_fixed", text: "test prompt", delivery: "queue", resume: false } as const;

describe("OpenCode v2 qualification session transport", () => {
  test("sends a flat v2 prompt with the original ID and accepts its current delivery mode", async () => {
    const transport = transportWith(async (request) => {
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/session/ses_1/prompt");
      expect(request.redirect).toBe("error");
      expect(request.headers.get("authorization")).toBe(`Basic ${Buffer.from("opencode:test-password").toString("base64")}`);
      expect(await request.json()).toEqual(input);
      return Response.json({ data: { id: input.id, sessionID: "ses_1", type: "user", delivery: "steer" } });
    });
    await expect(transport.prompt("ses_1", input)).resolves.toMatchObject({ id: input.id, delivery: "steer" });
  });

  test("rejects a receipt for a different session", async () => {
    const transport = transportWith(() => Response.json({
      data: { id: input.id, sessionID: "ses_other", type: "user", delivery: "queue" },
    }));
    await expect(transport.prompt("ses_1", input)).rejects.toThrow("outcome could not be confirmed");
  });

  test("does not retry an ambiguous write or expose transport details", async () => {
    let attempts = 0;
    const transport = transportWith(() => { attempts++; throw new Error("private provider details"); });
    await expect(transport.prompt("ses_1", input)).rejects.toThrow(/^OpenCode v2 admit prompt outcome could not be confirmed$/);
    expect(attempts).toBe(1);
  });

  test("preserves the HTTP conflict status without exposing the response body", async () => {
    const transport = transportWith(() => new Response("private provider details", { status: 409 }));
    await expect(transport.prompt("ses_1", input)).rejects.toMatchObject({
      status: 409, message: "OpenCode v2 admit prompt returned HTTP 409",
    });
  });
});
