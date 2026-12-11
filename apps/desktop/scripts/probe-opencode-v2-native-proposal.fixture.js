// Loaded only inside the sandboxed v2.5.0 process. No host service, claim,
// session writer or account client is available to the model-facing tool.
export default {
  id: "jugglework.native-proposal-probe",
  async setup(ctx) {
    const definition = JSON.parse(process.env.PROBE_IM_DEFINITION);
    const endpoint = process.env.PROBE_PREPARE_URL;
    const authorization = `Bearer ${process.env.PROBE_PREPARE_TOKEN}`;
    await ctx.tool.transform((editor) => {
      editor.add({
        ...definition,
        async execute(input, { sessionID, messageID, id }) {
          const response = await fetch(endpoint, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
            headers: { authorization, "content-type": "application/json" },
            body: JSON.stringify({ input, context: { sessionID, messageID, id } }),
          });
          if (!response.ok) throw new Error(`Isolated prepare rejected (${response.status})`);
          return await response.json();
        },
      });
    });
  },
};
