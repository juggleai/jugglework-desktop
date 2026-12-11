// Passive subset of the v1 capabilities-knowledge plugin. This entry point
// targets the OpenCode 2.5.0 Promise plugin API and requires explicit loading.
const guidance = `## JuggleWork product guidance
This is reference material for product questions. It does not establish that this session is attached to the JuggleWork main window or has any tools, account, or workspace access.

- For product questions, prefer JuggleWork documentation when it is actually available in this session. If it is unavailable, say so instead of inventing steps or claiming to have checked it.
- In the desktop app, Settings > AI Providers is where users configure providers, including custom OpenAI-compatible endpoints. Settings > Permissions is where users review authorized folders.
- Settings > Connect is the desktop setup path for managed connections. Settings > Extensions is for custom or local MCP servers. Do not assume any connector is configured or available from this session.
- Only use tools actually offered and authorized in the current session. If an action is unavailable, explain the limitation; do not try another surface to bypass it or claim the action was performed.`;

/** @typedef {{type: string, text: string}} SystemPart */
/** @typedef {{session: {hook(name: "context", handler: (event: {system: SystemPart[]}) => void): Promise<unknown>}}} Context */

export default {
  id: "jugglework.capabilities-knowledge.v2.5.0",
  /** @param {Context} ctx */
  async setup(ctx) {
    // `context` supplies the model request for a session turn. It is distinct
    // from generate/title/compaction hooks and from the v1 chat transform.
    await ctx.session.hook("context", ({ system }) => {
      if (!system.some((part) => part.type === "text" && part.text === guidance)) {
        system.push({ type: "text", text: guidance });
      }
    });
  },
};
