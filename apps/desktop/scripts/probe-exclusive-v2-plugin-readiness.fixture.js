// Qualification only. Both loopback capabilities are injected by the trusted launcher.
import { writeFile } from "node:fs/promises";

const pluginId = "jugglework.exclusive-readiness-probe";
const tool = "jugglework_prepare_im";

async function report(path, credential, body, headers = {}) {
  return fetch(new URL(path, process.env.PROBE_ORIGIN), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export default {
  id: pluginId,
  async setup(ctx) {
    await writeFile(process.env.PROBE_SETUP, "entered", { flag: "wx" });
    if (process.env.PROBE_MODE === "broken") throw new Error("synthetic setup failed before registration");
    await ctx.tool.transform(editor => editor.add({
      name: tool, description: "Prepare a synthetic proposal for review. Never sends a message.",
      input: { type: "object", properties: { to: { type: "string" }, text: { type: "string" } },
        required: ["to", "text"], additionalProperties: false },
      options: { codemode: false },
      async execute(input, { sessionID, messageID, id }) {
        const body = { input, context: { sessionID, messageID, id } };
        const response = process.env.PROBE_PRODUCT_PREPARE_URL
          ? await report(process.env.PROBE_PRODUCT_PREPARE_URL, process.env.PROBE_CLIENT_TOKEN, body,
            { "x-jugglework-prepare-capability": process.env.PROBE_PREPARE })
          : await report("/prepare", process.env.PROBE_PREPARE, body);
        if (!response.ok) throw new Error(`Synthetic prepare rejected (${response.status})`);
        return response.json();
      },
    }));
    if (!(await ctx.tool.list()).some(entry => entry.name === tool)) throw new Error("Synthetic tool was not registered");
    if (process.env.PROBE_MODE === "unattested") return;
    const response = await report("/registration", process.env.PROBE_REGISTRATION,
      { pid: process.pid, directory: process.cwd(), pluginId, tools: [tool] });
    if (response.status !== 204) throw new Error("Registration evidence rejected");
  },
};
