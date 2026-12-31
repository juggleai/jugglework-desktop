const channel = "jugglework:code-review-workbench:v1";
const maxRequestBytes = 640 * 1024;
const maxInFlight = 16;

/** Bind only to a verified workbench's WebContents, never to the global IPC dispatcher. */
export function bindCodeReviewPluginTransport({ contents, entryUrl, dispatch }) {
  const lifetime = new AbortController();
  let inFlight = 0;
  const assertCurrent = (event, frame) => {
    if (lifetime.signal.aborted || contents.isDestroyed() || event.sender !== contents || !frame ||
      frame.isDestroyed() || contents.mainFrame !== frame || frame.url !== entryUrl) {
      throw new Error("DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED");
    }
  };

  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    contents.ipc.removeHandler(channel);
    contents.removeListener("destroyed", close);
    contents.removeListener("render-process-gone", close);
  }

  contents.ipc.handle(channel, async (event, payload) => {
    const frame = event.senderFrame;
    assertCurrent(event, frame);
    if (typeof payload !== "string" || Buffer.byteLength(payload, "utf8") > maxRequestBytes || inFlight >= maxInFlight) {
      throw new Error("DESKTOP_PLUGIN_REVIEW_REQUEST_REJECTED");
    }
    inFlight++;
    try {
      const request = JSON.parse(payload);
      const data = await dispatch(request, { signal: lifetime.signal, assertCurrent: () => assertCurrent(event, frame) });
      assertCurrent(event, frame);
      return data;
    } finally { inFlight--; }
  });
  contents.once("destroyed", close);
  contents.once("render-process-gone", close);
  return close;
}
