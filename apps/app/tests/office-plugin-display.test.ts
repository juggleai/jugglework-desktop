import { expect, test } from "bun:test";
import { officePluginInstruction, officePluginKinds } from "../src/react-app/domains/session/surface/composer/office-plugin";
import { officePluginDisplayKind, officePluginDisplayPart } from "../src/react-app/domains/session/sync/office-plugin-display";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";

for (const kind of officePluginKinds) {
  test(`${kind} plugin stays visible on reload without exposing the instruction`, () => {
    const sessionID = "ses_office";
    const messageID = "msg_office";
    const part = { id: "prt_marker", sessionID, messageID, type: "text", text: officePluginInstruction(kind), synthetic: true } as const;
    const prompt = { ...part, id: "prt_prompt", text: "Create a file", synthetic: false };
    const messages = snapshotToUIMessages({ session: { id: sessionID }, messages: [
      { info: { id: messageID, sessionID, role: "user", time: { created: 1 } }, parts: [prompt, part] },
    ], status: { type: "idle" }, todos: [] } as never);
    expect(officePluginDisplayKind(messages[0]!.parts)).toBe(kind);
    expect(messages[0]!.parts).toContainEqual(officePluginDisplayPart(part)!);
    expect(JSON.stringify(messages)).not.toContain("jugglework:office-plugin");
    expect(messages[0]!.parts[0]).toMatchObject({ text: "Create a file" });
  });
}

test("a typed lookalike, ignored marker, or unrelated synthetic prompt is not a plugin label", () => {
  const part = { id: "prt_marker", text: officePluginInstruction("docx") };
  expect(officePluginDisplayPart(part)).toBeNull();
  expect(officePluginDisplayPart({ ...part, synthetic: true, ignored: true })).toBeNull();
  expect(officePluginDisplayPart({ ...part, synthetic: true, text: "Internal instruction" })).toBeNull();
});
