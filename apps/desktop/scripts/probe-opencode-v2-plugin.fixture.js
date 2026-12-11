import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// v2.5.0 Promise plugin definition. The host accepts this shape directly;
// no SDK installation or v1 plugin adapter is needed.
export default {
  id: "jugglework.marker-probe",
  async setup(ctx) {
    const dir = process.env.PROBE_EVIDENCE_DIR;
    if (!dir) throw new Error("Missing isolated evidence directory");
    const tool = "jugglework_probe_marker";
    await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool !== tool) return;
      await appendFile(join(dir, "before.jsonl"), JSON.stringify({
        sessionID: event.sessionID, id: event.id, input: event.input, codemode: event.codemode,
      }) + "\n");
      if (event.input?.mode !== "allow") throw new Error("JUGGLEWORK_PROBE_HOOK_DENIED");
    });
    await ctx.tool.transform((editor) => {
      editor.add({
        name: tool,
        description: "Write a harmless marker inside the isolated probe directory.",
        input: {
          type: "object", required: ["mode"], additionalProperties: false,
          properties: { mode: { type: "string", enum: ["deny", "allow"] } },
        },
        options: { codemode: false },
        async execute({ mode }, { sessionID, id }) {
          // Fixed basename; model input is never used as a path. Exclusive
          // create plus the invocation log lets the probe detect extra runs.
          const evidence = JSON.stringify({ sessionID, id, mode });
          await appendFile(join(dir, "execute.jsonl"), evidence + "\n");
          await writeFile(join(dir, "marker.json"), evidence, { flag: "wx" });
          return { content: "JUGGLEWORK_PROBE_MARKER_RAN" };
        },
      });
    });
    await writeFile(join(dir, "registered"), "ready");
  },
};
